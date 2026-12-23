import test from 'node:test';
import assert from 'node:assert/strict';
import {handoff} from '../kintone-chat-agent/scripts/handoff.mjs';

const text='　<p><strong>要望</strong>「もし〜なら」&amp; A｜B</p>\r\n提案　未合意\n\n未確認  ';
const read=row=>handoff('compact',{rows:[row]}).rows[0];
const raw=keys=>Object.fromEntries(keys.map(k=>[k,k+' '+text]));
function exact(row,keys){
  const input={...row,...raw(keys)},copy=structuredClone(input),r=read(input);
  for(const k of keys)assert.equal(r[k],input[k],k);
  assert.deepEqual(input,copy);
  assert.deepEqual(read(r),r);
}
test('依頼・提案・判断・試験・次の対応の原文は改行・空白・リッチエディターの書式を維持',()=>{
  exact({change_key:'C',change_state:'完了',readiness:'開始可',launch_on:'2026-12-02',launch_by:['責任者']},
    ['request_body','change_detail','chosen','reason','excluded','human_question','launch_note','review_note','verification','next_step']);
});
test('業務の手順、運用判断、例外条件、未決事項の原文を保つ',()=>{
  exact({biz_key:'B'},['biz_path','biz_flow','rule_current','rule_exception','rule_pending']);
});
test('現行仕様、連携の両端、設定上の条件と関係先ごとの注記を保つ',()=>{
  exact({app_key:'A'},['app_guide','current_spec','impact_in','impact_out','app_impact']);
  const row={app_key:'A',setting_rules:[raw(['rule_item','rule_level','rule_limit','rule_check'])],
    also_biz:[{also_biz_id:'B',relation_note:text},{also_biz_id:'B2',relation_note:'未確認'}]};
  assert.deepEqual(read(row).setting_rules,row.setting_rules);
  assert.deepEqual(read(row).also_biz,row.also_biz);
  const c={change_key:'C',also_apps:[{also_app_id:'A',relation_note:text}]};
  assert.deepEqual(read(c).also_apps,c.also_apps);
});
test('確認済みのレビューがあっても試験計画と未実施の原文は別のまま',()=>{
  const r=read({change_key:'C',readiness:'未判定',change_detail:'T1 拒否する想定',verification:'T1 操作は未実施',
    review_state:'確認済み',review_note:'設計のみ確認済み。'});
  assert.equal(r.change_detail,'T1 拒否する想定');assert.equal(r.verification,'T1 操作は未実施');
  assert.equal(r.review_note,'設計のみ確認済み。');
});
test('業務の限定条件、実装、本人の判断、未反映の相談を別々に維持',()=>{
  const data={rows:[
    {biz_key:'B',rule_current:'合意　本人の訓練用に限る。'},
    {app_key:'A',current_spec:'訓練用以外のデータも登録できる。'},
    {change_key:'C',readiness:'開始可',launch_note:'本人の訓練用のみ。',launch_by:['本人'],launch_on:'2026-12-03'},
    {change_key:'D',readiness:'未判定',change_state:'検討中',request_body:'要望　他部署の訓練も対象にしたい。',
      change_detail:'提案　限定を解除。未合意、未反映。',next_step:'対象者は未確認。'}
  ]};
  const [b,a,c,d]=handoff('compact',data).rows;
  assert.equal(b.rule_current,data.rows[0].rule_current);assert.equal(a.current_spec,data.rows[1].current_spec);
  assert.equal(c.launch_note,data.rows[2].launch_note);assert.equal(c.readiness,'開始可');
  assert.equal(d.readiness,'未判定');assert.equal(d.change_detail,data.rows[3].change_detail);
  assert.equal(d.request_body,data.rows[3].request_body);assert.ok(!d.launch_note&&!d.check_original);
});
