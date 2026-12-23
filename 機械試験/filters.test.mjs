import test from 'node:test';
import assert from 'node:assert/strict';

import plan from '../kintone-chat-agent/assets/plan.json' with {type:'json'};

const name='対応と運用準備';
const ops=query=>new Set(query.replace(/"(?:\\.|[^"\\])*"/g,'').toLowerCase().match(/\b(and|or)\b/g));
test('saved view order and completed work remain visible',()=>{
 for (const p of plan) {
   const a=Object.values(p.views).map(v=>+v.index).sort((x,y)=>x-y);
   assert.deepEqual(a,a.map((_,i)=>i));
 }
 const v=plan[2].views;
 assert.equal(v[name].index,'0');
 assert.ok(v[name].fields.includes('review_state'));
 assert.ok(v[name].fields.includes('human_question'));
 assert.equal(v['人の判断待ち'].index,'2');
});
test('saved views never mix AND and OR',()=>{
 for(const p of plan)for(const v of Object.values(p.views))
   assert.ok(ops(v.filterCond).size<=1,p.name+' '+v.name);
});
test('all 28 combinations: retain completed work, exclude internal or declined records',()=>{
 const p=plan[2],filter=p.views[name].filterCond;
 const clauses=filter.split(' and ').map(s=>s.match(/^(\w+) not in \("([^"]+)"\)$/));
 assert.equal(clauses.length,2);
 for(const sharing of Object.keys(p.properties.sharing.options))
 for(const change_state of Object.keys(p.properties.change_state.options)){
   const record={sharing,change_state};
   assert.equal(clauses.every(([,k,v])=>record[k]!==v),sharing!=='社内限定'&&change_state!=='見送り');
 }
 assert.equal(p.views['完了後の確認'].filterCond,'sharing not in ("社内限定") and follow_state in ("要確認")');
});

test('3アプリで同じ判断を参照し、証跡や判定を子にコピーしない',()=>{
 const c=plan[2],newFields=['risk_level','risk_reason','decision_route'];
 assert.deepEqual(Object.keys(c.properties.risk_level.options),['★1','★2','★3','★4','★5']);
 assert.deepEqual(Object.keys(c.properties.decision_route.options),['継承','再判断','対象外']);
 for(const k of newFields){
   assert.ok(!c.properties[k].defaultValue);
   assert.equal(c.layout.flatMap(o=>o.fields||[]).filter(x=>x.code===k).length,1);
 }
 for(const p of plan){
   for(const v of Object.values(p.views)){
     for(const code of v.fields||[])assert.ok(p.properties[code]||p.refs[code]||code===p.number||['更新日時','作成日時','更新者','作成者'].includes(code),code);
   }
   for(const a of Object.values(p.actions))for(const m of a.mappings){
     assert.ok(![...newFields,'launch_by','launch_on','readiness','review_state'].includes(m.destField));
   }
 }
 for(const ref of [plan[0].refs.biz_changes,plan[1].refs.app_changes]){
   const d=ref.referenceTable.displayFields;
   for(const k of ['risk_level','decision_route','readiness','human_question'])assert.ok(d.includes(k));
   for(const k of d)assert.ok(c.properties[k]);
 }
});
test('継承案件は判断待ちに混ぜない',()=>{
 const v=plan[2].views;
 for(const n of ['人の判断待ち','別チャットで要確認'])assert.ok(v[n].filterCond.includes('decision_route not in ("継承","対象外")'));
 const q=v['継承した対応'].filterCond;
 assert.ok(q.includes('sharing not in ("社内限定")')&&q.includes('change_state in ("完了")')&&q.includes('decision_route in ("継承")'));
});
