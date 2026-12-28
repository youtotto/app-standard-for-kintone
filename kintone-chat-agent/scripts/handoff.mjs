// Offline reading views over one set of rows. Never replace saved rows with this output.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {progress,columns} from './confirmations.mjs';
import {readReference} from './settings.mjs';
const pick=(x,keys)=>Object.fromEntries(keys.filter(k=>x?.[k]!=null).map(k=>[k,x[k]]));
// Only copy the ordinary fields. Keep the text, markup, whitespace and line endings as saved.
const scope={
  biz:['biz_key','biz_name','biz_state','rule_status','biz_path','biz_flow','rule_current','rule_exception','rule_pending'],
  app:['app_key','app_name','kintone_id','main_biz','app_state','guide_status','app_guide','current_spec',
    'impact_in','impact_out','app_impact','guide_safe','guide_trial','guide_stop','guide_test','guide_reset','guide_issue'],
  change:['change_key','change_title','main_biz','main_app','parent_key','sharing','change_type','change_state',
    'risk_level','risk_reason','decision_route','verdict','fit_state','readiness','review_state',
    'request_body','change_detail','chosen','reason','excluded','decided_by','decided_on',
    'human_question','launch_by','launch_on','effective_on','launch_note','review_note','verification','next_step']
};
const filled=x=>x!=null&&(typeof x!=='string'||!!x.trim())&&(!Array.isArray(x)||!!x.length);
function compactRow(row){
  const ids=Object.keys(scope).filter(k=>typeof row?.[k+'_key']==='string'&&row[k+'_key'].trim());
  if(ids.length!==1)throw Error('固定ID付きの値を渡す。APIの value は先に展開');
  const kind=ids[0],r=pick(row,['$id','$revision',...scope[kind]]);
  if(kind==='change'&&!filled(r.sharing))r.sharing='未確認';
  function table(name,keys,ref){
    const items=row[name]??[];
    if(!Array.isArray(items)||items.some(v=>!v||typeof v!=='object'||Array.isArray(v)||'value' in v||
      (ref&&(!Object.hasOwn(v,ref)||(!filled(v[ref])&&filled(v.relation_note))))))
      throw Error('テーブルの値と副対象のIDを確認');
    if(items.length)r[name]=items.map(v=>pick(v,keys));
  }
  if(kind==='app'){
    table('also_biz',['also_biz_id','relation_note'],'also_biz_id');
    table('setting_rules',['rule_item','rule_level','rule_limit','rule_check']);
  }
  if(kind==='change')table('also_apps',['also_app_id','relation_note'],'also_app_id');
  if(kind==='change'&&Object.hasOwn(row,'confirmation_items')){
    if(!Array.isArray(row.confirmation_items))throw Error('確認事項の取得範囲を確認');
    table('confirmation_items',['id',...columns]);
    r.confirmation_items=(r.confirmation_items??[]).filter(v=>progress([v]).total);
  }
  return r;
}
export function handoff(mode='compact',input){
  if(mode!=='compact'||!Array.isArray(input?.rows)||!input.rows.length)throw Error('閲覧用の rows を確認');
  const rows=input.rows.map(compactRow);
  const ids=new Set(rows.map(r=>r.biz_key||r.app_key||r.change_key));
  if(ids.size!==rows.length)throw Error('固定IDが重複。対象と最新版を確認');
  const settings=input.settings??[];
  if(!Array.isArray(settings))throw Error('settings に取得した設定版を指定');
  const versions=settings.map(s=>{
    const v=pick(s,['app','revision']);
    const rowsForApp=input.rows.filter(r=>r.app_key&&String(r.kintone_id)===String(v.app));
    const a=rowsForApp.length===1?rowsForApp[0]:null;
    const ref=readReference(a?.settings_baseline,v.app,a?.app_key);
    if(ref.data&&createHash('sha256').update(ref.signed).digest('hex')!==ref.data.checksum){
      v.review=true;return v;
    }
    const recorded=a&&Object.hasOwn(a,'settings_baseline')?ref.data?.revision:s.comparison?.previous??s.recordedRevision;
    if(typeof recorded==='string'&&/^\d+$/.test(recorded))v.recordedRevision=recorded;
    if(ref.data?.format===1||s.review===true||s.comparison?.review===true||ref.state==='invalid'||
      (ref.data&&s.space!=null&&ref.data.space!==String(s.space)))v.review=true;
    return v;
  });
  const changes=new Map(rows.filter(r=>r.change_key).map(r=>[r.change_key,r]));
  for(const r of rows){
    const need=[];
    if(r.change_key){
      if(r.confirmation_items)r.confirmation_progress=progress(r.confirmation_items,input.today);
      if(!filled(r.readiness))need.push('運用判断が不明');
      if(['開始可','開始不可','確認待ち','停止','一部停止'].includes(r.readiness)&&!filled(r.launch_note))need.push('本人の判断原文を確認');
      const stop=['停止','一部停止'].includes(r.readiness);
      const restart=r.change_type==='運用変更'&&r.readiness==='開始可';
      if((stop||restart)&&r.decision_route!=='再判断')need.push('停止・再開は再判断');
      if((stop||restart)&&!filled(r.effective_on))need.push('判断の適用日を確認');
      if((stop||restart)&&(!changes.has(r.parent_key)||r.parent_key===r.change_key))need.push('直前の関連対応を確認');
      if((stop||r.readiness==='開始可')&&(!filled(r.launch_by)||!filled(r.launch_on)))need.push('判断者・判断日を確認');
      if(r.decision_route==='継承'){
        const origin=/^継承｜([^｜]+)｜/.exec(r.human_question)?.[1];
        if(changes.get(origin)?.readiness!=='開始可'||!changes.has(r.parent_key)||r.parent_key===r.change_key||origin===r.change_key)
          need.push('元の判断と直前の継承記録を確認');
        const seen=new Set([r.change_key]);
        let key=r.parent_key;
        while(key&&key!==origin&&!seen.has(key)){
          seen.add(key);
          const prev=changes.get(key);
          if(['停止','一部停止'].includes(prev?.readiness)){
            need.push('継承途中の停止範囲と再開判断を確認');break;
          }
          key=prev?.parent_key;
        }
        if(key!==origin&&!need.length)need.push('継承経路を原本で確認');
      }
    }
    if(r.app_key){
      const current=versions.filter(s=>filled(s.app)&&String(s.app)===String(r.kintone_id));
      if(current.length!==1||!/^\d+$/.test(current[0]?.revision??''))need.push('実機の設定版と差分を確認');
      else {
        const {recordedRevision:before,revision:now,review}=current[0];
        if(!before)need.push('比較基準が未確認。実機と記録を照合');
        else if(before!==String(now))need.push('設定版の差異 '+before+'→'+now+'。継承前に変更内容を確認');
        else if(review)need.push('実機と台帳の差異を確認');
      }
    }
    if(need.length)r.check_original=need;
  }
  const notice='閲覧用。通常欄の原文。本人の判断は launch_note の本人回答、補足は判断外。継承は当時の範囲に限る。未実装の相談・提案だけでは継承を止めず、今の利用に関わる保留・停止・要修正がある範囲だけ止める。settings は入力された設定版。原本と実機で確認。再登録不可。';
  return {notice,settings:versions,rows};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    if(process.argv.length>3)throw Error('引数を確認');
    const input=JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,''));
    console.log(JSON.stringify(handoff(process.argv[2],input)));
  }catch(e){console.error(e instanceof SyntaxError||e instanceof TypeError?'入力の構造を確認':e.message);process.exitCode=2}
}
