// Generates a page expression offline. No network, credentials or browser automation in Node.
import {gzipSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createManager,spaceCatalog} from './core.mjs';

const plan=JSON.parse(readFileSync(new URL('../assets/plan.json',import.meta.url),'utf8'));

// Static assets are bundled offline. Read-only commands never include the upload function or images.
function installerData(){
  const icons={};
  for(const token of ['@business','@application','@change']){
    const name=token.slice(1)+'.png';
    const bytes=readFileSync(new URL('../assets/icons/'+name,import.meta.url));
    if(bytes.length>800000||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')
      throw Error('同梱アイコンの形式・サイズを確認 '+name);
    icons[token]={name,data:bytes.toString('base64')};
  }
  return gzipSync(JSON.stringify({plan,icons}),{level:9}).toString('base64');
}

export async function uploadFile(checkTab,{name,blob},label){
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

// Only data is compressed. Decode all three images before creating anything.
async function prepareInstall(data,checkTab,send){
  if(typeof globalThis.kintone.getRequestToken!=='function'||typeof fetch!=='function'||
     typeof FormData!=='function'||typeof DecompressionStream!=='function')
    throw Error('このタブではアイコン付きの初期構築を実行できません');
  const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
  const stream=new Blob([decode(data)]).stream().pipeThrough(new DecompressionStream('gzip'));
  const {plan,icons}=await new Response(stream).json();
  const files=plan.map(({token})=>{
    const {name,data}=icons[token];
    return {name,blob:new Blob([decode(data)],{type:'image/png'})};
  });
  const upload=i=>send(checkTab,files[i],'アイコン');
  return {plan,upload,files};
}

// Runs only in the authorized Kintone space tab.
async function inSpace({command,domain,space,approval},catalog,design,manager,prepare,send){
  const key=Symbol.for('kintone-chat-agent.progress.'+space);
  const checkTab=()=>{
    if(location.origin!=='https://'+domain || !/^\/k\/?$/.test(location.pathname) ||
       !new RegExp('^#/space/'+space+'(?:[/?]|$)').test(location.hash))
      throw Error('対象の通常スペースを同じタブで開いてください');
    if(typeof globalThis.kintone?.api!=='function')
      throw Error('ログイン状態とページ内APIの利用可否を確認してください');
  };
  checkTab();
  const progress=()=> {
    const state=globalThis[key];
    if(!state)return {state:'unknown',ids:[]};
    return {state:state.state,ids:[...state.ids],last:{...state.last}};
  };
  if(command==='progress')return progress();
  const openLog=()=>{
    checkTab();
    if(globalThis[key])throw Error('このページに導入履歴あり。再作成せず進捗を照合');
    const log={state:'running',ids:[],last:{}};
    Object.defineProperty(globalThis,key,{value:log});
    return event=>{
      const {stage,path,method,app,revision}=event;
      if(stage==='after'&&path==='preview/app'&&/^[1-9]\d*$/.test(String(app)))log.ids.push(String(app));
      log.last={stage,path,method,app,revision};
      if(stage==='checked')log.state='verified';
    };
  };
  const api=async(path,method,body)=>{
    checkTab();
    if(method!=='GET'&&(command!=='create'||globalThis[key]?.state!=='running'||
       !['POST','PUT'].includes(method)||!/^preview\/app(?:\/(?:form\/(?:fields|layout)|views|settings|actions|reports|deploy))?$/.test(path)))
      throw Error('許可範囲外の書き込み');
    if(method!=='GET'&&path!=='preview/app'){
      const target=String(body.app??body.apps?.[0]?.app);
      if(!globalThis[key].ids.includes(target))throw Error('今回新設したアプリ以外は変更できません');
    }
    try {
      return await globalThis.kintone.api('/k/v1/'+path+'.json',method,body);
    } catch(e) {
      const code=/^[A-Z][A-Z0-9_]{1,48}$/.test(e?.code||'')?e.code:'応答不明';
      throw Error(method+' '+path+' '+code+'。再送せずログイン・権限・処理結果を照合');
    }
  };
  let started=false;
  try{
    if(command==='inspect'){
      const info=await catalog(design).inspect(api,space);
      return {command,ok:true,result:{domain,...info},progress:progress()};
    }
    const install=command==='create'?await prepare(design,checkTab,send):null;
    const engine=manager(install?.plan??design,ms=>new Promise(resolve=>setTimeout(resolve,ms)),catalog);
    const result=await engine.run({api,install,domain,space,command,approval,mode:'standard',
      openLog:()=>{const write=openLog();started=true;return write}});
    return {command,ok:true,result,progress:progress()};
  }catch(e){
    if(started)globalThis[key].state='interrupted';
    return {command,ok:false,reason:e.message,progress:progress()};
  }
}

export function pageExpression(command,domain,space,approval){
  if(!['inspect','create','verify','progress'].includes(command))throw Error('inspect / create / verify / progress');
  if(!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cybozu\.com$/.test(domain||''))throw Error('通常のcybozu.comホスト名を指定');
  if(!/^[1-9]\d*$/.test(String(space))||!Number.isSafeInteger(Number(space)))throw Error('スペース番号を確認');
  if(command==='create'){
    const [host,s,t,visibility,mode,...extra]=String(approval).split('/');
    if(host!==domain||s!==String(space)||!/^[1-9]\d*$/.test(t)||!['private','public'].includes(visibility)||mode!=='standard'||extra.length)
      throw Error('対象ドメイン、スペース、スレッド、公開区分、標準版指定を照合してください');
  }else if(approval!==undefined)throw Error('読み取りに作成引数は不要です');
  const options=JSON.stringify({command,domain,space:String(space),approval});
  const design=command==='inspect'?plan.map(({name})=>({name})):command==='create'?installerData():plan;
  const parts=command==='progress'?[]:[spaceCatalog.toString(),JSON.stringify(design)];
  if(command==='verify'||command==='create')parts.push(createManager.toString());
  if(command==='create')parts.push(prepareInstall.toString(),uploadFile.toString());
  const args=parts.map(x=>','+x).join('');
  return ('('+inSpace.toString()+')('+options+args+')').replace(/\r\n?/g,'\n').replaceAll('\u2007','\\u2007');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    if(process.argv.length>6)throw Error('引数が多すぎます');
    process.stdout.write(pageExpression(...process.argv.slice(2)));
  }catch(e){console.error(e.message);process.exitCode=1}
}
