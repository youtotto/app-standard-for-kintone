// Upgrade one app per approval. Do not restore arbitrary views removed by the owner.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {spaceCatalog} from './core.mjs';

const plan=JSON.parse(readFileSync(new URL('../assets/plan.json',import.meta.url),'utf8'));
const design=plan.map(({name,number,properties,refs,layout,views})=>({
  name,number,fields:{...properties,...refs},layout,view:views['確認事項のある対応']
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
  let target,adding;
  async function api(path,method,body){
    tab();
    if(method!=='GET'){
      check(target&&(command==='stage'&&body.app===target&&(
        method==='POST'&&path==='preview/app/form/fields'&&Object.keys(body.properties).join()===adding||
        method==='PUT'&&(path==='preview/app/form/layout'||path==='preview/app/views'&&addView&&target===ids[2]))||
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
  const table='confirmation_items';
  const bound=JSON.parse(['@business','@application','@change'].reduce((s,t,i)=>s.replaceAll(t,ids[i]),JSON.stringify(schema)));
  const key='settings_baseline',def=bound[1].fields[key],group='id_group';
  const row=bound[1].layout.find(r=>r.code===group).layout.find(r=>r.fields?.some(x=>x.code===key));
  check(row.fields.length===1&&def.type==='MULTI_LINE_TEXT'&&!def.required,'移行定義を確認');
  const tableDef=bound[2].fields[table], tableRow=bound[2].layout.find(x=>x.code===table);
  const reserved=new Map(Object.entries({[table]:tableDef,...tableDef.fields}).map(([k,v])=>[v.label,k]));
  const validTable=f=>f?.type==='SUBTABLE'&&f.code===table&&f.label===tableDef.label&&
    Object.entries(tableDef.fields).every(([k,x])=>{
      const a=f.fields?.[k];
      return a?.type===x.type&&a.code===k&&a.label===x.label&&!a.required&&!a.unique&&!a.expression&&
        !a.defaultValue&&!a.defaultNowValue&&!a.lookup&&(!x.options||equal(Object.keys(a.options??{}).sort(),Object.keys(x.options).sort()));
    });
  const get=(path,params)=>api(path,'GET',params);
  const equal=(a,b)=>serial(a)===serial(b);
  // Kintone always selects one radio option, even if the template omits required.
  const required=field=>field.required??(field.type==='RADIO_BUTTON');
  async function form(app,preview){
    const path=(preview?'preview/':'')+'app/form/';
    const f=await get(path+'fields',{app}),l=await get(path+'layout',{app});
    check(revision(f)===revision(l)&&f.properties&&Array.isArray(l.layout),'設定が不明または取得中に変更');
    const result={rev:revision(f),fields:f.properties,layout:l.layout};
    if(app===ids[2]){
      const v=await get((preview?'preview/':'')+'app/views',{app});
      check(revision(v)===result.rev&&v.views&&typeof v.views==='object'&&!Array.isArray(v.views),
        '一覧が取得できないか取得中に設定が変わりました');
      result.views=v.views;
    }
    return result;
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
          if(!(i===1&&field===key||i===2&&field===table))block('必須の構成を確認 '+field);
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
        if(i===2&&(reserved.has(x.label)||code===table||Object.hasOwn(tableDef.fields,code))&&
          (reserved.get(x.label)!==code||prefix!==(code===table?'':table+'.')))block('確認事項と同名または同じコードの項目あり');
        if(i===1&&prefix+code!==key&&(code===key||x.label===def.label))block('比較欄と同名または同じコードの項目あり');
      }
    }
    compare(p.fields,live.fields);
    const fixed=live.fields[['biz_key','app_key','change_key'][i]];
    if(!fixed?.required||!fixed.unique||live.fields[p.number]?.type!=='RECORD_NUMBER')block('固定ID・レコード番号');
    const groups=live.layout.filter(x=>x.type==='GROUP'&&x.code===group);
    if(groups.length!==1||!Array.isArray(groups[0].layout))block('管理用IDの配置');
    const shape=rows=>rows.map(r=>[r.type,r.code??r.elementId??'',shape(r.fields??r.layout??[])]);
    const layout=p.layout.filter(r=>i!==2||r.code!==table||!!live.fields[table]).map(r=>i===1&&r.code===group&&!live.fields[key]?{...r,layout:r.layout.filter(x=>x!==row)}:r);
    if(!equal(shape(layout),shape(live.layout)))changed.push('フォーム配置');
    if(i===2){
      const placed=live.layout.filter(r=>r.code===table);
      const anchors=live.layout.filter(r=>r.type==='ROW'&&r.fields?.some(f=>f.code==='next_step'));
      if(live.fields[table]?(!validTable(live.fields[table])||placed.length!==1||
        !Object.keys(tableDef.fields).every(k=>placed[0].fields?.some(f=>f.code===k))):placed.length||anchors.length!==1)
        block('確認事項の用途・配置・次の対応の位置を確認');
    }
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
  // PUT replaces the whole view collection. Keep every existing key and its index.
  const change=forms[2].live, views=change.views, standard=bound[2].view, name=standard.name;
  const updated=Object.values(change.fields).filter(f=>f.type==='UPDATED_TIME');
  const old=Object.entries(views), indexes=new Set(),viewIds=new Set();
  const compact=s=>String(s??'').match(/"(?:\\.|[^"\\])*"|[^\s"(),]+|[(),]|"/g)?.join('\n')??'';
  const expected={...standard,sort:standard.sort.replace('更新日時',()=>updated[0]?.code)};
  const sameView=v=>v?.type===expected.type&&equal(v.fields,expected.fields)&&
    compact(v.filterCond)===compact(expected.filterCond)&&compact(v.sort)===compact(expected.sort);
  const missingView=!Object.hasOwn(views,name);
  const conflict=msg=>blocks.push(ids[2]+' '+msg);
  if(updated.length!==1||!updated[0]?.code||!Object.hasOwn(change.fields.sharing?.options??{},'社内限定'))
    conflict('更新日時と社内限定の選択肢を確認');
  if(!missingView&&!sameView(views[name]))conflict('同名一覧の設定が異なります。上書きしません');
  if(!old.length)conflict('既存の一覧を確認できません');
  const existing={};
  for(const [k,v] of old){
    if(missingView&&(sameView(v)||k.normalize('NFKC').trim()===name))conflict('改名済みまたは同等の一覧を確認');
    if(!v||v.name!==k||!k||!/^[1-9]\d*$/.test(v.id)||!/^\d+$/.test(v.index)||
       !Number.isSafeInteger(+v.index+1)||indexes.has(+v.index)||viewIds.has(String(v.id))){
      conflict('一覧の名前・ID・順序を確認');continue;
    }
    indexes.add(+v.index);viewIds.add(String(v.id));
    const byType={LIST:['fields'],CALENDAR:['date','title'],CUSTOM:['html','pager','device']};
    const allowed=['index','type','filterCond','sort',...(Object.hasOwn(byType,v.type)?byType[v.type]:[])];
    if(missingView&&(!Object.hasOwn(byType,v.type)||v.type==='LIST'&&!Array.isArray(v.fields)||
       Object.keys(v).some(x=>!['name','id','builtinType',...allowed].includes(x))||
       !allowed.every(x=>Object.hasOwn(v,x))))conflict('既存一覧の設定をすべて保持できません');
    Object.defineProperty(existing,k,{enumerable:true,value:Object.fromEntries(allowed.map(x=>[x,v[x]]))});
  }
  expected.index=String(Math.max(-1,...indexes)+1);
  const idx=forms[1].live.fields[key]?2:1;
  target=ids[idx];
  adding=idx===1?key:change.fields[table]?null:table;
  const addView=idx===2&&missingView;
  apps[2].missingViews=missingView?[name]:[];
  const action={app:target,...(adding?{field:adding}:{}),...(addView?{view:name}:{})};
  const {live,draft}=forms[idx];
  forms.forEach((pair,i)=>{
    if(!(command==='deploy'&&i===idx)&&!equal(pair.live,pair.draft))blocks.push(ids[i]+' 未反映の設定あり');
  });
  tab();
  if(command==='diagnose'){
    const state=blocks.length?'blocked':adding||addView?'ready':'current';
    return {state,apps,blocks,private:info.private,...(state==='ready'?{...action,ticket:await issue('stage')}:{})};
  }
  check(!blocks.length&&(adding||addView)&&prev.fingerprint===await digest()&&prev.until>Date.now(),
    '対象または設定が変わりました。下書きと実物を確認');
  const desired=!adding?live.layout:idx===2?live.layout.flatMap(r=>r.type==='ROW'&&r.fields?.some(f=>f.code==='next_step')?[r,tableRow]:[r]):live.layout.map(r=>r.code===group?{...r,layout:[...r.layout,row]}:r);
  const checked=(x,rev)=>{
    if(idx===2){
      const {[name]:added,...rest}=x.views;
      check(addView?sameView(added)&&added.name===name&&/^[1-9]\d*$/.test(added.id)&&
        !viewIds.has(String(added.id))&&String(added.index)===expected.index&&equal(rest,views):equal(x.views,views),
        '新旧一覧の設定・ID・順序が一致しません。反映・再送せず確認');
    }
    if(!adding)return check(x.rev===rev&&equal(x.fields,live.fields)&&equal(x.layout,live.layout),'既存フォームが変わりました');
    const {[adding]:field,...rest}=x.fields;
    check(x.rev===rev&&(idx===2?validTable(field)&&equal(Object.keys(field.fields).sort(),Object.keys(tableDef.fields).sort()):field?.code===key&&field.type===def.type&&field.label===def.label&&
      !field.required&&!field.unique&&!field.defaultValue&&!field.expression)&&
      equal(rest,live.fields)&&equal(x.layout,desired),'追加欄・既存項目・配置の照合に失敗。再送せず実物を確認');
  };
  if(command==='stage'){
    let rev=live.rev;
    if(adding){
      const after=revision(await api('preview/app/form/fields','POST',{app:target,revision:rev,properties:{[adding]:idx===1?def:tableDef}}));
      check(+after>+rev,'項目追加後の版が不明。再送せず確認');
      rev=revision(await api('preview/app/form/layout','PUT',{app:target,revision:after,layout:desired}));
      check(+rev>+after,'配置後の版が不明。再送せず確認');
    }
    if(addView){
      const after=revision(await api('preview/app/views','PUT',{app:target,revision:rev,views:{...existing,[name]:expected}}));
      check(+after>+rev,'一覧追加後の版が不明。再送せず確認');
      rev=after;
    }
    forms[idx].draft=await form(target,true);
    checked(forms[idx].draft,rev);
    check(equal(await form(target,false),live),'運用側が変更されています');
    return {state:'staged',...action,revision:rev,ticket:await issue('deploy')};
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
      check(+current.rev>=+draft.rev&&equal(current.views,draft.views)&&equal(current,await form(target,true)),'反映後の版・設定を照合できません');
      tab();
      return {state:'updated',...action,revision:current.rev};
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
