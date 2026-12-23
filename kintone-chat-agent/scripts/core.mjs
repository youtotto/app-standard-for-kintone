// Shared installer. Keep all dependencies explicit for browser execution.
export function spaceCatalog(plan) {
  const names=plan.map(p=>p.name);
  function check(ok,message){if(!ok)throw new Error(message)}
  function id(x){
    check(/^[1-9]\d*$/.test(String(x))&&Number.isSafeInteger(Number(x)),'IDが不正です');
    return String(x);
  }
  async function inspect(api,space){
    const s=await api('space','GET',{id:id(space)});
    check(id(s.id)===id(space)&&s.isGuest===false&&typeof s.isPrivate==='boolean','通常スペースを確認できません');
    const apps=[];
    for(let offset=0;;offset+=100){
      check(offset<=10000,'一覧取得上限。作成を停止');
      const batch=(await api('apps','GET',{spaceIds:[id(space)],limit:100,offset})).apps;
      for(const a of batch){
        check(id(a.spaceId)===id(space),'別スペースの結果です');
        apps.push({name:a.name,app:id(a.appId)});
      }
      if(batch.length<100)break;
    }
    return {space:id(space),thread:id(s.defaultThread),name:s.name,private:s.isPrivate,visibleApps:apps,
      candidates:apps.filter(a=>names.some(n=>a.name.includes(n)))};
  }
  return {id,check,inspect};
}

export function createManager(plan, wait, catalog=spaceCatalog) {
  const source=JSON.stringify(plan);
  const names=plan.map(p=>p.name);
  const keys=['biz_key','app_key','change_key'];
  const {id,check,inspect}=catalog(plan);
  function bind(ids){
    return JSON.parse(plan.reduce((s,p,i)=>s.replaceAll(p.token,id(ids[i])),source));
  }
  function sys(fields,type){
    const f=Object.values(fields).find(f=>f.type===type);
    check(f?.code,type+' 不明');return f.code;
  }
  function revision(r){
    check(/^\d+$/.test(String(r?.revision)),'リビジョン不明');return String(r.revision);
  }
  function same(a,b){check(String(a)===String(b),'設定の競合。再取得してください')}
  // Ignore formatting around operators while preserving spaces inside quoted values.
  const condition=s=>String(s??'').match(/"(?:\\.|[^"\\])*"|[^\s"(),]+|[(),]|"/g)?.join('\n')??'';
  function adjust(p,f){
    const updated=sys(f,'UPDATED_TIME');
    for(const v of Object.values(p.views))v.sort=v.sort.replace('更新日時',updated);
  }
  function verifyFields(expected,actual){
    for(const [code,f] of Object.entries(expected)){
      const a=actual[code];
      check(a?.type===f.type&&(!f.unique||a.unique)&&(!f.required||a.required),'項目の差異 '+code);
      if(f.type==='GROUP')check(a.openGroup===f.openGroup,'開閉設定の差異 '+code);
      if(['fit_state','review_state','readiness','biz_state','app_state','docs_state','sharing','decision_route','risk_level'].includes(code))check((a.defaultValue??'')===(f.defaultValue??'')&&
        JSON.stringify(Object.keys(a.options||{}).sort())===JSON.stringify(Object.keys(f.options).sort()),'判定欄の差異 '+code);
      if(f.fields)verifyFields(f.fields,a.fields);
      if(f.lookup)check(a.lookup?.relatedApp?.app===f.lookup.relatedApp.app&&a.lookup.relatedKeyField===f.lookup.relatedKeyField,'参照先の差異 '+code);
      if(f.lookup)for(const m of f.lookup.fieldMappings||[]){
        check(a.lookup.fieldMappings?.some(t=>t.field===m.field&&t.relatedField===m.relatedField),'コピー項目の差異 '+code);
      }
      if(f.referenceTable){
        const e=f.referenceTable,t=a.referenceTable;
        check(t?.relatedApp?.app===e.relatedApp.app&&t.condition.field===e.condition.field&&t.condition.relatedField===e.condition.relatedField,'関連条件の差異 '+code);
        check(condition(t.filterCond)===condition(e.filterCond),'関連レコードの絞り込み差異 '+code);
        check(JSON.stringify(t.displayFields)===JSON.stringify(e.displayFields),'関連レコードの表示項目を再確認 '+code);
      }
    }
  }
  function verifyActions(p,actions,app){
    const mappings=a=>(a.mappings||[]).map(x=>JSON.stringify([x.srcType,x.srcField,x.destField])).sort();
    for(const [k,v] of Object.entries(p.actions)){
      const a=actions[k];
      check(a?.destApp?.app===v.destApp.app&&condition(a.filterCond)===condition(v.filterCond),'アクションの対象・条件の差異 '+k);
      check(JSON.stringify(mappings(a))===JSON.stringify(mappings(v)),'アクションの転記項目の差異 '+k);
    }
    if(p.properties.change_key)for(const [k,v] of Object.entries(actions)){
      check(v.destApp?.app!==app||Object.hasOwn(p.actions,k),'標準外の追加対応アクションを確認 '+k);
    }
  }
  const shape=rows=>rows.map(r=>[r.type,r.code||r.elementId||'',shape(r.layout||r.fields||[])]);
  async function audit(api,ids,files){
    const result=[];
    for(const [i,p] of bind(ids).entries()){
      const app=ids[i],read=path=>api('app/'+path,'GET',{app});
      const fields=await read('form/fields'),f=fields.properties;
      same(revision(fields),revision(await api('preview/app/form/fields','GET',{app})));
      verifyFields({...p.properties,...p.refs},f);
      check(f[keys[i]].unique&&sys(f,'RECORD_NUMBER')===p.number,'固定IDまたは番号の差異 '+app);
      adjust(p,f);
      const settings=await read('settings');
      check(settings.titleField?.code===p.title,'タイトルの差異 '+app);
      check(settings.enableDuplicateRecord===false,'管理記録の再利用設定を確認 '+app);
      check(JSON.stringify(shape((await read('form/layout')).layout))===JSON.stringify(shape(p.layout)),'配置順の差異 '+app);
      const {views}=await read('views'),{actions}=await read('actions');
      for(const [k,v] of Object.entries(p.views)){
        check(views[k]?.type===v.type&&JSON.stringify(views[k].fields)===JSON.stringify(v.fields),'一覧の差異 '+k);
        check(condition(views[k].filterCond)===condition(v.filterCond),'一覧の絞り込み差異 '+k);
        if(v.fields?.includes('readiness')||v.fields?.includes('review_state'))check(String(views[k].index)===String(v.index),'運用準備一覧の順序を再確認');
      }
      verifyActions(p,actions,app);
      if(p.report)check((await read('reports')).reports[p.report.name]?.chartType===p.report.chartType,'グラフの差異');
      if(files){
        const file=settings.icon?.file;
        check(settings.icon?.type==='FILE'&&file?.name===files[i].name&&
          Number(file.size)===files[i].blob.size,'反映後のアイコンを確認 '+p.name);
        await empty(api,app);
      }
      result.push({app,name:p.name,revision:fields.revision});
    }
    return result;
  }
  async function empty(api,app){
    const r=await api('records','GET',{app,fields:['$id'],query:'limit 1'});
    check(r.records.length===0,'レコードあり '+app);
  }
  async function deploy(api,app,rev){
    await api('preview/app/deploy','POST',{apps:[{app,revision:rev}]});
    for(let i=0;i<90;i++){
      const status=(await api('preview/app/deploy','GET',{apps:[app]})).apps.find(x=>String(x.app)===app)?.status;
      if(status==='SUCCESS')return;
      check(status==='PROCESSING','反映失敗または結果不明 '+app);
      await wait(1000);
    }
    throw Error('反映待ち。再送せず状態を確認 '+app);
  }
  async function run({api,install,domain,space,command,mode='standard',approval,openLog}){
    check(mode==='standard','標準版のみ対応');
    check(['create','verify'].includes(command),'操作不明');
    const info=await inspect(api,space);
    const matches=names.map(n=>info.candidates.filter(c=>c.name===n));
    if(command==='verify'){
      check(matches.every(m=>m.length===1),'同名の3アプリを一意に特定できません');
      return audit(api,matches.map(m=>m[0].app),false);
    }
    check(!info.candidates.length,'類似名の既存アプリがあります。新設を中止');
    check(approval===[domain,info.space,info.thread,info.private?'private':'public',mode].join('/'),'作成先・公開区分・モードを再確認');
    check(install?.files?.length===plan.length&&typeof install.upload==='function','同梱アイコンを確認');
    const log=openLog(),ids=[],revs=[];
    const write=async (path,method,data)=>{
      log({stage:'before',path,app:data?.app||data?.apps?.[0]?.app,name:data?.name,method});
      const result=await api(path,method,data);
      log({stage:'after',path,app:result.app,revision:result.revision});
      return result;
    };
    const tracked=(path,m,d)=>m==='GET'?api(path,m,d):write(path,m,d);
    function unchanged(latest){
      check(latest.private===info.private&&latest.thread===info.thread&&latest.name===info.name&&
        latest.candidates.length===ids.length&&ids.every((a,j)=>latest.candidates.some(c=>c.app===a&&c.name===names[j])),
        '対象スペースまたはアプリが変わりました');
    }
    for(const [i,item] of plan.entries()){
      const latest=await inspect(api,space);
      unchanged(latest);
      log({stage:'before',path:'file',method:'POST'});
      const icon=await install.upload(i);
      log({stage:'after',path:'file',method:'POST'});
      unchanged(await inspect(api,space));
      const r=await write('preview/app','POST',{name:item.name,space:info.space,thread:info.thread});
      const app=id(r.app);
      check(!ids.includes(app),'ID重複');ids.push(app);
      const draft=await api('preview/app/form/fields','GET',{app});
      same(revision(draft),revision(r));
      const p={...item,properties:JSON.parse(JSON.stringify(item.properties).replace(/@(business|application|change)\b/g,t=>id(ids[plan.findIndex(x=>x.token===t)])))};
      let rev=revision(r);
      const rn=sys(draft.properties,'RECORD_NUMBER');
      if(rn!==p.number)rev=revision(await write('preview/app/form/fields','PUT',{app,revision:rev,properties:{[rn]:{type:'RECORD_NUMBER',code:p.number,label:p.numberLabel}}}));
      rev=revision(await write('preview/app/form/fields','POST',{app,revision:rev,properties:p.properties}));
      rev=revision(await write('preview/app/settings','PUT',{app,revision:rev,titleField:{selectionMode:'MANUAL',code:p.title},enableDuplicateRecord:p.enableDuplicateRecord,description:p.description,icon,theme:['GREEN','BLUE','WHITE'][i]}));
      await deploy(tracked,app,rev);
      const live=await api('app/form/fields','GET',{app});
      verifyFields(p.properties,live.properties);
      same(revision(live),revision(await api('preview/app/form/fields','GET',{app})));
      revs.push(revision(live));log({stage:'base',app,revision:revs[i]});
    }
    for(const [i,p] of bind(ids).entries()){
      const app=ids[i],a=await api('app','GET',{id:app});
      check(String(a.appId)===app&&a.name===p.name&&String(a.spaceId)===info.space,'対象の差異 '+app);
      const latest=await inspect(api,space);
      unchanged(latest);
      await empty(api,app);
      const draft=await api('preview/app/form/fields','GET',{app});
      let rev=revision(draft);same(rev,revs[i]);
      adjust(p,draft.properties);
      async function put(path,data,method='PUT'){
        rev=revision(await write('preview/app/'+path,method,{app,revision:rev,...data}));
      }
      await put('form/fields',{properties:p.refs},'POST');
      await put('form/layout',{layout:p.layout});
      await put('views',{views:p.views});
      await put('actions',{actions:p.actions});
      if(p.properties.change_key){
        const preview=await api('preview/app/actions','GET',{app});
        same(revision(preview),rev);
        verifyActions(p,preview.actions,app);
      }
      if(p.report)await put('reports',{reports:{[p.report.name]:p.report}});
      await deploy(tracked,app,rev);
      log({stage:'configured',app});
    }
    unchanged(await inspect(api,space));
    const result=await audit(api,ids,install.files);
    log({stage:'checked',ids});return result;
  }
  return {run};
}
