// Field labels and local filenames stay in memory unless the inventory permits names.
export async function survey(get,app,revision,hash,guard) {
  const endpoints={
    field:['app/form/fields','項目'],view:['app/views','一覧'],layout:['app/form/layout','配置'],
    action:['app/actions','アクション'],process:['app/status','プロセス'],
    appAcl:['app/acl','アプリ権限'],recordAcl:['record/acl','レコード権限'],fieldAcl:['field/acl','項目権限'],
    general:['app/notifications/general','条件通知'],perRecord:['app/notifications/perRecord','レコード通知'],
    reminder:['app/notifications/reminder','リマインダー'],custom:['app/customize','JS・CSS'],plugin:['app/plugins','プラグイン']
  };
  const kinds={},missing=[],parts={},array=Array.isArray;
  const dict=x=>x&&typeof x==='object'&&!array(x);
  const named=x=>dict(x)&&Object.values(x).every(dict);
  const field=f=>dict(f)&&typeof f.type==='string'&&f.type.length>0;
  const file=f=>dict(f)&&(f.type==='URL'?typeof f.url==='string'&&!!f.url.trim():
    f.type==='FILE'&&typeof f.file?.fileKey==='string'&&!!f.file.fileKey.trim());
  const valid={
    field:r=>named(r.properties)&&Object.keys(r.properties).length>0&&Object.values(r.properties).every(f=>field(f)&&
      (f.type!=='SUBTABLE'||named(f.fields)&&Object.keys(f.fields).length>0&&Object.values(f.fields).every(field))),
    view:r=>named(r.views),layout:r=>array(r.layout)&&r.layout.every(dict),action:r=>named(r.actions),
    process:r=>typeof r.enable==='boolean'&&(
      (!r.enable&&r.states===null&&r.actions===null)||
      (named(r.states)&&array(r.actions)&&(!r.enable||Object.keys(r.states).length>0)&&
        r.actions.every(a=>a&&typeof a.name==='string'&&Object.hasOwn(r.states,a.from)&&Object.hasOwn(r.states,a.to)))),
    custom:r=>['NONE','ADMIN','ALL'].includes(r.scope)&&[r.desktop,r.mobile].every(d=>d&&
      [d.js,d.css].every(xs=>array(xs)&&xs.every(file))),
    plugin:r=>array(r.plugins)&&r.plugins.every(p=>p&&typeof p.id==='string'&&typeof p.enabled==='boolean')
  };
  for(const [kind,[path,label]] of Object.entries(endpoints)){
    kinds[kind]=label;
    let r;
    try{r=await get(path,{app})}
    catch(e){
      if(!String(e.message).startsWith('GET '))throw e;
      missing.push(label+'（取得不可）');continue;
    }
    if(r?.revision==null){missing.push(label+'（版不明）');continue;}
    if(revision==null)revision=String(r.revision);
    guard(/^\d+$/.test(revision)&&String(r.revision)===revision,'照合中に設定変更。再取得');
    const collection=kind.endsWith('Acl')?r.rights:r.notifications;
    const ok=valid[kind]?valid[kind](r):array(collection)&&collection.every(dict);
    if(!ok){missing.push(label+'（取得内容不足）');continue;}
    const {revision:ignored,...data}=r;
    parts[kind]=data;
  }

  const entries=[],names=new Map(),links=[],definitions=new Map();
  const label=s=>typeof s==='string'&&s.trim()&&s.length<=255&&
    !/[\u0000-\u001f\u007f<>]|:\/\/|[?&][^ ]+=|@/.test(s)?s:null;
  const put=async(kind,name,value,shape)=>{
    const id=await hash([kind,name]);
    names.set(id,name);
    entries.push([kind,id,await hash(value),shape]);
  };
  const fields=parts.field?.properties??{},codes=Object.keys(fields).sort();
  const index=code=>codes.indexOf(code);
  const flags=f=>[f.required===true,f.unique===true,typeof f.enabled==='boolean'?f.enabled:null];
  for(const code of codes){
    const f=fields[code];
    const children=[];
    if(f.type==='SUBTABLE'&&named(f.fields)){
      for(const [key,child] of Object.entries(f.fields).sort(([a],[b])=>a<b?-1:a>b?1:0)){
        const id=await hash(['column',code,key]);
        names.set(id,key);definitions.set(id,child);
        children.push([id,await hash(child),label(child.label),child.required===true]);
      }
    }
    const shape=[/^[A-Z0-9_]+$/.test(f.type)?f.type:'?',...flags(f),Object.keys(f.options??{}).length,label(f.label)];
    if(children.length)shape.push(children);
    await put('field',code,f,shape);
    definitions.set(entries.at(-1)[1],f);
  }
  const views=parts.view?.views??{};
  for(const name of Object.keys(views).sort()){
    const v=views[name];
    await put('view',name,v,[Number(v.index??-1),Boolean(v.filterCond),(array(v.fields)?v.fields:[]).map(index)]);
  }
  if(parts.layout){
    const positions=[];
    function walk(nodes,path){
      nodes.forEach((n,i)=>{
        const at=[...path,i+1];
        if(n.code&&index(n.code)>=0)positions.push([index(n.code),at]);
        if(array(n.fields))walk(n.fields,at);
        if(array(n.layout))walk(n.layout,at);
      });
    }
    walk(parts.layout.layout,[]);
    await put('layout','layout',parts.layout.layout,[parts.layout.layout.length,positions]);
  }
  const actions=parts.action?.actions??{};
  for(const name of Object.keys(actions).sort()){
    const v=actions[name];
    await put('action',name,v,[v.mappings?.length??0,Boolean(v.filterCond)]);
  }
  for(const [kind,v] of Object.entries(parts)){
    if(['field','view','layout','action'].includes(kind))continue;
    let shape;
    if(kind==='process'){
      const states=Object.keys(v.states??{}).sort((a,b)=>Number(v.states[a].index??0)-Number(v.states[b].index??0)||(a<b?-1:a>b?1:0)),steps=[],routes=[];
      for(const name of states){
        const who=v.states[name].assignee;
        const id=await hash(['status',name]);names.set(id,name);
        steps.push([id,['ALL','ANY','ONE'].includes(who?.type)?who.type:'-',who?.entities?.length??0,await hash(who??null)]);
        for(const x of who?.entities??[])if(x.entity?.type==='FIELD_ENTITY')
          links.push(name+' の作業者欄 '+x.entity.code);
      }
      for(const a of v.actions??[]){
        const id=await hash(['transition',a.from,a.name]);names.set(id,a.name);
        for(const x of a.executableUser?.entities??[])if(x.entity?.type==='FIELD_ENTITY')
          links.push(a.name+' の実行者欄 '+x.entity.code);
        routes.push([id,states.indexOf(a.from),states.indexOf(a.to),Boolean(a.filterCond),a.type==='SECONDARY',await hash(a)]);
      }
      shape=[v.enable,steps,routes];
    }else if(kind.endsWith('Acl')){
      shape=[v.rights.length,v.rights.reduce((n,x)=>n+(x.entities?.length??1),0)];
    }else if(kind==='custom'){
      shape=[v.scope,v.desktop.js.length,v.desktop.css.length,v.mobile.js.length,v.mobile.css.length];
      const groups=[];
      for(const group of [v.desktop.js,v.desktop.css,v.mobile.js,v.mobile.css]){
        const files=[];
        for(const file of group){
          const remote=file?.type==='URL',name=label(file?.file?.name);
          // Fingerprint the registration only. Never download code or retain a URL or file key.
          files.push([await hash(file),!remote&&name&&!/[\\/?#]/.test(name)&&/\.(js|css)$/i.test(name)?name:null,remote]);
        }
        groups.push(files);
      }
      shape.push(groups);
    }else if(kind==='plugin'){
      shape=[v.plugins.length,v.plugins.filter(x=>x.enabled).length];
    }else{
      shape=[v.notifications.length,v.notifications.reduce((n,x)=>n+(x.targets?.length??1),0)];
    }
    const value=kind==='plugin'?v.plugins.map(p=>[p.id,p.enabled]).sort((a,b)=>a[0].localeCompare(b[0])):v;
    await put(kind,kind,value,shape);
  }
  return {entries,names,kinds,missing,revision,links,definitions};
}

// Resolve identifiers from the current application.
export function describe(kind,shape,items,names) {
  if(!shape)return '旧基準に内訳なし';
  const [a,b,c,d,e]=shape;
  const field=i=>names.get(items[i]?.[1])??'旧項目';
  if(kind==='field')return [({DATE:'日付',NUMBER:'数値',USER_SELECT:'ユーザー選択',SINGLE_LINE_TEXT:'文字列1行',MULTI_LINE_TEXT:'文字列複数行',DROP_DOWN:'ドロップダウン'})[a]??a,b?'必須':'任意',c?'重複禁止':'',d==null?'':d?'有効':'無効',e?'選択肢'+e:''].filter(Boolean).join(' ');
  if(kind==='view')return (a>=0?'順'+(a+1)+' ':'')+(b?'絞込あり':'絞込なし')+' 列 '+c.map(field).join('・');
  if(kind==='layout')return '最上位'+a+'行、配置'+b.length+'項目';
  if(kind==='action')return 'コピー'+a+'件 '+(b?'条件あり':'条件なし');
  if(kind==='process'){
    const status=i=>names.get(b[i]?.[0])??'旧ステータス';
    const role={ONE:'選択',ALL:'全員',ANY:'いずれか1人'};
    const steps=b.map(([,type,n],i)=>status(i)+(n?'（作業者 '+role[type]+'・指定'+n+'件）':''));
    const routes=c.map(([id,from,to,filter,other])=>status(from)+'→'+status(to)+' '+(names.get(id)??'旧操作')+(filter?' 条件あり':'')+(other?' 作業者外可':''));
    return [a?'有効':'無効',...steps,...routes].join(' / ');
  }
  if(kind==='custom')return a+' PC(JS '+b+' CSS '+c+') モバイル(JS '+d+' CSS '+e+')';
  if(kind==='plugin')return a+'件 有効'+b+'件';
  return '設定'+a+'件'+(kind==='general'?'':' 対象指定'+b+'件');
}

