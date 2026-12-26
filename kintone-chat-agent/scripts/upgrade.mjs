// Diagnose existing forms. The sole migration adds the optional β8 comparison field.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {spaceCatalog} from './core.mjs';

const plan=JSON.parse(readFileSync(new URL('../assets/plan.json',import.meta.url),'utf8'));
const design=plan.map(({name,number,properties,refs,layout})=>({
  name,number,fields:{...properties,...refs},layout
}));
const bytes=gzipSync(JSON.stringify(design),{level:9});
const spec={data:bytes.toString('base64'),sha:createHash('sha256').update(bytes).digest('hex')};

// Serialized for the designated tab. No application data is fetched.
async function upgrade({command,domain,space,ticket},spec,catalog){
  function check(ok,message){if(!ok)throw Error(message)}
  function tab(){
    check(location.origin==='https://'+domain&&/^\/k\/?$/.test(location.pathname)&&
      new RegExp('^#/space/'+space+'(?:[/?]|$)').test(location.hash)&&typeof globalThis.kintone?.api==='function',
      '対象の通常スペースと接続を確認');
  }
  tab();
  const slot=Symbol.for('app-standard-for-kintone.upgrade.v1');
  const prev=globalThis[slot];
  if(command!=='diagnose'){
    check(prev?.ticket===ticket&&prev.next===command&&prev.until>Date.now(),'同じタブの直前の結果を確認');
    delete globalThis[slot];
  }else if(prev?.next!=='deploy'||prev.until<=Date.now())delete globalThis[slot];
  const serial=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)
    ?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
  const hash=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),v=>v.toString(16).padStart(2,'0')).join('');
  const data=Uint8Array.from(atob(spec.data),s=>s.charCodeAt(0));
  check(await hash(data)===spec.sha,'診断定義の転送に差異あり');
  const schema=await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
  const revision=r=>{
    check(/^\d+$/.test(String(r?.revision))&&Number.isSafeInteger(+r.revision),'設定版が不明');
    return String(r.revision);
  };
  let target;
  async function api(path,method,body){
    tab();
    if(method!=='GET'){
      check(target&&(command==='stage'&&body.app===target&&(
        method==='POST'&&path==='preview/app/form/fields'&&Object.keys(body.properties).join()==='settings_baseline'||
        method==='PUT'&&path==='preview/app/form/layout')||
        command==='deploy'&&method==='POST'&&path==='preview/app/deploy'&&body.apps.length===1&&body.apps[0].app===target),
      '更新対象外');
    }
    try{return await kintone.api('/k/v1/'+path+'.json',method,body)}
    catch{throw Error(method+' '+path+'。再送せず対象・設定版・下書きを再確認')}
  }
  const info=await catalog(schema).inspect(api,space);
  const ids=schema.map(p=>{
    const matches=info.candidates.filter(a=>a.name===p.name);
    check(matches.length===1,'同名の管理アプリ3件を一意に特定できません');
    return matches[0].app;
  });
  check(new Set(ids).size===3,'アプリIDを確認');
  target=ids[1];
  const bound=JSON.parse(['@business','@application','@change'].reduce((s,t,i)=>s.replaceAll(t,ids[i]),JSON.stringify(schema)));
  const key='settings_baseline',def=bound[1].fields[key],group='id_group';
  const row=bound[1].layout.find(r=>r.code===group).layout.find(r=>r.fields?.some(x=>x.code===key));
  check(row.fields.length===1&&def.type==='MULTI_LINE_TEXT'&&!def.required,'移行定義を確認');
  const get=(path,params)=>api(path,'GET',params);
  const equal=(a,b)=>serial(a)===serial(b);
  // Kintone always selects one radio option, even if the template omits required.
  const required=field=>field.required??(field.type==='RADIO_BUTTON');
  async function form(app,preview){
    const path=(preview?'preview/':'')+'app/form/';
    const f=await get(path+'fields',{app}),l=await get(path+'layout',{app});
    check(revision(f)===revision(l)&&f.properties&&Array.isArray(l.layout),'設定が不明または取得中に変更');
    return {rev:revision(f),fields:f.properties,layout:l.layout};
  }
  const apps=[],forms=[],blocks=[];
  function diagnose(p,live,i){
    const app=ids[i],missing=[],changed=[],extra=[];
    const block=reason=>blocks.push(app+' '+reason);
    function compare(want,have,prefix=''){
      for(const [code,x] of Object.entries(want)){
        const a=Object.hasOwn(have,code)?have[code]:null,field=prefix+code;
        if(!a){
          missing.push(field);
          if(i!==1||field!==key)block('必須の構成を確認 '+field);
          continue;
        }
        const differences=[];
        if(a.type!==x.type||a.code!==code){differences.push('型・コード');block('型・コード '+field)}
        if(a.label!==x.label)differences.push('名称');
        if(required(a)!==required(x)||!!a.unique!==!!x.unique)differences.push('必須・重複');
        if(x.options&&!equal(Object.keys(x.options).sort(),Object.keys(a.options??{}).sort()))differences.push('選択肢');
        const dest=x.lookup??x.referenceTable,actual=a.lookup??a.referenceTable;
        if(dest&&(String(dest.relatedApp.app)!==String(actual?.relatedApp?.app)||
          dest.relatedKeyField!==actual?.relatedKeyField||!equal(dest.condition,actual?.condition))){
          differences.push('参照先');block('参照先 '+field);
        }
        if(differences.length)changed.push(field+'（'+differences.join('・')+'）');
        if(x.fields)compare(x.fields,a.fields??{},field+'.');
      }
      for(const [code,x] of Object.entries(have)){
        if(!Object.hasOwn(want,code)&&!['RECORD_NUMBER','CREATOR','MODIFIER','CREATED_TIME','UPDATED_TIME','STATUS','STATUS_ASSIGNEE','CATEGORY'].includes(x.type))extra.push(prefix+code);
        if(x.fields&&!want[code]?.fields)compare({},x.fields,prefix+code+'.');
        if(i===1&&prefix+code!==key&&(code===key||x.label===def.label))block('比較欄と同名または同じコードの項目あり');
      }
    }
    compare(p.fields,live.fields);
    const fixed=live.fields[['biz_key','app_key','change_key'][i]];
    if(!fixed?.required||!fixed.unique||live.fields[p.number]?.type!=='RECORD_NUMBER')block('固定ID・レコード番号');
    const groups=live.layout.filter(x=>x.type==='GROUP'&&x.code===group);
    if(groups.length!==1||!Array.isArray(groups[0].layout))block('管理用IDの配置');
    const shape=rows=>rows.map(r=>[r.type,r.code??r.elementId??'',shape(r.fields??r.layout??[])]);
    const layout=p.layout.map(r=>i===1&&r.code===group&&!live.fields[key]?{...r,layout:r.layout.filter(x=>x!==row)}:r);
    if(!equal(shape(layout),shape(live.layout)))changed.push('フォーム配置');
    if(i===1){
      const field=live.fields[key];
      const all=rows=>rows.flatMap(r=>[r,...all(r.fields??r.layout??[])]);
      if(live.fields[group]?.label!==p.fields[group].label||
         all(groups[0]?.layout??[]).filter(x=>x.code==='app_key').length!==1)
        block('管理用IDの用途とアプリIDの配置を確認');
      const placed=all(live.layout).filter(x=>x.code===key);
      if(field?(field.label!==def.label||field.required||field.unique||!!field.defaultValue||field.expression||
          placed.length!==1||placed[0].type!==def.type||!all(groups[0]?.layout??[]).includes(placed[0])):placed.length)
        block('比較欄の用途・初期値・配置を確認');
    }
    return {app,name:p.name,revision:live.rev,missing,changed,extra};
  }
  for(const [i,app] of ids.entries()){
    const meta=await get('app',{id:app});
    check(String(meta.appId)===app&&String(meta.spaceId)===space&&meta.name===bound[i].name,'所属・名称を再確認');
    const live=await form(app,false),draft=await form(app,true);
    if(!(command==='deploy'&&i===1)&&!equal(live,draft))blocks.push(app+' 未反映の設定あり');
    forms.push({live,draft});
    apps.push(diagnose(bound[i],live,i));
  }
  const digest=()=>hash(new TextEncoder().encode(serial([spec.sha,domain,space,info.thread,info.private,ids,forms])));
  async function issue(next){
    const fingerprint=await digest();tab();
    const ticket='upgrade-'+crypto.randomUUID();
    globalThis[slot]=Object.freeze({ticket,next,fingerprint,until:Date.now()+15*60000});
    return ticket;
  }
  const {live,draft}=forms[1];
  tab();
  if(command==='diagnose'){
    const state=blocks.length?'blocked':live.fields[key]?'current':'ready';
    return {state,apps,blocks,private:info.private,...(state==='ready'?{ticket:await issue('stage')}:{})};
  }
  check(!blocks.length&&!live.fields[key]&&prev.fingerprint===await digest()&&prev.until>Date.now(),
    '対象または設定が変わりました。下書きと実物を確認');
  const desired=live.layout.map(r=>r.code===group?{...r,layout:[...r.layout,row]}:r);
  const checked=(x,rev)=>{
    const {[key]:field,...rest}=x.fields;
    check(x.rev===rev&&field?.code===key&&field.type===def.type&&field.label===def.label&&
      !field.required&&!field.unique&&!field.defaultValue&&!field.expression&&
      equal(rest,live.fields)&&equal(x.layout,desired),'比較欄・既存項目・配置の照合に失敗。再送せず実物を確認');
  };
  if(command==='stage'){
    const after=revision(await api('preview/app/form/fields','POST',{app:target,revision:live.rev,properties:{[key]:def}}));
    check(+after>+live.rev,'項目追加後の版が不明。再送せず確認');
    const rev=revision(await api('preview/app/form/layout','PUT',{app:target,revision:after,layout:desired}));
    check(+rev>+after,'配置後の版が不明。再送せず確認');
    forms[1].draft=await form(target,true);
    checked(forms[1].draft,rev);
    check(equal(await form(target,false),live),'運用側が変更されています');
    return {state:'staged',app:target,field:key,revision:rev,ticket:await issue('deploy')};
  }
  check(command==='deploy'&&+draft.rev>+live.rev,'下書きの版を確認');
  checked(draft,draft.rev);
  await api('preview/app/deploy','POST',{apps:[{app:target,revision:draft.rev}]});
  for(let n=0;n<90;n++){
    const result=await get('preview/app/deploy',{apps:[target]});
    const status=result.apps?.find(a=>String(a.app)===target)?.status;
    if(status==='SUCCESS'){
      const current=await form(target,false);
      checked(current,current.rev);
      check(+current.rev>=+draft.rev&&equal(current,await form(target,true)),'反映後の版・設定を照合できません');
      tab();
      return {state:'updated',app:target,revision:current.rev,field:key};
    }
    check(status==='PROCESSING','反映失敗または状態不明。再送せず確認');
    await new Promise(resolve=>setTimeout(resolve,1000));
  }
  throw Error('反映状況を再確認。再送しない');
}

export function upgradeExpression(command,domain,space,ticket,...extra){
  if(!['diagnose','stage','deploy'].includes(command)||typeof domain!=='string'||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cybozu\.com$/.test(domain)||
    !/^[1-9]\d*$/.test(space)||!Number.isSafeInteger(+space)||extra.length||
    (command==='diagnose'?ticket!==undefined:!/^upgrade-[a-f0-9-]{36}$/.test(ticket??'')))
    throw Error('diagnose HOST SPACE または stage|deploy HOST SPACE TICKET');
  return '('+upgrade+')('+[JSON.stringify({command,domain,space:String(space),ticket}),JSON.stringify(spec),spaceCatalog].join(',')+')';
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{process.stdout.write(upgradeExpression(...process.argv.slice(2)))}
  catch(e){console.error(e.message);process.exitCode=2}
}
