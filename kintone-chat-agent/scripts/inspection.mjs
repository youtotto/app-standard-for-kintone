// Start from an explicitly selected page. No tab or application enumeration.
export async function locate(o){
  const {domain,actor,today}=o;
  const changes=String(globalThis.kintone?.app?.getId());
  const root='/k/'+changes+'/',list=location.pathname===root;
  const id=list?null:String(kintone.app.record.getId());
  const href=location.href;
  const guard=()=>{
    if(!/^[1-9]\d*$/.test(changes)||location.origin!=='https://'+domain||location.href!==href||
      kintone.getLoginUser()?.code!==actor||String(kintone.app.getId())!==changes||
      (o.changes&&changes!==o.changes)||(list?!!location.hash:
        (location.pathname!==root+'show'||!/^[1-9]\d*$/.test(id)||String(kintone.app.record.getId())!==id||
         !new RegExp('^#record='+id+'(?:&|$)').test(location.hash))))throw Error('点検する一覧か詳細を一つ選択してください');
  };
  guard();
  const a=await kintone.api('/k/v1/app.json','GET',{id:changes});
  guard();
  const space=String(a.spaceId);
  if(a.name!=='開発・改善管理'||String(a.appId)!==changes||!/^[1-9]\d*$/.test(space)||
    (o.space&&space!==o.space))throw Error('点検する管理先を確認してください');
  const args={domain,actor,changes,space,today};
  if(list)return {op:'pending',...args};
  const {record:r}=await kintone.api('/k/v1/record.json','GET',{app:changes,id});
  guard();
  const key=r?.change_key?.value;
  if(r?.$id?.value!==id||!key?.trim())throw Error('選択中の対応を確認してください');
  return {op:'list',...args,id,key};
}

// A missing source is a gap, not a reason to abandon independent reads.
// Only a unique registry binding can authorize the next lookup. Never follow free text.
export async function inspect(o,change,item,get,check,positive,stamp,readView,readAccess){
  const {domain,actor,space,changes,id,key,revision,row,today,scope={},view,access}=o;
  const data={question:item.confirm_question,previous:item.confirm_result,app:change.app,biz:change.biz};
  const gaps=[],val=(r,k)=>r?.[k]?.value;
  const read=async(name,fn)=>{
    try{return await fn()}catch(e){
      const code=typeof e?.code==='string'&&/^[A-Z0-9_]+$/.test(e.code)?e.code:'取得・照合不能';
      gaps.push(name+'（'+code+'）');return null;
    }
  };
  const one=(a,msg)=>{check(a?.length===1,msg);return a[0]};
  const meta=async(target,where,name)=>{
    const args=target?{ids:[target]}:{name,limit:2};
    const {apps}=await get('apps',{spaceIds:[where],...args});
    const app=one(apps?.filter(x=>(name?x.name===name:target&&x.name?.trim())&&String(x.spaceId)===where),'対象不明');
    check((target||apps.length===1)&&positive(String(app.appId))&&(!target||String(app.appId)===target),'所属不明');
    return String(app.appId);
  };
  const linked=scope.linked===true;
  const needsApp=!!(view||access||scope.target||scope.inventory);
  const refs=linked&&(needsApp||o.rules)?await read('管理先',async()=>{
    const {properties:p}=await get('app/form/fields',{app:changes});
    check(p,'参照元不明');return p;
  }):null;
  const registry=async(role,name,field,k,v,keys)=>{
    check(typeof v==='string'&&v.trim()&&!/[\r\n]/.test(v),'固定ID不明');
    const ref=refs?.[field]?.lookup;
    if(linked)check(refs&&(ref?ref.relatedKeyField===k&&positive(ref.relatedApp?.app):
      refs[field]?.type==='SINGLE_LINE_TEXT'),'参照先不明');
    const app=await meta(linked?ref?.relatedApp?.app:scope[role],space,name);
    // Simplified registries need not define every standard field.
    if(linked&&!ref){
      const form=await get('app/form/fields',{app});
      check(form.properties?.[k],'固定ID欄なし');
      keys=keys.filter(x=>Object.hasOwn(form.properties,x));
    }
    const query=k+' = '+JSON.stringify(v)+' limit 2';
    const r=one((await get('records',{app,query,fields:['$id','$revision',k,...keys]})).records,'一意でない');
    check(val(r,k)===v&&positive(val(r,'$id'))&&positive(val(r,'$revision')),'固定ID・版');
    return {app,id:val(r,'$id'),revision:val(r,'$revision'),...Object.fromEntries(keys.map(x=>[x,val(r,x)]))};
  };
  if(o.rules||scope.business){
    data.business=await read('業務管理',()=>registry('business','業務管理','main_biz','biz_key',change.biz,
      ['biz_state','rule_status','rule_current','rule_exception','rule_pending']));
    if(data.business&&!data.business.rule_current?.trim())gaps.push('運用ルールなし・閲覧不可');
  }
  if(needsApp){
    data.inventory=await read('アプリ管理',()=>registry('inventory','アプリ管理','main_app','app_key',change.app,
      ['app_name','main_biz','kintone_id',...(view&&!access&&!o.rules?[]:['app_state','current_spec','setting_rules'])]));
  }
  if(data.inventory?.setting_rules){
    data.inventory.setting_rules=data.inventory.setting_rules.map(({id,value})=>({id,
      ...Object.fromEntries(['rule_item','rule_level','rule_limit','rule_check'].map(k=>[k,val(value,k)]))}));
  }
  const a=data.inventory,where=scope.targetSpace||space;
  const target=a&&(view||access||scope.target)&&await read('実機の対象',async()=>{
    const t=String(a.kintone_id);
    check(positive(t)&&(a.app_name?.trim()||scope.target===t)&&a.main_biz&&a.main_biz===change.biz&&
      ![changes,a.app,data.business?.app].includes(t)&&(!scope.target||scope.target===t),'対象不明');
    const found=await meta(t,where,a.app_name?.trim());
    if(where!==space){
      const dest=await get('space',{id:where});
      check(String(dest.id)===where&&dest.isGuest===false,'所属不明');
    }
    return found;
  });
  if((view||access)&&!target)gaps.push('対象アプリを特定できず');
  if(view&&target)data.view=await read('一覧設定',()=>readView(target,view,get,one,check,positive));
  if(access&&target)await readAccess(target,where,data,get,read,check,positive,gaps);
  if(data.business&&['rule_exception','rule_pending'].some(k=>!Object.hasOwn(data.business,k)||data.business[k]===undefined))
    gaps.push('例外・未決事項の取得範囲を確認');
  if(data.business&&data.business.rule_status!=='社内確認済み')gaps.push('業務ルール未確定');
  const proof=await stamp([{domain,actor,space,changes,id,key,revision,row,today,scope,view,access,rules:o.rules},item,data,gaps]);
  const v=data.view;
  return {data,gaps,proof,...(v?{screen:{op:'screen',domain,actor,target,view:v.view,version:v.version,columns:v.columns,proof}}:{})};
}

export async function readView(target,view,get,one,check,positive){
  const res=await get('app/views',{app:target});
  const v=one(Object.values(res.views).filter(v=>v.name===view||String(v.id)===view),'一覧不明');
  check(v.type==='LIST'&&positive(String(v.id))&&positive(String(res.revision))&&
    Array.isArray(v.fields)&&v.fields.length&&typeof v.filterCond==='string'&&typeof v.sort==='string','一覧不明');
  return {target,view:String(v.id),name:v.name,version:String(res.revision),columns:v.fields,filter:v.filterCond,sort:v.sort};
}

export async function readAccess(target,where,data,get,read,check,positive,gaps){
  const acl=data.access={};
  acl.space=await read('スペース',async()=>{
    const p=await get('space',{id:where});
    check(String(p.id)===where&&p.isGuest===false&&typeof p.isPrivate==='boolean','所属不明');
    return {id:where,isPrivate:p.isPrivate};
  });
  for(const kind of ['app','record','field']){
    acl[kind]=await read(kind+'/acl',async()=>{
      const p=await get(kind+'/acl',{app:target});
      check(Array.isArray(p.rights)&&(kind!=='app'||p.rights.length)&&positive(String(p.revision)),'権限不明');
      return {version:String(p.revision),rights:p.rights};
    });
  }
  const versions=[data.view,acl.app,acl.record,acl.field].map(x=>x?.version).filter(Boolean);
  if(new Set(versions).size>1)gaps.push('設定版の不一致');
}

// Return only column geometry checks, never cell values or individual records.
export async function screen(o,stamp){
  const {domain,actor,target,view,version,columns,proof}=o;
  const here=()=>location.origin==='https://'+domain&&location.pathname==='/k/'+target+'/'&&
    location.search==='?view='+view&&!location.hash&&globalThis.kintone?.getLoginUser()?.code===actor&&
    String(kintone.app.getId())===target;
  if(!here())throw Error('対象一覧を通常表示で開く');
  const views=await kintone.api('/k/v1/app/views.json','GET',{app:target});
  const v=Object.values(views.views).find(x=>String(x.id)===view);
  if(!here()||String(views.revision)!==version||JSON.stringify(v?.fields)!==JSON.stringify(columns))throw Error('現在の一覧と版を再確認');
  const cells=columns.map(k=>kintone.app.getFieldElements(k));
  const count=cells[0]?.length;
  if(!count||!cells.every(a=>a?.length===count))throw Error('実表示の列を確認できない');
  const rects=cells.map(a=>a[0].getBoundingClientRect());
  if(rects.some((r,i)=>!(r.width>0&&r.height>0)||(i&&!(r.left>rects[i-1].left))))throw Error('実表示の順序を確認できない');
  return {count,screenProof:await stamp([proof,target,view,version,columns,count])};
}
export async function stamp(x){
  const bytes=new TextEncoder().encode(JSON.stringify(x,(_,v)=>
    v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
}

