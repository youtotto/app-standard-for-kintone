// Offline expression generator. No network or execution of the supplied JS/CSS in Node.
import {readFileSync,lstatSync} from 'node:fs';
import {basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Script} from 'node:vm';
import {createHash} from 'node:crypto';
import {readTargets} from './cycle.mjs';

async function uploadFile(checkTab,{name,blob},label){
  checkTab();
  try{
    const form=new FormData();
    const csrf=globalThis.kintone.getRequestToken();
    if(typeof csrf!=='string'||!csrf.trim())throw Error();
    form.append('__REQUEST_TOKEN__',csrf);
    form.append('file',blob,name);
    const res=await fetch(location.origin+'/k/v1/file.json',{
      method:'POST',mode:'same-origin',credentials:'same-origin',redirect:'error',
      headers:{'X-Requested-With':'XMLHttpRequest'},body:form
    });
    if(!res.ok)throw Error();
    const {fileKey}=await res.json();
    if(typeof fileKey!=='string'||!fileKey.trim())throw Error();
    return {type:'FILE',file:{fileKey}};
  }catch{
    throw Error(label+'の送信失敗または結果不明 '+name+'。再送せず進捗と権限を確認');
  }
}

function localFile(spec){
  const m=/^(desktop|mobile):(add|replace):(.+)$/.exec(spec);
  if(!m)throw Error('desktop:add:FILE または mobile:replace:FILE の形式を確認');
  const [,device,action,path]=m,name=basename(path),kind=name.split('.').at(-1);
  if(!['js','css'].includes(kind)||!/^[^.\s][^<>:"/\\|?*\x00-\x1f]*\.(js|css)$/.test(name)||
     !lstatSync(path).isFile())throw Error('指定できるのは通常の .js / .css ファイルだけです');
  const bytes=readFileSync(path),text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  if(!text.trim()||text.includes('\0'))throw Error('空またはバイナリのファイルです');
  if(kind==='js')new Script(text,{filename:name,displayErrors:false});
  return {device,action,name,kind,data:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')};
}

// The expression runs in the designated ordinary space tab only. Never return keys or URL parameters.
async function customize({command,host,space,app,revision,scope,files,receipt,via},send,lookup){
  const result={command,host,space,app,ok:false,step:'target',writeStarted:false};
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const tab=()=>check(location.origin==='https://'+host&&/^\/k\/?$/.test(location.pathname)&&
    new RegExp('^#/space/'+space+'(?:[/?]|$)').test(location.hash)&&
    typeof globalThis.kintone?.api==='function','対象の通常スペースとログイン状態を確認');
  async function api(path,body,method='GET'){
    tab();
    try{return await globalThis.kintone.api('/k/v1/'+path+'.json',method,body)}
    catch(e){
      const code=/^[A-Z][A-Z0-9_]{1,40}$/.test(e?.code??'')?e.code:'応答不明';
      throw Error(method+' '+path+' '+code);
    }
  }
  const target=async()=>{
    if(via){
      tab();
      const {settings:[a]}=await lookup(via);
      tab();
      check(a.app===app&&a.target===via.expected&&!a.nameMismatch,'台帳と対象アプリのID・所属・名称を確認');
      result.name=a.name;result.appSpace=a.space;
      return;
    }
    const a=await api('app',{id:app});
    check(String(a.appId)===app&&String(a.spaceId)===space,'対象アプリとスペースが不一致');
    result.name=a.name;
  };
  const slots=['desktop','mobile'].flatMap(dev=>['js','css'].map(kind=>[dev,kind]));
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const rev=r=>{check(/^\d+$/.test(String(r?.revision)),'設定版が不明');return String(r.revision)};
  async function read(preview){
    const obj=await api((preview?'preview/':'')+'app/customize',{app});
    check(['NONE','ADMIN','ALL'].includes(obj.scope),'適用範囲が不明');
    const view={scope:obj.scope,desktop:{},mobile:{}},payload={desktop:{},mobile:{}};
    for(const [dev,kind] of slots){
      const items=obj[dev]?.[kind];
      check(Array.isArray(items),'既存設定が不明');
      const list=payload[dev][kind]=[];
      view[dev][kind]=items.map(item=>{
        if(item.type==='URL'&&typeof item.url==='string'&&item.url){
          list.push({type:'URL',url:item.url});
          return {url:item.url};
        }
        const f=item.file;
        check(item.type==='FILE'&&f?.name&&f.fileKey&&/^\d+$/.test(String(f.size)),'既存ファイルが不明');
        list.push({type:'FILE',file:{fileKey:f.fileKey}});
        return {name:f.name,size:String(f.size)};
      });
    }
    return {revision:rev(obj),view,payload};
  }
  const summary=r=>JSON.parse(JSON.stringify({revision:r.revision,...r.view},(k,v)=>k==='url'?'URL':v));
  async function digest(bytes){
    const hash=await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
  }
  async function ticket(live,draft){
    // A consistency check, not a substitute for the user's deployment approval.
    const snapshot=[host,space,app,...(via?[via.expected]:[]),live.revision,draft.revision,live.view,draft.view];
    return live.revision+'-'+draft.revision+'-'+await digest(new TextEncoder().encode(JSON.stringify(snapshot)));
  }
  function start(key){
    tab();
    const lock=Symbol.for('kintone-chat-agent.customize.'+[app,command,key].join('.'));
    check(!globalThis[lock],'同じ版に対する処理履歴あり。再送せず照合');
    Object.defineProperty(globalThis,lock,{value:true});
    result.writeStarted=true;
  }
  try{
    await target();
    result.step='inspect';
    const live=await read(false),draft=await read(true);
    result.live=summary(live);result.draft=summary(draft);
    if(command==='inspect'){
      if(via)await target();
      return {...result,ok:true};
    }
    if(command==='stage'){
      check(live.revision===revision&&draft.revision===revision&&same(live.view,draft.view),
        '未反映の編集または設定版の差異あり');
      const {view,payload}=draft;
      check(scope===view.scope||slots.every(([d,k])=>!view[d][k].length),
        '既存の適用範囲を変更できません');
      view.scope=scope;
      const changes=[];
      result.step='preflight';
      for(const {device,kind,name,action,data,sha256} of files){
        const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
        check(await digest(bytes)===sha256,'受け渡したファイルの内容が不一致');
        const entries=view[device][kind];
        const matches=entries.filter(e=>e.name?.normalize().toLowerCase()===name.normalize().toLowerCase());
        check(action==='add'?matches.length===0:matches.length===1&&matches[0].name===name,
          '同名または差し替え対象が不明 '+name);
        const pos=action==='add'?entries.length:entries.indexOf(matches[0]);
        check(pos<30&&entries.length<=30,'ファイル数の上限を超えます');
        entries[pos]={name,size:String(bytes.length)};
        const blob=new Blob([bytes],{type:kind==='js'?'text/javascript':'text/css'});
        changes.push({device,kind,pos,name,action,sha256,blob});
      }
      result.changes=changes.map(({blob,...info})=>info);
      await target();
      start(revision);
      for(const [i,change] of changes.entries()){
        if(via&&i>0)await target();
        result.step='upload '+change.name;
        payload[change.device][change.kind][change.pos]=await send(tab,change,'JS/CSS');
      }
      result.step='save';
      await target();
      const saved=rev(await api('preview/app/customize',{app,revision,scope,...payload},'PUT'));
      result.savedRevision=saved;
      result.step='verify-stage';
      const actual=await read(true),current=await read(false);
      check(saved!==revision&&actual.revision===saved&&same(actual.view,view)&&
        current.revision===revision&&same(current.view,live.view),'保存後の設定に差異あり');
      if(via)await target();
      return {...result,ok:true,step:'staged',draft:summary(actual),receipt:await ticket(current,actual)};
    }
    check(command==='deploy'&&draft.revision!==live.revision&&receipt===await ticket(live,draft),
      '対象、版、または下書きが保存直後と異なります');
    await target();
    result.step='deploy';
    start(draft.revision);
    await api('preview/app/deploy',{apps:[{app,revision:draft.revision}]},'POST');
    result.step='status';
    for(let i=0;i<90;i++){
      const state=await api('preview/app/deploy',{apps:[app]});
      const status=state.apps.find(x=>String(x.app)===app)?.status;
      if(status==='SUCCESS'){
        result.step='verify-live';
        const after=await read(false),next=await read(true);
        check(same(after.view,draft.view)&&same(next.view,draft.view)&&after.revision===next.revision&&
          after.revision!==live.revision,'運用設定に差異あり');
        if(via)await target();
        return {...result,ok:true,step:'deployed',live:summary(after),draft:summary(next)};
      }
      check(status==='PROCESSING','反映失敗または状態不明');
      await new Promise(resolve=>setTimeout(resolve,1000));
    }
    throw Error('反映待ちのまま時間切れ');
  }catch(e){
    return {...result,reason:e.message,action:result.writeStarted?'再送せず設定と進捗を照合':'対象・設定・権限を確認'};
  }
}

export function expression(command,host,space,app,...args){
  space=String(space);
  const expected=String(app),parts=expected.split(':');
  const bound=parts.length!==1;
  if(bound&&parts.shift()!==host)throw Error('アプリ管理とホストが不一致');
  app=parts[0];
  if(bound&&(parts.length!==8||parts[1]!==space||new Set([app,...parts.slice(2,5)]).size!==4||
      !parts.every(s=>/^[1-9]\d*$/.test(s)&&Number.isSafeInteger(+s))))throw Error('アプリ管理から取得した target を確認');
  if(!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cybozu\.com$/.test(host??'')||
    ![space,app].every(s=>/^[1-9]\d*$/.test(s)&&Number.isSafeInteger(Number(s))))throw Error('HOST SPACE APP を確認');
  const options={command,host,space,app};
  if(bound){
    const [,,biz,apps,changes,id]=parts;
    options.via={mode:'app',domain:host,space,biz,apps,changes,id,expected};
  }
  if(command==='stage'){
    const [revision,scope,...specs]=args;
    if(!/^\d+$/.test(revision)||!['ADMIN','ALL'].includes(scope)||!specs.length)
      throw Error('stage HOST SPACE APP REV ADMIN|ALL desktop:add:FILE ...');
    const files=specs.map(localFile);
    const keys=files.map(f=>f.device+'/'+f.name.normalize().toLowerCase());
    if(new Set(keys).size!==keys.length)throw Error('同一端末に同名ファイルを複数指定できません');
    Object.assign(options,{revision:String(revision),scope,files});
  }else if(command==='deploy'){
    if(args.length!==1||!/^\d+-\d+-[a-f0-9]{64}$/.test(args[0]))throw Error('deploy HOST SPACE APP RECEIPT');
    options.receipt=args[0];
  }else if(command!=='inspect'||args.length)throw Error('inspect HOST SPACE APP');
  const upload=command==='stage'?uploadFile.toString():'null';
  const extra=bound?','+upload+','+readTargets.toString():command==='stage'?','+upload:'';
  return ('('+customize.toString()+')('+JSON.stringify(options)+extra+')').replace(/\r\n?/g,'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{process.stdout.write(expression(...process.argv.slice(2)))}
  catch(e){console.error(e.message);process.exitCode=1}
}
