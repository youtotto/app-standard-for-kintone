import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {expression,progress,columns} from '../kintone-chat-agent/scripts/confirmations.mjs';
import {handoff} from '../kintone-chat-agent/scripts/handoff.mjs';
const base={actor:'admin',domain:'demo.cybozu.com',space:'7',changes:'33',id:'1',key:'C-1',today:'2026-12-26'};
const question='いつから連絡しますか？',answer='翌日からです。';
const fields=o=>Object.fromEntries(Object.entries(o).map(([k,value])=>[k,{value}]));
const blank=()=>fields(Object.fromEntries(columns.map(k=>[k,''])));
function fixture(){
  const initial={id:'8',value:{...blank(),...fields({confirm_question:'既存の別件',confirm_result:'元の記録',confirm_state:'確認済',custom:'独自'})}};
  const items=[initial];
  const change={...fields({$id:'1',$revision:'3',change_key:'C-1',main_app:'A',sharing:'共有承認済み',readiness:'未判定',change_state:'完了'}),confirmation_items:{type:'SUBTABLE',value:items}};
  const writes=[],ctx={actor:'admin',writes,change,items};
  const api=async(url,m,b)=>{
    const path=url.slice(6,-5);
    if(m==='PUT'){
      assert.equal(path,'record');assert.equal(b.app,'33');assert.equal(b.id,'1');
      assert.equal(b.revision,change.$revision.value);
      assert.deepEqual(Object.keys(b.record),['confirmation_items']);
      const rows=b.record.confirmation_items.value;
      assert.deepEqual(Array.from(rows.filter(x=>x.id),x=>x.id),items.map(x=>x.id));
      writes.push(structuredClone(b));
      for(const row of rows){
        if(row.id)Object.assign(items.find(r=>r.id===row.id).value,structuredClone(row.value));
        else items.push({id:String(8+items.length),value:{...blank(),...structuredClone(row.value)}});
      }
      change.$revision.value=String(+change.$revision.value+1);
      if(ctx.interrupt)throw Error('中断');
      return {revision:change.$revision.value};
    }
    assert.equal(m,'GET');
    if(path==='app'){assert.equal(b.id,'33');return {appId:b.id,name:'開発・改善管理',spaceId:'7'}}
    assert.equal(path,'record');assert.equal(b.app,'33');
    return {record:structuredClone(change)};
  };
  ctx.run=async(op,args={})=>structuredClone(await vm.runInNewContext(expression({...base,op,
    ...(op==='list'?{}:{revision:change.$revision.value,approved:true}),...args}),{
    location:{origin:'https://demo.cybozu.com',pathname:'/k/33/show',hash:'#record=1'},
    kintone:{api,getLoginUser:()=>({code:ctx.actor}),app:{getId:()=>33,record:{getId:()=>1}}}
  }));
  ctx.add=()=>ctx.run('add',{question,due:'2026-12-25',to:'担当者'});
  return ctx;
}
test('Deskなしで登録・回答・引き継ぎ。未確認は業務判断を変更しない',async()=>{
  const f=fixture();await f.run('add',{question});
  await assert.rejects(f.run('answer',{row:'9',answer}));
  await f.run('answer',{row:'9',by:'業務担当',answer});
  const r=await f.run('list');
  const rec=handoff('compact',{today:base.today,rows:[{change_key:'C-1',readiness:'未判定',confirmation_items:r.items}]}).rows[0];
  assert.equal(rec.confirmation_progress.done,2);assert.equal(rec.readiness,'未判定');
  assert.equal(rec.confirmation_items[1].confirm_result,'2026-12-26 業務担当\n'+answer);
});
test('空行は除外、期限当日は超過しない。不完全な確認済みは未完了',()=>{
  assert.deepEqual(progress([{}, {confirm_question:'今日',confirm_due:base.today},{confirm_state:'確認済',confirm_question:'回答なし'}],base.today),
    {total:2,done:0,open:2,invalid:1,overdue:0});
});
test('未使用の初期行は表示せず、最初の登録で使う',async()=>{
  const f=fixture();f.items[0].value=blank();
  assert.deepEqual((await f.run('list')).items,[]);
  assert.equal((await f.add()).row,'8');assert.equal(f.items.length,1);
});
test('結果不明で自動再送しない',async()=>{
  const f=fixture();f.interrupt=true;await assert.rejects(f.add());assert.equal(f.writes.length,1);
});

const incoming=(id,overrides={})=>({id,value:{...blank(),...fields({desk_ref:'40-7',confirm_state:'未着手',
  confirm_question:'一覧に追加した列を手順書にも載せますか？',confirm_to:'業務責任者',...overrides})}});
test('Deskの実行記録から届いた確認事項を受付へ書き戻さず、対象行だけ確認する',async()=>{
  const f=fixture();
  f.change.sharing.value='社内限定';
  f.items.push(incoming('9',{confirm_result:'変更の記録 版11→12'}),incoming('10',{confirm_question:'並び順も要確認'}));
  const untouched=structuredClone([f.items[0],f.items[2]]);
  const list=await f.run('list');
  assert.equal(list.summary.open,2);assert.equal(list.items[1].desk_ref,'40-7');
  assert.equal(f.writes.length,0);
  await f.run('start',{row:'9',due:'2026-12-25'});
  const started=await f.run('list');
  assert.equal(started.summary.overdue,1);assert.equal(started.items[1].confirm_state,'確認中');
  const r=await f.run('answer',{row:'9',by:'業務責任者',answer:'手順書にも記載する。'});
  assert.equal(r.summary.open,1);assert.equal(r.ref,'40-7');
  assert.equal(f.items[1].value.confirm_result.value,'変更の記録 版11→12\n2026-12-26 業務責任者\n手順書にも記載する。');
  assert.deepEqual([f.items[0],f.items[2]],untouched);
  assert.equal(f.change.readiness.value,'未判定');assert.equal(f.change.sharing.value,'社内限定');
  assert.equal(f.change.change_state.value,'完了');
  await assert.rejects(f.run('answer',{row:'9',by:'別人',answer:'差し替え'}));
  assert.equal(f.writes.length,2);
  const saved=await f.run('list');
  const hand=handoff('compact',{today:base.today,rows:[{change_key:'C-1',confirmation_items:saved.items}]}).rows[0];
  assert.equal(hand.confirmation_items[1].desk_ref,'40-7');
  assert.equal(hand.confirmation_items[1].confirm_result,saved.items[1].confirm_result);
  assert.equal(hand.confirmation_progress.open,1);
});
test('不明な行、記録差替、旧コメント連携、無許可、予定外の欄変更を拒否',async()=>{
  const f=fixture();f.items.push(incoming('9'));
  for(const opt of [{row:'99'},{revision:'2'},{approved:false},{key:'C-2'},{space:'9'},{row:'8'},{due:'2027-02-29'},
    {desk_ref:'40-8'},{desk:'40',ticket:'7'},{readiness:'開始可'}]){
    await assert.rejects(f.run('start',{row:'9',...opt}));
  }
  await assert.rejects(f.run('desk',{row:'9'}));
  await assert.rejects(f.run('add',{question:f.items[1].value.confirm_question.value}));
  f.actor='other';await assert.rejects(f.run('list'));
  f.actor='admin';delete f.items[1].value.confirm_result;await assert.rejects(f.add());
  assert.equal(f.writes.length,0);
});
function queue(){
  const {id,key,...options}=base;
  const first=fixture(),second=fixture();
  first.items.push(incoming('9',{confirm_due:'2026-12-26'}),incoming('10',{confirm_due:null}));
  second.items.push(incoming('11',{confirm_due:'2026-12-23',confirm_result:'未確認の内部メモ'}));
  Object.assign(second.change,fields({$id:'2',change_key:'C-2'}));
  const f={query:'sharing not in ("社内限定") order by 更新日時 desc limit 20 offset 0',rows:[first.change,second.change],total:'2'};
  const api=async(path,method,b)=>{
    assert.equal(method,'GET');
    if(path==='/k/v1/app.json')return {name:'開発・改善管理',appId:'33',spaceId:'7'};
    assert.equal(path,'/k/v1/records.json');assert.equal(b.app,'33');
    assert.equal(b.query,f.query);assert.equal(b.totalCount,true);
    assert.deepEqual([...b.fields],['$id','$revision','change_key','change_title','confirmation_items']);
    if(f.race)f.query='limit 10 offset 10';
    return {records:f.rows,totalCount:f.total};
  };
  f.read=async()=>structuredClone(await vm.runInNewContext(expression({...options,op:'pending'}),{
    location:{origin:'https://demo.cybozu.com',pathname:'/k/33/'},
    kintone:{api,getLoginUser:()=>({code:'admin'}),app:{getId:()=>33,getQuery:()=>f.query}}
  }));
  return f;
}
test('表示中の絞り込みを維持。開発完了でも未確認行は期限超過→当日→期限なしの順。確認結果は非表示',async()=>{
  const q=queue(),v=await q.read();
  assert.deepEqual(v.summary,{total:5,done:2,open:3,overdue:1,invalid:0});
  assert.equal(v.partial,false);
  assert.deepEqual(v.pending.map(x=>[x.key,x.row.id,x.overdue]),[['C-2','11',true],['C-1','9',false],['C-1','10',false]]);
  assert.doesNotMatch(JSON.stringify(v),/内部メモ|元の記録|既存の別件|confirm_result/);
});
test('期限を過ぎた確認済みでも結果が空なら要確認。見えない行があれば全件完了としない',async()=>{
  const q=queue();
  delete q.rows[0].confirmation_items;
  q.rows[1].confirmation_items.value[1].value.confirm_state.value='確認済';
  q.rows[1].confirmation_items.value[1].value.confirm_result.value='';
  const v=await q.read();
  assert.equal(v.partial,true);assert.deepEqual(v.unavailable,['1']);assert.equal(v.pending[0].invalid,true);
  assert.equal(v.summary.overdue,1);
  delete q.rows[1].confirmation_items;assert.equal((await q.read()).summary,null);
});
test('次ページの存在を明示。取得中の一覧変更やクエリ欠落で全件検索しない',async()=>{
  const q=queue();q.query='limit 2 offset 0';q.total='20';
  assert.equal((await q.read()).partial,true);
  q.race=true;await assert.rejects(q.read(),/一覧/);
  q.query=null;await assert.rejects(q.read(),/一覧/);
});

test('期限と確認先だけを更新しても既存情報を失わず、二重登録しない',async()=>{
  const f=fixture();f.items.push(incoming('9',{confirm_state:'確認中',confirm_due:'2026-12-30'}));
  await f.run('start',{row:'9',to:'管理担当',due:'2026-12-31'});
  await assert.rejects(f.run('start',{row:'9',to:'管理担当',due:'2026-12-31'}));
  assert.equal(f.writes.length,1);
  assert.deepEqual(Object.keys(f.writes[0].record.confirmation_items.value[1].value).sort(),['confirm_due','confirm_state','confirm_to']);
  assert.equal(f.items[1].value.desk_ref.value,'40-7');
});
test('確認中にDeskが追記したら古い版では保存しない。再読後は両方を保持',async()=>{
  const f=fixture();
  await f.add();
  const {revision}=await f.run('list');
  f.items.push(incoming('10'));f.change.$revision.value='5';
  await assert.rejects(f.run('answer',{row:'9',revision,by:'担当',answer}),/版/);
  assert.equal(f.writes.length,1);
  const latest=await f.run('list');
  assert.equal(latest.summary.open,2);
  const result=await f.run('answer',{row:'9',revision:latest.revision,by:'担当',answer});
  assert.equal(result.summary.open,1);assert.deepEqual(f.items[2],incoming('10'));
});
