import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export const columns=['confirm_question','confirm_to','confirm_due','confirm_state','confirm_result','desk_ref'];
// No derived fields are stored. Without a local calendar date do not guess overdue.
export function progress(rows,today){
  const date=d=>typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
  if(!Array.isArray(rows)||today!==undefined&&!date(today))throw Error('確認事項と基準日を確認');
  const result={total:0,done:0,open:0,invalid:0,overdue:today?0:null};
  for(const r of rows){
    const q=r.confirm_question?.trim(),s=r.confirm_state||'未着手',d=r.confirm_due;
    if(!q&&!r.confirm_to&&!d&&!r.confirm_result&&!r.desk_ref&&s==='未着手')continue;
    result.total++;
    const bad=!q||!['未着手','確認中','確認済'].includes(s)||(d&&!date(d))||
      (r.desk_ref&&!/^[1-9]\d*-[1-9]\d*$/.test(r.desk_ref))||(s==='確認済'&&!r.confirm_result?.trim());
    if(bad)result.invalid++;
    if(!bad&&s==='確認済')result.done++;
    else {result.open++;if(today&&date(d)&&d<today)result.overdue++}
  }
  return result;
}

// Only the currently displayed page. Don't retrieve Desk tickets or return completed answers.
async function run(o,keys,progress){
  const {domain,space,changes,id,key,revision,row,op,today,actor}=o;
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const positive=x=>typeof x==='string'&&/^[1-9]\d*$/.test(x)&&Number.isSafeInteger(+x);
  const page=op==='pending';
  const here=()=>check(location.origin==='https://'+domain&&globalThis.kintone?.getLoginUser()?.code===actor&&
    String(kintone.app.getId())===changes&&(page?location.pathname==='/k/'+changes+'/':
      location.pathname==='/k/'+changes+'/show'&&new RegExp('^#record='+id+'(?:&|$)').test(location.hash)&&
      String(kintone.app.record.getId())===id),'開発・改善管理の表示と本人を確認');
  const get=async(path,args)=>{
    here();const result=await kintone.api('/k/v1/'+path+'.json','GET',args);here();return result;
  };
  here();
  const query=page?kintone.app.getQuery():null;
  const a=await get('app',{id:changes});
  check(String(a.appId)===changes&&a.name==='開発・改善管理'&&String(a.spaceId)===space,'管理アプリの対象を確認');
  const unpack=r=>{
    check(positive(r.$id?.value)&&r.change_key?.value?.trim()&&positive(r.$revision?.value),'対応の固定IDを確認');
    const t=r.confirmation_items;
    check(t?.type==='SUBTABLE'&&Array.isArray(t.value),'確認事項を取得できません。設置と権限を確認');
    const seen=new Set();
    const items=t.value.map(v=>{
      check(positive(v.id)&&!seen.has(v.id)&&keys.every(k=>Object.hasOwn(v.value[k]??{},'value')),'行ID・項目・閲覧範囲を確認');
      seen.add(v.id);
      return {id:v.id,...Object.fromEntries(keys.map(k=>[k,v.value[k].value]))};
    });
    const empty=items.length===1&&Object.keys(t.value[0].value).length===keys.length&&keys.every(k=>!items[0][k])?items[0].id:null;
    return {items,empty,revision:r.$revision.value,app:r.main_app?.value,sharing:r.sharing?.value};
  };
  if(page){
    const bounds=typeof query==='string'&&query.match(/\blimit\s+(\d+)\s+offset\s+(\d+)\s*$/i);
    check(bounds&&+bounds[1]>0&&+bounds[1]<=500&&query===kintone.app.getQuery(),'一覧の表示範囲を確認');
    const fields=['$id','$revision','change_key','change_title','confirmation_items'];
    const {records,totalCount}=await get('records',{app:changes,fields,query,totalCount:true});
    const offset=+bounds[2],limit=+bounds[1];
    check(kintone.app.getQuery()===query&&Array.isArray(records)&&/^\d+$/.test(String(totalCount))&&
      records.length===Math.min(limit,Math.max(0,+totalCount-offset))&&offset<=+totalCount,'一覧が変わりました。再読してください');
    const pending=[],unavailable=[],all=[],seen=new Set();
    for(const r of records){
      const id=r.$id?.value;
      check(positive(id)&&!seen.has(id),'対応番号または重複を確認');
      seen.add(id);
      let data;
      try{data=unpack(r)}catch{unavailable.push(id);continue}
      for(const item of data.items){
        all.push(item);
        const state=progress([item],today);
        if(!state.open)continue;
        const {confirm_result,...values}=item;
        pending.push({record:id,key:r.change_key.value,title:r.change_title?.value,revision:data.revision,
          row:values,invalid:!!state.invalid,overdue:!!state.overdue});
      }
    }
    const due=x=>x.row.confirm_due||'9999-12-31';
    pending.sort((a,b)=>due(a).localeCompare(due(b))||Number(a.record)-Number(b.record));
    return {scope:'表示中の一覧ページの読取可能分',offset,records:records.length,totalRecords:+totalCount,
      partial:!!unavailable.length||+totalCount!==records.length,unavailable,
      summary:records.length&&unavailable.length===records.length?null:progress(all,today),pending};
  }
  const read=async()=>{
    const {record:r}=await get('record',{app:changes,id});
    check(r.$id?.value===id&&r.change_key?.value===key,'対応の固定IDを確認');
    return unpack(r);
  };
  const before=await read(),items=before.items,summary=progress(items,today);
  if(op==='list')return {id,key,revision:before.revision,summary,items:items.filter(r=>progress([r]).total)};
  check(revision===before.revision,'版が変わりました。再読して重複を確認');
  const item=items.find(v=>v.id===row);
  check(op==='add'?!row:!!item,'確認事項の行IDを確認');
  const clean=v=>typeof v==='string'&&!!v.trim()&&!/[\r\n]/.test(v);
  check(o.approved===true,'記録の許可を確認');
  const patch={};
  if(Object.hasOwn(o,'due'))check(typeof o.due==='string'&&!!o.due,'期限を確認');
  if(op==='add'){
    check(clean(o.question)&&(!o.to||clean(o.to)),'質問と確認先を確認');
    check(!items.some(r=>r.confirm_question?.trim()===o.question.trim()),'同じ確認事項があります');
    Object.assign(patch,{confirm_question:o.question,confirm_state:'未着手'});
  }else{
    check(item.confirm_question?.trim()&&['','未着手','確認中'].includes(item.confirm_state??''),'確認済み・空行は上書きしません');
    check(!progress([item],today).invalid,'受付番号または行の入力を確認');
    if(op==='start')patch.confirm_state='確認中';
    if(op==='answer'){
      check(clean(o.by)&&today&&typeof o.answer==='string'&&o.answer.trim(),'確認日・回答者・回答原文を確認');
      patch.confirm_state='確認済';
      patch.confirm_result=(item.confirm_result?item.confirm_result+'\n':'')+today+' '+o.by+'\n'+o.answer;
    }
  }
  if(op!=='answer'){
    if(o.to!==undefined){check(clean(o.to),'確認先を確認');patch.confirm_to=o.to}
    if(o.due!==undefined){progress([],o.due);patch.confirm_due=o.due}
    if(op==='start')check(Object.entries(patch).some(([k,v])=>item[k]!==v),'変更はありません');
  }
  const value=Object.fromEntries(Object.entries(patch).map(([k,v])=>[k,{value:v}]));
  const selected=op==='add'?before.empty:row;
  const rows=items.map(r=>({id:r.id,value:r.id===selected?value:{}}));
  if(!selected)rows.push({value});
  here();
  const saved=await kintone.api('/k/v1/record.json','PUT',{app:changes,id,revision,record:{confirmation_items:{value:rows}}});
  const after=await read();
  const changed=op==='add'?after.items.at(-1):after.items.find(r=>r.id===row);
  check(positive(saved?.revision)&&+saved.revision>+revision&&saved.revision===after.revision&&
    after.items.length===rows.length&&after.app===before.app&&after.sharing===before.sharing&&
    items.every((r,i)=>after.items[i]?.id===r.id&&keys.every(k=>r.id===selected&&Object.hasOwn(patch,k)||r[k]===after.items[i][k]))&&
    Object.entries(patch).every(([k,v])=>changed?.[k]===v),'保存結果を照合できません。再送せず実物を確認');
  return {id,key,revision:after.revision,row:changed.id,summary:progress(after.items,today),...(changed.desk_ref?{ref:changed.desk_ref}:{})};
}

export function expression(o){
  const allowed={list:'id key',pending:'',add:'id key revision approved question to due',
    start:'id key revision approved row to due',answer:'id key revision approved row by answer'};
  const valid=v=>typeof v==='string'&&/^[1-9]\d*$/.test(v)&&Number.isSafeInteger(+v);
  if(!o||typeof o.op!=='string'||!Object.hasOwn(allowed,o.op)||
    typeof o.domain!=='string'||!/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.cybozu\.com$/.test(o.domain)||
    !valid(o.changes)||!valid(o.space)||typeof o.actor!=='string'||!o.actor.trim()||
    (o.op==='pending'?!o.today:!valid(o.id)||typeof o.key!=='string'||!o.key.trim())||
    !Object.keys(o).every(k=>('op domain space changes actor today '+allowed[o.op]).trim().split(' ').includes(k)))
    throw Error('対象と操作を確認');
  progress([],o.today);
  return '('+run+')('+[JSON.stringify(o),JSON.stringify(columns),progress].join(',')+')';
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{process.stdout.write(expression(JSON.parse(readFileSync(0,'utf8'))))}
  catch{console.error('確認事項の入力と対象を確認');process.exitCode=2}
}
