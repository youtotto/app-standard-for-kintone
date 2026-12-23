import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {compare,propose} from '../kintone-chat-agent/scripts/layout.mjs';
import {handoff} from '../kintone-chat-agent/scripts/handoff.mjs';
const root=new URL('../kintone-chat-agent/', import.meta.url);
const file=path=>readFileSync(new URL(path,root),'utf8');
const json=path=>JSON.parse(file(path));
const cli=(name,...args)=>spawnSync(process.execPath,[fileURLToPath(new URL('scripts/'+name+'.mjs',root)),...args],{encoding:'utf8'});
const plan=json('assets/plan.json');

for(const app of plan)test(app.name+' の項目・必須・選択肢は設置定義と一致',()=>{
  const run=cli('fields',app.name);
  assert.equal(run.status,0);
  const lines=run.stdout.trim().split(/\r?\n/);
  function verify(dict,prefix=''){
    for(const [key,f] of Object.entries(dict)){
      const line=lines.find(s=>s.startsWith(prefix+key+' '));
      assert.ok(line?.includes(f.label),key);
      if(f.required)assert.ok(line.includes(' 必須 '));
      if(f.options)assert.deepEqual(JSON.parse(line.slice(line.indexOf('['))),Object.keys(f.options));
      if(f.lookup)assert.ok(line.endsWith('→ '+f.lookup.relatedKeyField));
      if(f.fields)verify(f.fields,key+'.');
    }
  }
  verify(app.properties);verify(app.refs);
});
test('区分だけの照会と、不明コードを指定したときの停止',()=>{
  const one=cli('fields','change','change_type');
  assert.equal(one.status,0);assert.equal(one.stdout.trim().split('\n').length,1);
  assert.match(one.stdout,/"相談","設計"/);
  assert.notEqual(cli('fields','change','missing').status,0);
});
for(const input of json('assets/layout-examples.json'))test('レイアウトの生成と欠落検出 '+input.profile,()=>{
  const source=structuredClone(input);
  const {layout,profile}=propose(input);
  assert.equal(profile,input.profile);assert.deepEqual(input,source);
  assert.ok(compare({mode:'compare',before:layout,after:layout}).manualReview);
  const after=structuredClone(layout);
  const row=after.find(x=>x.type==='ROW'&&x.fields.some(f=>f.code));
  row.fields=row.fields.filter(f=>!f.code);
  assert.throws(()=>compare({mode:'compare',before:layout,after}));
});
test('設計相談の依頼者の原文・前任者の提案・未合意・未試験を通常欄から引き継ぐ',()=>{
  const src=json('../比較試験/相談入力.json'),out=handoff('compact',src);
  assert.deepEqual(out,json('../比較試験/相談引き継ぎ.json'));
  const r=out.rows[0];
  assert.equal(r.readiness,'未判定');
  for(const k of ['request_body','change_detail','chosen','reason','verification','next_step']){
    assert.ok(src.rows[0][k]);assert.equal(r[k],src.rows[0][k]);
  }
  assert.match(r.request_body,/D4とD6.*取り消しだけ.*実装はしないで/);
  assert.doesNotMatch(r.request_body,/翌営業日/);
  assert.match(r.change_detail,/前任AIの提案.*翌営業日.*未合意/);
  assert.match(r.verification,/未確認.*未実施/);
});
