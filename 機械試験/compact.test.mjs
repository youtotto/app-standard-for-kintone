import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {handoff} from '../kintone-chat-agent/scripts/handoff.mjs';

const cli=fileURLToPath(new URL('../kintone-chat-agent/scripts/handoff.mjs',import.meta.url));
const small=d=>handoff('compact',d);
const first=()=>({
  settings:[{app:'55',revision:'7',url:'omit-value'}],
  rows:[
    {$id:'1',biz_key:'B',biz_state:'検証中',rule_status:'要確認',rule_current:'業務責任者と合意　訓練だけ'},
    {$id:'1',app_key:'A',main_biz:'B',kintone_id:'55',app_state:'構築中',guide_status:'案',
     current_spec:'検査結果を一覧に表示。',impact_in:'検査台帳の結果を取得。'},
    {$id:'1',$revision:'20',change_key:'C1',main_biz:'B',main_app:'A',sharing:'社内限定',
     risk_level:'★3',change_state:'完了',decision_route:'再判断',review_state:'確認済み',
     readiness:'開始可',human_question:'開始可｜検証担当のみ。実運用を除く。',launch_by:['検証責任者'],
     launch_on:'2026-12-01',launch_note:'開始可｜検証担当のみ。実運用を除く。\n【本人の回答（原文）】\n検証担当のみ。実運用を除く。\n【原文ここまで】\n【判断前の表示】\n誰が使えますか。',
     verification:'設定6　T1 保存を拒否',review_note:'一部未確認',reference_url:'omit-value',
     change_files:[{fileKey:'omit-value'}],next_step:'担当者が再確認'},
    {$id:'2',change_key:'C2',main_biz:'B',main_app:'A',parent_key:'C1',risk_level:'★2',change_state:'完了',
     review_state:'未確認',decision_route:'継承',readiness:'対象外',launch_by:[],launch_on:null,launch_note:'',
     human_question:'継承｜C1｜検証担当のみ。実運用を除く。',change_detail:'設定6→7。一覧を追加。既存の条件は変更なし。',
     verification:'検証担当が2件の表示を確認。'},
    {$id:'3',change_key:'C3',main_biz:'B',main_app:'A',risk_level:'★4',change_state:'検討中',
     review_state:'未確認',decision_route:'再判断',readiness:'未判定',human_question:'承認者は誰か',
     chosen:'担当者からの提案。未実装。',next_step:'設計のみ。担当者の決定待ち'}
  ]
});
test('引数なしとcompactは同じ閲覧用データ。承認や再保存用の値を持たない',()=>{
  const d=first(),copy=structuredClone(d),expected=small(d);
  assert.deepEqual(d,copy);
  const run=spawnSync(process.execPath,[cli],{input:'\uFEFF'+JSON.stringify(d),encoding:'utf8'});
  assert.equal(run.status,0);
  assert.deepEqual(JSON.parse(run.stdout),expected);
  assert.ok(!run.stdout.includes('omit-value'));
  assert.deepEqual(small(expected),expected);
  assert.deepEqual(expected.settings,[{app:'55',revision:'7'}]);
  assert.deepEqual(expected.rows.filter(r=>r.check_original).map(r=>r.app_key),['A']);
});
test('本人の9項目を原文のまま残し、継承先と後続の相談に本人判断を複写しない',()=>{
  const d=first(),[b,a,c,l,n]=small(d).rows;
  for(const k of ['risk_level','change_state','decision_route','readiness','review_state','human_question','launch_by','launch_on','launch_note'])
    assert.deepEqual(c[k],d.rows[2][k]);
  assert.equal(c.sharing,'社内限定'); assert.equal(l.sharing,'未確認');
  assert.equal(c.$revision,'20'); assert.equal(l.parent_key,c.change_key);
  assert.equal(l.readiness,'対象外'); assert.equal(l.review_state,'未確認');
  assert.equal(n.readiness,'未判定'); assert.equal(n.decision_route,'再判断');
  assert.ok(!l.launch_note&&!n.launch_note&&!l.launch_by?.length&&!n.launch_by);
  assert.equal(b.biz_state,'検証中'); assert.equal(a.guide_status,'案');
});
test('アプリ管理の改修ガイド6欄は空白・改行を含め原文を残し、添付・URL・比較基準の本文は渡さない',()=>{
  const d=first(),guides={
    guide_safe:'　一覧の列順のみ変更可。 ',guide_trial:'担当者の合意後にテスト。\n',
    guide_stop:'連携先の変更は開発者に相談。',guide_test:'設定を控える。\n\n\t検査結果を2件照合。',
    guide_reset:'1. 元の設定に戻す。\r\n2. 「出荷候補」を確認。',guide_issue:'<未検査> の場合は出荷を保留。'
  };
  Object.assign(d.rows[1],guides,{app_files:[{fileKey:'omit-value'}],reference_url:'omit-value',
    settings_baseline:'omit-value',guide_private:'omit-value'});
  d.rows[0].guide_reset='omit-value';
  d.rows[2].guide_test='omit-value';
  const out=small(d);
  for(const [key,value] of Object.entries(guides))assert.equal(out.rows[1][key],value,key);
  assert.doesNotMatch(JSON.stringify(out),/omit-value|app_files|reference_url|settings_baseline|guide_private/);
});
test('実機設定の版と対応レコードの版を保ち、添付は渡さない',()=>{
  const d=first(),v=small(d);
  assert.deepEqual(v.settings,[{app:'55',revision:'7'}]);
  assert.equal(v.rows[2].$revision,'20');
  assert.doesNotMatch(JSON.stringify(v),/fileKey|omit-value/);
});
test('本人回答・元の判断・直前の履歴が欠ける場合は確認先を示し、内容を補わない',()=>{
  const d=first();delete d.rows[2].launch_note;
  assert.ok(small(d).rows[2].check_original);assert.ok(!small(d).rows[2].launch_note);
  d.rows[3].parent_key='C0';assert.ok(small(d).rows[3].check_original);
  d.rows[3].parent_key='C1';d.rows.splice(2,1);assert.ok(small(d).rows[2].check_original);
});
test('現在の設定版が取得できない場合と対象が重なる場合は確認先を示す',()=>{
  for(const settings of [[],[{app:'55'}],[{app:'55',revision:'6'},{app:'55',revision:'7'}]]){
    const d=first();d.settings=settings;
    assert.match(small(d).rows[1].check_original.join(),/設定版/);
  }
});
test('重複、種別が混ざる入力、展開前の副対象・連携欄は拒否',()=>{
  for(const mutate of [d=>d.rows.push(d.rows[0]),d=>d.rows[1].biz_key='X',
    d=>d.rows[1].also_biz=[{relation_note:'副業務のIDなし'}],d=>d.rows[1].setting_rules=[{value:{}}],
    d=>d.rows[2].also_apps=[{id:'1',value:{}}],d=>d.rows[2].change_key={value:'C1'}]){
    const d=first();mutate(d);assert.throws(()=>small(d));
  }
});
test('次の対応は完了・検討中でも残し、対処済みを人の再判断と解釈しない',()=>{
  for(const mark of [{change_state:'完了'},{change_state:'検討中'},{readiness:'確認待ち'},
    {readiness:'開始不可'},{change_state:'保留'},{review_state:'要修正'}]){
    const d=first();Object.assign(d.rows[4],mark,{next_step:'対処済み、本人再判断待ち'});
    const r=small(d).rows[4];
    assert.equal(r.next_step,d.rows[4].next_step);assert.equal(r.readiness,d.rows[4].readiness);
    assert.equal(r.change_state,d.rows[4].change_state);assert.equal(r.review_state,d.rows[4].review_state);
  }
});
const file=name=>readFileSync(new URL('../比較試験/'+name,import.meta.url),'utf8');
test('8段の継承、未反映案、後続の停止、共用先、未試験を含む架空の記録21件を再現',()=>{
  const src=JSON.parse(file('架空の記録.json')),out=small(src);
  assert.deepEqual(out,JSON.parse(file('引き継ぎ.json')));
  assert.equal(out.rows.length,21);
  const get=k=>out.rows.find(r=>[r.change_key,r.app_key].includes(k));
  for(let i=5;i<=12;i++){
    const r=get('C-'+i);assert.equal(r.parent_key,'C-'+(i-1));
    assert.match(r.human_question,/^継承｜C-4｜/);
    assert.equal(r.readiness,'対象外');assert.equal(r.decision_route,'継承');
  }
  assert.equal(get('C-4').readiness,'開始可');
  assert.match(get('C-13').chosen,/未反映.*提案/);assert.equal(get('C-13').readiness,'未判定');
  assert.equal(get('C-14').readiness,'開始不可');
  assert.equal(get('C-14').next_step,src.rows.find(r=>r.change_key==='C-14').next_step);
  assert.deepEqual(get('A-8').also_biz,[{also_biz_id:'B-9',relation_note:'返品分にも使用'}]);
  assert.deepEqual(get('C-21').also_apps,[{also_app_id:'A-8',relation_note:'返品の抽出'}]);
  assert.equal(get('C-21').readiness,'確認待ち');
  assert.equal(get('C-30').readiness,'未判定');assert.match(get('C-30').verification,/設定8.*未実施/);
  assert.equal(out.settings.find(r=>r.app==='407').revision,'9');
});
