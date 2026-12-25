// Pure helpers are also serialized into the page expression. Never store raw settings.
export function readReference(raw,app,key) {
  if (raw === undefined) return {state:'unavailable'};
  if (raw === '' || raw === null) return {state:'empty'};
  let r;
  try { r=JSON.parse(raw); } catch { return {state:'invalid'}; }
  const digest=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
  const single=['process','appAcl','fieldAcl','recordAcl','custom','general','perRecord','reminder','plugin'];
  const basic=['field','view','action','layout'];
  const list=Array.isArray,num=Number.isSafeInteger,bool=x=>typeof x==='boolean';
  const valid=([k,,,v])=>{
    if(r.format===1)return basic.includes(k);
    if(!list(v))return false;
    const [a,b,c,d,e]=v;
    if(k==='field')return typeof a==='string'&&/^[A-Z0-9_?]+$/.test(a)&&bool(b)&&bool(c)&&(d===null||bool(d))&&num(e);
    if(k==='layout')return num(a)&&list(b)&&b.every(t=>list(t)&&num(t[0])&&list(t[1])&&t[1].every(num));
    if(k==='view')return num(a)&&bool(b)&&list(c)&&c.every(num);
    if(k==='action')return num(a)&&bool(b);
    if(k==='process')return bool(a)&&list(b)&&list(c)&&
      b.every(t=>list(t)&&digest(t[0])&&['ALL','ANY','ONE','-'].includes(t[1])&&num(t[2])&&digest(t[3]))&&
      c.every(t=>list(t)&&digest(t[0])&&num(t[1])&&num(t[2])&&bool(t[3])&&bool(t[4])&&digest(t[5]));
    if(k==='custom')return ['NONE','ADMIN','ALL'].includes(a)&&[b,c,d,e].every(num);
    return single.includes(k)&&num(a)&&num(b);
  };
  if (![1,2].includes(r?.format) || r.app!==String(app) || r.key!==key ||
      typeof r.revision!=='string' || !/^\d+$/.test(r.revision) ||
      !/^[1-9]\d*$/.test(r.change??'') || !/^[1-9]\d*$/.test(r.space??'') ||
      !Array.isArray(r.items) || !r.items.every(t=>Array.isArray(t)&&t.length===(r.format===1?3:4)&&
        valid(t)&&digest(t[1])&&digest(t[2])) ||
      (r.format===2&&single.some(k=>r.items.filter(t=>t[0]===k).length!==1)) ||
      new Set(r.items.map(t=>t[1])).size!==r.items.length ||
      r.items.filter(t=>t[0]==='layout').length!==1 || !r.items.some(t=>t[0]==='field') ||
      !digest(r.checksum)) return {state:'invalid'};
  const {checksum,...body}=r;
  const signed=JSON.stringify(body,Object.keys(body).sort());
  return {state:'recorded',data:r,signed};
}

export async function hashSettings(v,asText=false){
  const json=asText?v:JSON.stringify(v,(_,x)=>x && typeof x==='object'&&!Array.isArray(x)
    ?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
  const buf=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(json));
  return Array.from(new Uint8Array(buf),b=>b.toString(16).padStart(2,'0')).join('');
}

export function compareVersion(ref,s) {
  if (!ref.data) return {state:ref.state,review:true};
  const {revision,change,space}=ref.data;
  const state=space!==s.space?'moved':revision!==s.revision?'versionChanged':'sameVersion';
  return {state,previous:revision,change,...(ref.data.format===1?{expanded:true}:{}),review:state!=='sameVersion'||ref.data.format===1};
}

// Only app mode computes differences. No expressions, filter values, URLs or names in the baseline.
export async function inspectApp(opt,readTargets,readReference,compareVersion,hash,survey,describe,write) {
  const slot=Symbol.for('app-standard-for-kintone.pending.v3');
  if(!write)delete globalThis[slot];
  const {base,raw,get,tab,guard,rev}=await readTargets({...opt,compare:true});
  const s=base.settings[0], a=base.targets[0];
  const ref=readReference(raw,s.app,s.key);
  // Keep the status accessible even when a browser bridge truncates nested objects.
  const result=()=>Object.assign(base,{state:s.comparison.state,review:s.comparison.review});
  base.notice='運用側13種類を照合。詳細は要約。コード本文・プラグイン内部設定・下書きは対象外。差異は記録漏れ・変更者・利用可否を確定しない。review=true は継承前に照合。';
  if(write)guard(!s.nameMismatch&&['empty','recorded'].includes(ref.state),'比較基準または対象を確認。未保存');
  // One pending comparison per page. Keep the comparison digest local to this page.
  const pending=globalThis[slot];
  if(write)guard(pending && pending.id===opt.checkId && pending.until>Date.now(),
    '同じタブで再照合してください。未保存');
  if(s.nameMismatch) {s.comparison={state:'nameMismatch',review:true};return result();}
  const {entries:items,names,kinds,missing,revision,links}=await survey(get,s.app,s.revision,hash,guard);
  tab();
  s.revision=revision;
  s.comparison=compareVersion(ref,s);
  const c=s.comparison;
  if(['unavailable','invalid','moved'].includes(c.state)){
    guard(!write,'比較基準または所属を確認。未保存');return result();
  }
  if(ref.data&&await hash(ref.signed,true)!==ref.data.checksum){
    guard(!write,'比較基準の不整合。未保存');s.comparison={state:'invalid',review:true};return result();
  }
  const old=ref.data?.items??[],prior=new Map(old.map(t=>[t[1],t]));
  const diff=[],details=[],areas=new Set(),ops={added:'追加',changed:'変更',removed:'削除'};
  const original=['field','view','layout','action'];
  const extra=Object.keys(kinds).filter(k=>!original.includes(k));
  const unavailable=k=>missing.some(x=>x.startsWith(kinds[k]+'（'));
  const title=d=>kinds[d.kind]+ops[d.op]+(d.name&&d.kind!=='layout'?' '+d.name:d.count?' '+d.count+'件':'');
  if(c.expanded)base.firstInspection=extra.filter(k=>!unavailable(k)).map(k=>kinds[k]);
  for(const [kind,id,sum,shape] of items){
    const prev=prior.get(id);
    prior.delete(id);
    if(!ref.data||prev?.[2]===sum||(c.expanded&&extra.includes(kind)))continue;
    const d={kind,op:prev?'changed':'added'};
    if(original.includes(kind))d.name=names.get(id);
    diff.push(d);
    const from=prev?describe(kind,prev[3],old,names):null, to=describe(kind,shape,items,names);
    let text=title(d)+'　'+(from===null?to:from===to?to+'（表示した内訳以外に差。実設定を確認）':from+' ⇒ '+to);
    if(kind==='layout'&&prev?.[3]&&!unavailable('field')){
      const places=(rows,all)=>new Map(rows.map(([i,p])=>[all[i]?.[1],p.join('.')]));
      const before=places(prev[3][1],old),after=places(shape[1],items);
      const moved=[];
      for(const id of new Set([...before.keys(),...after.keys()]))
        if(before.get(id)!==after.get(id))moved.push((names.get(id)??'旧項目')+' '+(before.get(id)??'なし')+'→'+(after.get(id)??'なし'));
      if(moved.length)text=title(d)+'（行.列、グループ内は階層順） '+moved.join('、');
    }
    if(kind==='process'&&prev?.[3]){
      for(const i of [1,2]){
        const before=new Map(prev[3][i].map(t=>[t[0],t.at(-1)]));
        for(const t of shape[i])if(before.has(t[0])&&before.get(t[0])!==t.at(-1))
          text+=' / '+names.get(t[0])+(i===1?' の作業者指定が変更':' の遷移先・条件・実行者等に変更');
      }
    }
    details.push(text);
  }
  for(const kind of new Set([...prior.values()].map(t=>t[0]))){
    if(unavailable(kind))continue;
    const d={kind,op:'removed',count:[...prior.values()].filter(t=>t[0]===kind).length};
    diff.push(d);details.push(title(d)+'（旧名称は履歴で確認）');
  }
  if(ref.data){
    c.diff=diff;
    c.state=diff.length?'different':c.expanded?'expanded':c.state==='sameVersion'?'matched':'versionOnly';
    c.review=c.state!=='matched';
  }
  base.differences=diff.map(title);
  base.details=details;
  if(links.length&&diff.some(d=>['process','field'].includes(d.kind)))base.relatedFields=links;
  if(diff.some(d=>d.kind==='process')){
    base.checkProcess='作業者と対象、実行条件、遷移先、進行中レコードへの影響を確認。承認を要する業務の範囲は本人に確認';
  }
  if(c.expanded&&items.some(t=>t[0]==='process')){
    base.firstProcess=describe('process',items.find(t=>t[0]==='process')[3],items,names);
  }
  const snapshot={format:2,app:s.app,key:s.key,space:s.space,revision:s.revision,items};
  if(JSON.stringify({...snapshot,change:'9'.repeat(16),checksum:'0'.repeat(64)}).length>60000)
    missing.push('比較用データの上限超過。分割保存・切り捨て不可');
  if(missing.length){
    delete globalThis[slot];
    guard(!write,'取得内容不足。未保存');
    c.state='incomplete';c.review=true;base.missing=missing;
    return result();
  }
  if(c.review){
    const counts=new Map();
    for(const d of diff){
      const label=kinds[d.kind]+ops[d.op];
      counts.set(label,(counts.get(label)??0)+(d.count??1));
      areas.add(d.name&&d.kind!=='layout'?d.name:kinds[d.kind]);
    }
    if(c.expanded)areas.add('追加範囲');
    if(c.state==='versionOnly'||(c.expanded&&revision!==c.previous&&!diff.length))areas.add('版変更理由');
    c.reviewAreas=base.reviewAreas=[...areas];
    const summary=(diff.length?[...counts].map(([k,n])=>k+n+'件').join('、')
      :ref.data?'比較'+(c.expanded?4:13)+'種に差分なし':'初回照合')+(c.expanded?'、追加9種は初回確認':'');
    c.evidence='【App ID '+s.app+'／設定版'+(c.previous?c.previous+'→':'')+s.revision+'／'+summary+'】';
    base.evidence=c.evidence;
  }
  const verify=async()=>{
    const {records}=await get('records',{app:a.app,query:'$id = '+a.id+' limit 2',fields:['$id','$revision']});
    guard(records?.length===1&&String(records[0].$id?.value)===a.id&&rev(records[0].$revision?.value)===a.revision,
      '照合中に台帳変更。再取得');
    guard(rev((await get('app/form/fields',{app:s.app})).revision)===s.revision,'照合中に設定変更。再取得');
  };
  await verify();
  const fingerprint=c.review?await hash([s.target,raw,snapshot]):null;
  tab();
  if(!write){
    if(fingerprint){
      const id='check-'+crypto.randomUUID().slice(0,8);
      globalThis[slot]=Object.freeze({id,fingerprint,until:Date.now()+15*60*1000});
      base.checkId=id;
    }
    return result();
  }
  guard(fingerprint && pending.fingerprint===fingerprint,'照合結果が変化。再取得');
  const consume=()=>{
    guard(globalThis[slot]===pending && pending.until>Date.now(),'照合結果が変化。再取得');
    delete globalThis[slot];
  };
  return write({opt,s,a,snapshot,get,tab,guard,rev,hash,verify,consume});
}