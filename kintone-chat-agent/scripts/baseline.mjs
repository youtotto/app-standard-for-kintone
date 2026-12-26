// The only mutation is an optimistic, single-field update of the inventory record.
import {pathToFileURL} from 'node:url';
import {readTargets,cycleExpression} from './cycle.mjs';
import {survey,describe} from './survey.mjs';
import {inspectApp,readReference,compareVersion,hashSettings} from './settings.mjs';

async function save({opt,s,a,snapshot,get,tab,guard,rev,hash,verify,consume}){
  const {changes,change,changeRev}=opt;
  const fields=['$id','$revision','main_app','also_apps','change_type','change_state','change_detail','verification',
    'reason','fit_state','docs_state','follow_state','review_state','review_note','risk_level','decision_route'];
  const query='$id = '+change+' limit 2';
  const {records}=await get('records',{app:changes,query,fields});
  const row=records?.[0],value=k=>row?.[k]?.value;
  guard(records?.length===1&&String(value('$id'))===change&&rev(value('$revision'))===changeRev,
    '対応番号・版を再確認');
  guard(value('main_app')===s.key||value('also_apps')?.some(t=>t.value?.also_app_id?.value===s.key),
    '対応の対象アプリが不一致');
  const filled=k=>typeof value(k)==='string'&&!!value(k).replace(/<[^>]+>|&nbsp;|\s/g,'');
  guard(value('change_state')==='完了'&&['新規構築','改修','不具合','調査','検証','運用変更'].includes(value('change_type'))&&
    filled('change_detail')&&filled('verification')&&(!s.comparison.change||Number(change)>Number(s.comparison.change)),
    '今回の完了した対応と変更内容・検証結果を確認。前の対応の使い回し不可');
  const observed=value('verification').replace(/<[^>]+>/g,'').replace(/&nbsp;/g,' ').trim();
  guard(observed.split(s.comparison.evidence).length===2&&observed.replace(s.comparison.evidence,'').trim(),
    '今回のApp ID・設定版・差分と検証結果が一致するか確認。未保存');
  const c=s.comparison,diff=c.diff??[];
  const measured=observed.replace(c.evidence,'').trim();
  const plain=x=>x.replace(/<[^>]*>/g,' ').replace(/&nbsp;/g,' ').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
  if(c.reviewAreas.length){
    const notes=plain(value('change_detail').replaceAll(c.evidence,''))+'\n'+plain(measured);
    guard(c.reviewAreas.every(label=>notes.includes(label)),'変更内容・実測に未記載の対象あり。reviewAreas を確認。未保存');
    guard(['充足','対象外'].includes(value('fit_state'))&&
      ['更新済み','台帳のみ更新','業務のみ更新','対象外'].includes(value('docs_state'))&&
      ['確認済み','対象外'].includes(value('follow_state'))&&
      ['未確認','確認済み'].includes(value('review_state')),'検証・文書更新・再確認・レビューに未解決の項目あり。未保存');
    const permission=diff.some(d=>d.kind.endsWith('Acl'));
    const workflow=diff.some(d=>d.kind==='process');
    const high=permission||workflow||['★4','★5'].includes(value('risk_level'));
    guard(['★2','★3','★4','★5'].includes(value('risk_level'))&&
      (!permission||value('risk_level')==='★5')&&(!workflow||['★4','★5'].includes(value('risk_level'))),
      '承認は★4以上、権限は★5。影響を確認。未保存');
    if(high||value('decision_route')==='再判断'){
      guard(value('decision_route')==='再判断'&&value('review_state')==='確認済み'&&filled('review_note')&&
        filled('reason')&&value('fit_state')==='充足','理由・検証・独立レビューと再判断の区分を確認。未保存');
    }
    if(c.reviewAreas.includes('版変更理由')){
      // Ignore only complete statements of no outstanding items. They cannot supply the reason itself.
      const noIssues=/^(?:未確認|未解決|不明)の?(?:事項|項目|点)(?:は|[：:])?(?:なし|ない|ありません)$/;
      // Keep negations attached across commas and soft line breaks.
      const statements=x=>x.replace(/[^\S\n]/g,'').replace(/\n+(?=と|で[はも]|[、，,])/g,'')
        .split(/[。\n]/).filter(s=>s&&!noIssues.test(s));
      const pending=/不明|未特定|未確認|調査中|未解決|未確定|(?:確認|回答)待ち|(?:確認|問合せ|問い合わせ)中/;
      const negative=/(?:分|わ)か(?:らない|りません)|確認[がはを]?(?:し|でき|取れ)(?:て)?(?:いない|いません|ない|ません)/;
      const reasons=filled('reason')?statements(plain(value('reason'))):[];
      guard(reasons.length>0&&value('fit_state')==='充足'&&
        ![...reasons,...statements(notes)].some(s=>pending.test(s)||negative.test(s)),'版変更理由が未解決。未保存');
    }
  }
  const body={...snapshot,change};
  const raw=JSON.stringify({...body,checksum:await hash(body)});
  guard(raw.length<=60000,'比較用データの上限超過。未保存');
  await verify();
  tab();
  consume();
  try{
    const result=await globalThis.kintone.api('/k/v1/record.json','PUT',
      {app:a.app,id:a.id,revision:a.revision,record:{settings_baseline:{value:raw}}});
    const r=await get('records',{app:a.app,query:'$id = '+a.id+' limit 2',fields:['$id','$revision','settings_baseline']});
    const saved=r.records?.[0];
    guard(r.records?.length===1&&String(saved.$id?.value)===a.id&&saved.settings_baseline?.value===raw&&
      rev(saved.$revision?.value)===rev(result.revision),'保存値不一致');
    const live=await get('app/form/fields',{app:s.app});
    guard(rev(live.revision)===snapshot.revision,'保存中に設定変更');
    return {saved:true,app:s.app,revision:snapshot.revision,change,inventoryRevision:result.revision};
  }catch{
    throw Error('基準の保存または照合が未確認。再送せず実物・対応・台帳を再確認');
  }
}

export function baselineExpression(domain,space,biz,apps,changes,id,checkId,change,changeRev,...extra){
  if([space,biz,apps,changes,id,change,changeRev].some(x=>typeof x!=='string'))throw Error('IDと版は文字列');
  cycleExpression('app',domain,space,biz,apps,changes,id);
  if(extra.length||typeof checkId!=='string'||!/^check-[a-f0-9]{8}$/.test(checkId??'')||
    ![change,changeRev].every(x=>/^[1-9]\d*$/.test(x)&&Number.isSafeInteger(+x)))
    throw Error('HOST 管理SPACE 業務管理ID アプリ管理ID 開発改善管理ID 台帳番号 checkId 対応番号 対応レコード版');
  const opt={mode:'app',domain,space,biz,apps,changes,id,checkId,change,changeRev};
  return '('+inspectApp+')('+[JSON.stringify(opt),readTargets,readReference,compareVersion,hashSettings,survey,describe,save].join(',')+')';
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(baselineExpression(...process.argv.slice(2)))}catch(e){console.error(e.message);process.exitCode=2}
}
