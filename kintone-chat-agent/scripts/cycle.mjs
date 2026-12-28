// Build a GET-only page expression offline. A reading never grants permission.
import {pathToFileURL} from 'node:url';

import {progress} from './confirmations.mjs';
import {survey,describe} from './survey.mjs';
import {inspectApp,readReference,compareVersion,hashSettings} from './settings.mjs';

// Keep the direct call and the generated page expression on the same code path.
function readers(mode){
  if(mode==='app')return [inspectApp,readTargets,readReference,compareVersion,hashSettings,survey,describe];
  if(mode==='locate')return [readTargets];
  if(mode==='screen')return [readTargets,readScreen];
  if(mode==='check')return [checkCycle,readTargets,readReference,compareVersion,hashSettings,progress];
  throw Error('app / locate / screen / check');
}

export async function readCycle(opt){
  const [run,...helpers]=readers(opt.mode);
  return run(opt,...helpers);
}

export async function readTargets(opt,readScreen){
  const {domain,space,biz,apps,changes,id,mode}=opt;
  const guard=(ok,msg)=>{if(!ok)throw Error(msg)};
  const tab=()=>guard(location.origin==='https://'+domain&&/^\/k\/?$/.test(location.pathname)&&
    new RegExp('^#/space/'+space+'(?:[/?]|$)').test(location.hash),'指定した通常スペースを確認');
  const get=async(path,body)=>{
    tab();
    let r;
    try{r=await globalThis.kintone.api('/k/v1/'+path+'.json','GET',body)}
    catch(e){
      const code=/^[A-Z][A-Z0-9_]{1,40}$/.test(e?.code??'')?e.code:'応答不明';
      throw Error('GET '+path+' '+code+'。対象と閲覧権限を確認');
    }
    tab();return r;
  };
  const valid=x=>/^[1-9]\d*$/.test(String(x))&&Number.isSafeInteger(+x);
  const nonempty=x=>typeof x==='string'&&x.trim().length>0;
  const distinct=a=>[...new Set(a)];
  const rev=r=>{guard(/^\d+$/.test(String(r)),'版を確認');return String(r)};
  const sp=await get('space',{id:space});
  guard(String(sp.id)===space&&sp.isGuest===false,'通常スペースを確認');
  async function appInfo(id,name){
    const x=await get('app',{id});
    guard(String(x.appId)===id&&nonempty(x.name)&&valid(x.spaceId),'対象の所属と名称を確認');
    if(name)guard(String(x.spaceId)===space&&x.name===name,'管理アプリの所属と名称を確認');
    else if(String(x.spaceId)!==space){
      const dest=await get('space',{id:String(x.spaceId)});
      guard(String(dest.id)===String(x.spaceId)&&dest.isGuest===false,'業務アプリの所属先が通常スペースか確認');
    }
    return x;
  }
  const ids=[biz,apps,changes];
  for(const [i,name] of ['業務管理','アプリ管理','開発・改善管理'].entries())await appInfo(ids[i],name);
  const link=(a,n)=>'https://'+domain+'/k/'+a+'/show#record='+n;
  const sys=['$id','$revision'];
  const extraFields=opt.compare||mode==='check'?['settings_baseline']:[];
  const inventory=['app_key','app_name','kintone_id','main_biz','also_biz'];
  function values(record,fields){
    const plain=(r,keys)=>Object.fromEntries(keys.map(k=>{
      guard(r?.[k]&&Object.hasOwn(r[k],'value'),'不足または非表示の項目 '+k);
      const v=r[k].value;
      return [k,Array.isArray(v)?v.map(row=>row?.value&&row.id!=null?plain(row.value,Object.keys(row.value)):row?.code??row):v];
    }));
    const x=plain(record,[...fields,...sys]);
    guard(valid(x.$id),'レコード番号を確認');rev(x.$revision);
    return x;
  }
  async function one(app,key,value,fields){
    guard(nonempty(value)&&value.length<=40&&!/[\u0000-\u001f]/.test(value),'固定IDを確認');
    const query=key+' = '+JSON.stringify(value)+' limit 2';
    const {records}=await get('records',{app,query,fields:[...fields,...sys,...(app===apps?extraFields:[])]});
    guard(records?.length===1&&records[0][key]?.value===value,'同じ固定IDの記録を1件確認 '+key);
    const row=values(records[0],fields);
    if(app===apps&&mode==='check')row.raw=records[0].settings_baseline?.value;
    return row;
  }
  // Only an inventory row can lead outside the management space. Never follow a stored URL.
  async function resolve(a){
    const app=String(a.kintone_id);
    guard(valid(app)&&!ids.includes(app)&&!settings.some(x=>x.app===app),'業務アプリIDの重複・欠落・管理用IDとの混同');
    guard(nonempty(a.app_key)&&nonempty(a.app_name)&&valid(a.$revision),'アプリ管理の固定ID・アプリ名・版を確認');
    const target=[domain,app,space,...ids,a.$id,a.$revision].join(':');
    if(opt.expected)guard(opt.expected.startsWith(target+':'),'台帳の対象または版が変更されました。再確認');
    const info=await appInfo(app),dest=String(info.spaceId);
    const source={app,name:info.name,space:dest,key:a.app_key,url:'https://'+domain+'/k/'+app+'/',target:target+':'+dest};
    if(opt.expected)guard(source.target===opt.expected,'対象の所属スペースが変更されました。再確認');
    if(a.app_name!==info.name){
      source.nameMismatch=true;
      guard(!readScreen&&mode!=='check','アプリ管理と実機の名称が不一致。対象を確認');
    }
    if(readScreen)await readScreen(source,info,get,rev,guard);
    settings.push(source);
  }
  const settings=[];
  if(mode==='app'){
    const fields=['app_key','app_name','kintone_id'];
    const {records}=await get('records',{app:apps,query:'$id = '+id+' limit 2',fields:[...fields,...sys,...extraFields]});
    guard(records?.length===1&&String(records[0]?.$id?.value)===id,'アプリ管理の対象レコードと閲覧権限を確認');
    const a=values(records[0],fields);
    await resolve(a);
    const base={mode,targets:[{app:apps,id,key:a.app_key,revision:a.$revision,url:link(apps,id)}],settings};
    return opt.compare?{base,raw:records[0].settings_baseline?.value,get,tab,guard,rev}:base;
  }
  const current=(await get('record',{app:changes,id})).record;
  const c=values(current,['change_key','main_biz','main_app','also_apps','parent_key']);
  guard(String(c.$id)===id&&nonempty(c.change_key)&&nonempty(c.main_biz)&&nonempty(c.main_app),'対応と主対象を確認');
  function extra(table,code){
    guard(Array.isArray(table)&&table.every(x=>Object.hasOwn(x,code)&&(!nonempty(x.relation_note)||nonempty(x[code]))),'副対象の指定を確認');
    return table.map(x=>x[code]).filter(nonempty);
  }
  const appKeys=distinct([c.main_app,...extra(c.also_apps,'also_app_id')]);
  const bs=[c.main_biz],inventoryRows=[],businessRows=[];
  for(const key of appKeys){
    const a=await one(apps,'app_key',key,inventory);
    inventoryRows.push(a);
    bs.push(a.main_biz,...extra(a.also_biz,'also_biz_id'));
    await resolve(a);
  }
  const bizKeys=distinct(bs);
  for(const b of bizKeys)businessRows.push(await one(biz,'biz_key',b,['biz_key']));
  const entries=[
    ...businessRows.map(x=>[biz,x,'biz_key']),
    ...inventoryRows.map(x=>[apps,x,'app_key']),
    [changes,c,'change_key']
  ];
  const targets=entries.map(([app,x,key])=>({app,id:x.$id,key:x[key],revision:x.$revision,url:link(app,x.$id)}));
  const base={mode,targets,settings,parentKey:c.parent_key||null};
  if(mode!=='check')return base;
  return {base,current,appKeys,bizKeys,get,link,guard,rev,valid,inventoryRows};
}

async function readScreen(source,info,get,rev,guard){
  const fetchRevision=async path=>{
    const response=await get('app/'+path,{app:source.app});
    if(source.revision===undefined)source.revision=rev(response.revision);
    else guard(rev(response.revision)===source.revision,'設定が変わりました。再取得');
    return response;
  };
  const {properties}=await fetchRevision('form/fields');
  const {layout}=await fetchRevision('form/layout');
  const {views}=await fetchRevision('views');
  const general=await fetchRevision('settings');
  const {actions}=await fetchRevision('actions');
  guard(properties&&Array.isArray(layout)&&views&&actions,'画面の情報不足。手動照合');

  // Return screen text without markup or formulas.
  const clean=x=>String(x??'').replace(/<[^>]*>/g,' ').replace(/&nbsp;|&#160;/g,' ').replace(/\s+/gu,' ').trim();
  const labels=[];
  function walk(nodes,path){
    for(const [n,x] of nodes.entries()){
      const pos=path+'/'+(x.code||n+1);
      if(x.type==='LABEL')labels.push({at:pos,text:clean(x.label)});
      else if(Array.isArray(x.layout||x.fields))walk(x.layout||x.fields,pos);
    }
  }
  walk(layout,'form');
  source.guide={description:clean(general.description??info.description),labels,
    fields:Object.values(properties).map(f=>[f.code,f.label,f.type]),
    views:Object.entries(views).map(([name,v])=>[name,v.filterCond??'']),
    actions:Object.keys(actions)};
  await fetchRevision('form/fields');
}

async function checkCycle(opt,readTargets,readReference,compareVersion,hashSettings,progress){
  const {changes,id}=opt;
  const {base,current,appKeys,bizKeys,get,link,guard,rev,valid,inventoryRows}=await readTargets(opt);
  const revisionOf=async app=>rev((await get('app/form/fields',{app})).revision);
  for(const [i,s] of base.settings.entries()){
    s.revision=await revisionOf(s.app);
    const ref=readReference(inventoryRows[i].raw,s.app,s.key);
    s.comparison=ref.data&&await hashSettings(ref.signed,true)!==ref.data.checksum
      ?{state:'invalid',review:true}:compareVersion(ref,s);
  }

  const list=keys=>'('+keys.map(k=>JSON.stringify(k)).join(',')+')';
  const apps=list(appKeys);
  const query='main_app in '+apps+' or also_app_id in '+apps+' or main_biz in '+list(bizKeys)+' limit 500';
  const status=['readiness','review_state','change_state'];
  const fields=['$id','$revision',...status,'change_type','effective_on'];
  const result=await get('records',{app:changes,query,fields,totalCount:true});
  const rows=Array.isArray(result?.records)?result.records:[];
  const warnings=new Set(),related=[],seen=new Set();
  for(const s of base.settings){
    const c=s.comparison;
    if(c.expanded)warnings.add('App ID '+s.app+' 旧基準で比較できない設定あり。台帳から照合');
    if(c.state==='versionChanged')warnings.add('App ID '+s.app+' 設定版 '+c.previous+'→'+s.revision+'。差分を確認');
    if(['invalid','moved'].includes(c.state))warnings.add('App ID '+s.app+' 比較基準・所属を再確認');
  }
  if(rows.length>=500)warnings.add('500件の上限に到達。残りの履歴を確認');
  if(Number(result?.totalCount)!==rows.length)warnings.add('関連履歴の取得件数を確認');

  // Include a visible stop on the requested record even when search results are incomplete.
  function inspect(row){
    const value=k=>row?.[k]?.value;
    const n=String(value('$id'));
    if(!valid(n)||seen.has(n)){
      warnings.add('履歴のレコード番号・重複を確認');return;
    }
    seen.add(n);
    const revision=/^\d+$/.test(value('$revision'))?String(value('$revision')):null;
    if(!revision)warnings.add('履歴の版を確認');
    else if(n===id)guard(revision===String(current.$revision.value),'読取中に記録が変更されました。再確認');
    const missing=status.some(k=>!value(k));
    if(missing)warnings.add('状態を取得できない履歴あり。原本と閲覧権限を確認');
    const [decision,review,state]=status.map(k=>value(k)||(n===id&&current[k]?.value));
    const operation=value('change_type')||(n===id&&current.change_type?.value);
    const stop=decision==='停止'||decision==='一部停止';
    const restart=operation==='運用変更'&&decision==='開始可';
    const issue=decision==='開始不可'||review==='要修正'?'停止・要修正':
      decision==='確認待ち'||state==='保留'?'保留・確認待ち':'';
    const event=stop?decision:restart?'運用変更・再開範囲を確認':'';
    const reason=[event,issue].filter(Boolean).join('／');
    if(reason){
      const effectiveOn=value('effective_on')||(n===id&&current.effective_on?.value)||null;
      if((stop||restart)&&!effectiveOn)warnings.add('対応'+n+'の判断の適用日を確認');
      related.push({id:n,revision,url:link(changes,n),reason,...(effectiveOn?{effectiveOn}:{})});
    }
  }
  for(const row of rows)inspect(row);
  if(!seen.has(id)){
    warnings.add('指定した対応が検索結果にない。対象と履歴全体を確認');
    inspect(current);
  }

  // Recheck the original targets after reading the related changes.
  for(const {app,id,revision} of base.targets){
    const last=(await get('record',{app,id})).record;
    guard(String(last.$id?.value)===String(id)&&rev(last.$revision?.value)===rev(revision),'読取中に記録が変更されました。再確認');
  }
  for(const s of base.settings)guard(await revisionOf(s.app)===s.revision,'読取中に設定変更。再確認');
  const items=current.confirmation_items?.value;
  const confirmations=Array.isArray(items)&&items.every(r=>['confirm_question','confirm_to','confirm_due','confirm_state','confirm_result','desk_ref'].every(k=>Object.hasOwn(r.value?.[k]??{},'value')))?
    progress(items.map(r=>Object.fromEntries(Object.entries(r.value).map(([k,v])=>[k,v.value])))):null;
  return {...base,related,confirmations,warnings:[...warnings],
    notice:'comparison は設定版のみの照合。差異・未確認は台帳から app で確認。閲覧できる主・副対象の検索結果のみ。該当なしでも検索漏れや権限外の記録があり得る。適用日と本人の判断で、今の利用に関わる停止範囲と再開範囲、保留・要修正を照合。運用の許可は判定しない。'};
}

export function cycleExpression(mode,domain,...args){
  const choice=mode==='app'&&['--names','--no-names'].includes(args.at(-1))?args.pop():null;
  if(!['app','locate','screen','check'].includes(mode)||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cybozu\.com$/.test(domain)||
      args.length!==5||args.some(x=>!/^[1-9]\d*$/.test(x)||!Number.isSafeInteger(+x))||new Set(args.slice(1,4)).size!==3)
    throw Error('app|locate|screen|check DOMAIN 管理SPACE 業務管理ID アプリ管理ID 開発改善管理ID レコード番号');
  const [space,biz,apps,changes,id]=args.map(String);
  const cfg=JSON.stringify({mode,domain,space,biz,apps,changes,id,...(choice?{keepNames:choice==='--names'}:{})});
  const [run,...helpers]=readers(mode);
  return ('('+run+')('+[cfg,...helpers].join(',')+')').replace(/\r\n?/g,'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(cycleExpression(...process.argv.slice(2)))}catch(e){console.error(e.message);process.exitCode=2}
}
