// Run the generated expressions in an isolated tab with an in-memory Kintone API.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
import {upgradeExpression} from '../kintone-chat-agent/scripts/upgrade.mjs';

const host='demo.cybozu.com',ids=['31','32','33'],target=ids[1];
const plan=JSON.parse(readFileSync(new URL('../kintone-chat-agent/assets/plan.json',import.meta.url),'utf8')
  .replaceAll('@business',ids[0]).replaceAll('@application',target).replaceAll('@change',ids[2]));
const group=app=>app.layout.find(row=>row.code==='id_group').layout;
const field=plan[1].properties.settings_baseline,row=group(plan[1]).at(-1);
const post='preview/app/form/fields',put='preview/app/form/layout',deploy='preview/app/deploy';

function fixture({current=false,edit}={}){
  const apps=plan.map((p,i)=>({name:p.name,appId:ids[i],spaceId:'7'}));
  const live=structuredClone(Object.fromEntries(plan.map((p,i)=>[ids[i],{
    revision:'12',layout:p.layout,properties:{...p.properties,...p.refs,
      [p.number]:{type:'RECORD_NUMBER',code:p.number,label:p.numberLabel},
      modified:{type:'UPDATED_TIME',code:'modified',label:'更新日時'}}
  }])));
  // β7 differs only by this field and the last row inside 管理用ID.
  if(!current){
    delete live[target].properties.settings_baseline;
    assert.deepEqual(group(live[target]).pop(),row);
  }
  edit?.(live[target],live);
  const draft=structuredClone(live),calls=[];
  const location={origin:'https://'+host,pathname:'/k/',hash:'#/space/7/thread/8'};
  const f={apps,live,draft,location,calls,writes:()=>calls.filter(c=>c.method!=='GET')};
  async function api(url,method,payload){
    assert.match(url,/^\/k\/v1\/[a-z/]+\.json$/);
    const path=url.slice(6,-5),body=structuredClone(payload);
    calls.push({path,method,body});
    if(method==='GET'){
      if(path==='space')return {id:'7',defaultThread:'8',isPrivate:true,isGuest:false,name:'架空の管理先'};
      if(path==='apps')return {apps:structuredClone(apps.slice(body.offset,body.offset+body.limit))};
      if(path==='app')return structuredClone(apps.find(a=>a.appId===String(body.id)));
      if(path===deploy)return {apps:[{app:target,status:f.status??'SUCCESS'}]};
      assert.match(path,/^(preview\/)?app\/form\/(fields|layout)$/);
      const app=(path.startsWith('preview/')?draft:live)[body.app];
      const key=path.endsWith('/fields')?'properties':'layout';
      return structuredClone({revision:app.revision,[key]:app[key]});
    }
    const app=draft[target];
    if(path===deploy){
      assert.equal(method,'POST');
      assert.deepEqual(body,{apps:[{app:target,revision:app.revision}]});
      live[target]=structuredClone(app);
      f.afterWrite?.(path,live[target]);
      return {};
    }
    assert.equal(body.app,target);
    assert.equal(body.revision,app.revision);
    if(path===post){
      assert.equal(method,'POST');
      assert.deepEqual(Object.keys(body.properties),['settings_baseline']);
      assert.ok(!app.properties.settings_baseline);
      Object.assign(app.properties,body.properties);
      app.layout.push(structuredClone(row)); // Temporary placement must not survive the layout PUT.
    }else{
      assert.equal(path,put);
      assert.equal(method,'PUT');
      app.layout=body.layout;
    }
    app.revision=String(+app.revision+1);
    f.afterWrite?.(path,app);
    return {revision:app.revision};
  }
  f.tab=()=>{
    const context=createContext({location,kintone:{api},crypto,TextEncoder,atob,Blob,DecompressionStream,Response,setTimeout:fn=>fn()});
    return async(command='diagnose',ticket)=>structuredClone(await runInContext(upgradeExpression(command,host,'7',ticket),context));
  };
  f.run=f.tab();
  f.stage=async()=>f.run('stage',(await f.run()).ticket);
  return f;
}

test('β7の診断は読み取りだけ。独自欄・配置順・サイズを残し、比較欄の下書きと反映を分ける',async()=>{
  const f=fixture({edit:a=>{
    a.properties.local_note={type:'SINGLE_LINE_TEXT',code:'local_note',label:'社内用'};
    group(a).unshift({type:'ROW',fields:[{type:'SINGLE_LINE_TEXT',code:'local_note',size:{width:'431'}}]});
    [a.layout[0],a.layout[1]]=[a.layout[1],a.layout[0]];
  }});
  const before=structuredClone(f.live),d=await f.run();
  assert.equal(d.state,'ready');
  assert.deepEqual(d.apps.map(a=>[a.app,a.name]),f.apps.map(a=>[a.appId,a.name]));
  assert.match(JSON.stringify(d.apps[1].missing),/settings_baseline/);
  assert.match(JSON.stringify(d.apps[1].extra),/local_note/);
  assert.ok(d.ticket);
  assert.equal(f.writes().length,0);
  const s=await f.run('stage',d.ticket);
  assert.equal(s.state,'staged');
  assert.ok(s.ticket&&s.ticket!==d.ticket);
  assert.deepEqual(f.writes().map(w=>w.path),[post,put]);
  assert.deepEqual(f.live,before);
  const expected=structuredClone(before);
  expected[target].revision='14';
  expected[target].properties.settings_baseline=field;
  group(expected[target]).push(row);
  assert.deepEqual(f.draft,expected);
  assert.equal((await f.run('deploy',s.ticket)).state,'updated');
  assert.deepEqual(f.live,expected);
  assert.ok(f.calls.some(c=>c.path===deploy&&c.method==='GET'));
  await assert.rejects(f.run('deploy',s.ticket));
  const again=await f.run();
  assert.equal(again.state,'current');
  assert.ok(!again.ticket);
  assert.deepEqual(f.writes().map(w=>w.path),[post,put,deploy]);
});

test('ラジオボタンの既定の必須設定は、比較欄の有無にかかわらず差分にしない',async()=>{
  for(const current of [false,true]){
    const f=fixture({current,edit:(_,apps)=>{apps[ids[2]].properties.priority.required=true}});
    const d=await f.run();
    assert.equal(d.state,current?'current':'ready');
    assert.deepEqual(d.apps[2].changed,[]);
    assert.equal(f.writes().length,0);
  }
});

test('ラジオボタンの明示値や選択肢、他の項目の必須・重複設定の変更は検出する',async()=>{
  const f=fixture({current:true,edit:(_,apps)=>{
    const p=apps[ids[2]].properties;
    p.priority.required=false;
    delete p.priority.options['低'];
    p.due_date.required=true;
    p.change_key.unique=false;
  }});
  const d=await f.run();
  assert.deepEqual(d.apps[2].changed.sort(),[
    'change_key（必須・重複）','due_date（必須・重複）','priority（必須・重複・選択肢）'
  ]);
  assert.equal(d.state,'blocked');
  assert.equal(f.writes().length,0);
});

test('既存下書き、型違い、同名異コード、グループ欠落、固定IDの異常には追加を提案しない',async()=>{
  for(const setup of [
    {draft:true},
    {current:true,edit:a=>a.properties.settings_baseline.type='NUMBER'},
    {edit:a=>a.properties.other={...field,code:'other'}},
    {edit:a=>a.properties.custom_table={type:'SUBTABLE',fields:{local:{...field,code:'local'}}}},
    {edit:a=>a.properties.id_group.label='社内コメント'},
    {edit:a=>a.layout.push(group(a).shift())},
    {edit:a=>a.layout=a.layout.filter(r=>r.code!=='id_group')},
    {edit:a=>a.properties.app_key.unique=false}
  ]){
    const f=fixture(setup);
    if(setup.draft)f.draft[target].revision='13';
    const d=await f.run();
    assert.equal(d.state,'blocked');
    assert.ok(!d.ticket);
    assert.equal(f.writes().length,0);
  }
});

test('下書き確認中の読み取り診断では再追加できず、有効な反映許可用の番号を壊さない',async()=>{
  const f=fixture(),s=await f.stage(),r=await f.run('diagnose');
  assert.equal(r.state,'blocked');assert.ok(!r.ticket);
  assert.equal((await f.run('deploy',s.ticket)).state,'updated');
  assert.equal(f.writes().length,3);
});

test('同名アプリの重複と、複数の不足を見逃さない',async()=>{
  const f=fixture();
  f.apps.push({...f.apps[1],appId:'44'});
  await assert.rejects(f.run());assert.equal(f.writes().length,0);
  const g=fixture({edit:a=>{delete a.properties.guide_reset;delete a.properties.guide_test}});
  const d=await g.run();
  assert.equal(d.state,'blocked');
  for(const key of ['settings_baseline','guide_reset','guide_test'])assert.ok(d.apps[1].missing.includes(key));
  assert.equal(g.writes().length,0);
});

test('別タブ、異なる操作、タブ移動、対象の入れ替え、診断後の競合は書き込まない',async()=>{
  for(const alter of [
    f=>f.run=f.tab(),f=>f.location.hash='#/space/77',f=>f.apps[1].spaceId='8',
    f=>f.draft[target].revision='13',f=>f.live[target].revision=f.draft[target].revision='13'
  ]){
    const f=fixture(),d=await f.run();
    assert.ok(d.ticket);
    alter(f);
    await assert.rejects(f.run('stage',d.ticket));
    assert.equal(f.writes().length,0);
  }
  const f=fixture(),d=await f.run();
  await assert.rejects(f.run('deploy',d.ticket));
  await assert.rejects(f.run('stage',d.ticket+'x'));
  assert.equal(f.writes().length,0);
});

test('下書き後の競合では再作成も運用反映もしない',async()=>{
  const f=fixture(),s=await f.stage();
  f.draft[target].revision='15';
  await assert.rejects(f.run('deploy',s.ticket));
  assert.deepEqual(f.writes().map(w=>w.path),[post,put]);
  assert.equal(f.live[target].revision,'12');
});

test('項目追加の応答消失と配置の照合失敗は反映前に停止。同じ操作を再送しない',async()=>{
  for(const failAt of [post,put]){
    const f=fixture(),d=await f.run();
    f.afterWrite=(path,a)=>{
      if(path!==failAt)return;
      if(path===post)throw Error('応答消失');
      group(a).pop();
    };
    await assert.rejects(f.run('stage',d.ticket));
    await assert.rejects(f.run('stage',d.ticket));
    assert.deepEqual(f.writes().map(w=>w.path),failAt===post?[post]:[post,put]);
  }
});

test('反映失敗や運用側の不一致を成功にしない。再反映もしない',async()=>{
  for(const status of ['FAIL','SUCCESS']){
    const f=fixture(),s=await f.stage();
    f.status=status;
    if(status==='SUCCESS')f.afterWrite=(_,a)=>delete a.properties.settings_baseline;
    await assert.rejects(f.run('deploy',s.ticket));
    await assert.rejects(f.run('deploy',s.ticket));
    assert.deepEqual(f.writes().map(w=>w.path),[post,put,deploy]);
  }
});
