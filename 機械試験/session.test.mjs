// Exercise the exact generated expression without a browser, network or credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

import {pageExpression} from '../kintone-chat-agent/scripts/session.mjs';
const plan=JSON.parse(readFileSync(new URL('../kintone-chat-agent/assets/plan.json',import.meta.url)));
const host='demo.cybozu.com',approval=host+'/7/8/private/standard';
const clone=x=>JSON.parse(JSON.stringify(x));
test('inventory separates visible apps from management candidates across pages',async()=>{
 const extra=Array.from({length:101},(_,i)=>({appId:String(i+300),spaceId:'7',name:i===100?'物流部の業務管理':'見積書'+i}));
 const f=fixture({extra}),r=await f.run();
 assert.equal(r.result.visibleApps.length,101);
 assert.equal(r.result.candidates.length,1);
 assert.equal(r.result.candidates[0].app,'400');
 assert.equal(f.writes().length,0);
});
test('verify catches each configured view and related filter change with no writes',async()=>{
 const f=fixture();
 assert.ok((await f.run('create')).ok);
 const count=f.writes().length;
 let checked=0;
 for(const p of Object.values(f.live)){
   const filters=[...Object.entries(p.views),...Object.entries(p.properties).filter(([,x])=>x.referenceTable).map(([k,x])=>[k,x.referenceTable])];
   for(const [key,obj] of filters){
     const prev=obj.filterCond;
     obj.filterCond=prev?'':'x = "test"';
     const r=await f.run('verify');
     assert.equal(r.ok,false,key);
     assert.ok(r.reason.includes(key),r.reason);
     obj.filterCond=prev;checked++;
   }
 }
 assert.equal(checked,42);
 assert.ok((await f.run('verify')).ok);
 assert.equal(f.writes().length,count);
});
function fixture(options={}){
  const calls=[],draft={},live={},location={origin:'https://'+host,pathname:'/k/',hash:'#/space/7/thread/8'};
  const context=vm.createContext({location,crypto,setTimeout:f=>f(),Blob,Response,DecompressionStream,atob,
    kintone:{api:async(url,method,payload)=>{
    const body=clone(payload);
    assert.match(url,/^\/k\/v1\/[a-z/]+\.json$/);
    const path=url.slice(6,-5);
    assert.ok(!Object.keys(body).some(k=>k.includes('[')));
    calls.push({method,path,body});
    if(options.before)options.before({calls,path,method,body,draft,live,location});
    if(path==='space')return {id:'7',defaultThread:'8',isPrivate:true,isGuest:false,name:'実験',...options.space};
    if(path==='apps'){
      assert.deepEqual(body.spaceIds,['7']);
      return {apps:[...(options.extra||[]),...Object.values(live).map(s=>s.app)].slice(body.offset,body.offset+body.limit)};
    }
    if(path==='preview/app'){
      assert.equal(method,'POST');assert.equal(body.space,'7');assert.equal(body.thread,'8');
      const app=String(61+Object.keys(draft).length);
      draft[app]={app:{appId:app,name:body.name,spaceId:body.space},revision:'1',
        properties:{ID:{type:'RECORD_NUMBER',code:'ID'},modified:{type:'UPDATED_TIME',code:'modified'}}};
      return {app,revision:'1'};
    }
    if(path==='preview/app/deploy'){
      if(method==='GET'){
        assert.equal(body.apps.length,1);
        return {apps:[{app:body.apps[0],status:options.status||'SUCCESS'}]};
      }
      assert.equal(body.apps.length,1);
      const {app,revision}=body.apps[0];assert.equal(draft[app].revision,revision);
      live[app]=clone(draft[app]);return {};
    }
    if(path==='app')return clone(live[body.id].app);
    if(path==='records'){assert.deepEqual(body.fields,['$id']);return {records:options.records||[]}}
    const item=(path.startsWith('preview/')?draft:live)[body.app];
    if(method==='GET'){
      return clone(item);
    }
    assert.equal(body.revision,item.revision);
    assert.ok(!/@(business|application|change)\b/.test(JSON.stringify(body)));
    if(path.endsWith('/fields')){
      for(const [code,field] of Object.entries(body.properties)){
        if(method==='PUT'){assert.equal(code,'ID');delete item.properties.ID}
        assert.ok(!item.properties[field.code]);item.properties[field.code]=field;
      }
    }else{
      if(path==='preview/app/settings')assert.ok(!Object.hasOwn(body,'icon'));
      for(const key of ['titleField','layout','views','actions','reports','enableDuplicateRecord'])if(Object.hasOwn(body,key))item[key]=body[key];
    }
    return {revision:item.revision=String(Number(item.revision)+1)};
  }}});
  const run=(cmd='inspect',ok=approval)=>vm.runInContext(pageExpression(cmd,host,7,cmd==='create'?ok:undefined),context);
  return {run,calls,live,context,location,writes:()=>calls.filter(r=>r.method!=='GET')};
}
test('inspect paginates via native arrays, limits output and never writes',async()=>{
  const extra=Array.from({length:100},(_,i)=>({appId:String(i+1),name:'他の業務',spaceId:'7'}));
  extra.push({name:'品質部の業務管理',appId:'101',spaceId:'7'});
  const f=fixture({extra}),r=await f.run();
  assert.equal(r.result.candidates.length,1);assert.equal(r.result.candidates[0].app,'101');
  assert.equal((await f.run('create')).ok,false);assert.equal(f.writes().length,0);
});
test('standard creation, six deploys, cross-app bindings, read-only verify and no re-creation',async()=>{
  const f=fixture(),result=await f.run('create');
  assert.ok(result.ok,JSON.stringify(result));
  assert.deepEqual(clone(result.progress.ids),['61','62','63']);assert.equal(result.progress.state,'verified');
  assert.equal(f.writes().filter(x=>x.path==='preview/app/deploy').length,6);
  assert.ok(f.writes().every(x=>x.path.startsWith('preview/app')&&!/customize|acl/.test(x.path)));
  for(const [i,s] of Object.values(f.live).entries()){
    assert.equal(s.app.name,plan[i].name);
    assert.deepEqual(Object.keys(s.views),Object.keys(plan[i].views));
    assert.deepEqual(Object.keys(s.actions),Object.keys(plan[i].actions));
    assert.equal(s.layout.length,plan[i].layout.length);
  }
  assert.equal(f.live['62'].properties.main_biz.lookup.relatedApp.app,'61');
  assert.equal(f.live['63'].properties.main_app.lookup.relatedApp.app,'62');
  assert.equal(f.live['61'].properties.biz_changes.referenceTable.relatedApp.app,'63');
  assert.equal(f.live['63'].properties.parent_record.referenceTable.relatedApp.app,'63');
  const count=f.writes().length;assert.equal((await f.run('verify')).ok,true);
  assert.equal((await f.run('create')).ok,false);
  f.live['62'].properties.main_biz.lookup.fieldMappings=[];
  assert.equal((await f.run('verify')).ok,false);assert.equal(f.writes().length,count);
});
test('verify detects changed readiness defaults, filter and group visibility without writing',async()=>{
  const f=fixture();
  assert.equal((await f.run('create')).ok,true);
  const count=f.writes().length,change=f.live['63'];
  for(const [obj,key,bad] of [[change.properties.risk_level,'defaultValue','★2'],[change.properties.decision_route,'defaultValue','継承'],[change.properties.readiness,'defaultValue','開始可'],[change.views['対応と運用準備'],'filterCond',''],[change.properties.work_result,'openGroup',true]]){
    const old=obj[key];obj[key]=bad;
    assert.equal((await f.run('verify')).ok,false);
    obj[key]=old;
    assert.equal((await f.run('verify')).ok,true);
  }
  assert.equal(f.writes().length,count);
});
test('verify checks related records and visible workflow groups',async()=>{
  const f=fixture();
  assert.equal((await f.run('create')).ok,true);
  const count=f.writes().length;
  for(const [item,key,bad] of [
    [f.live['61'].properties.biz_apps.referenceTable,'displayFields',['app_name']],
    [f.live['61'].properties.biz_instructions,'openGroup',true],
    [f.live['62'].properties.guide_summary,'openGroup',true],
    [f.live['62'].properties.integration,'openGroup',false],
    [f.live['63'].properties.change_evidence,'openGroup',true]
  ]){
    const old=item[key];item[key]=bad;
    assert.equal((await f.run('verify')).ok,false);
    item[key]=old;
  }
  assert.equal((await f.run('verify')).ok,true);
  assert.equal(f.writes().length,count);
});
test('wrong origin, guest route, login screen, prefix collision and missing JS tool',async()=>{
  for(const edit of [{origin:'https://other.cybozu.com'},{hash:'#/space/70'},{pathname:'/k/guest/7/'},{pathname:'/login'}]){
    const f=fixture();Object.assign(f.location,edit);await assert.rejects(f.run('create'));assert.equal(f.calls.length,0);
  }
  const f=fixture();delete f.context.kintone;await assert.rejects(f.run('inspect'));assert.equal(f.calls.length,0);
});
test('private/public, thread, guest flag and malformed input cannot silently redirect creation',async()=>{
  for(const space of [{isPrivate:false},{defaultThread:'9'},{isGuest:true},{id:'9'}]){
    const f=fixture({space});assert.equal((await f.run('create')).ok,false);assert.equal(f.writes().length,0);
  }
  for(const args of [['create',host,7],['inspect','a.cybozu.com.invalid',7],['create',host,7,approval+'x'],['x',host,7],['inspect',host,'-1']])
    assert.throws(()=>pageExpression(...args));
});
test('interruption after creation exposes only progress, no retransmit even if live search is empty',async()=>{
  const f=fixture({before:({path})=>{if(path==='preview/app/form/fields')throw {code:'CB_AU01',message:'private-content'}}});
  const r=await f.run('create');assert.equal(r.ok,false);assert.ok(!JSON.stringify(r).includes('private-content'));
  assert.match(r.reason,/CB_AU01/);
  const n=f.calls.length,p=await f.run('progress');assert.equal(f.calls.length,n);
  assert.deepEqual(clone(p.ids),['61']);assert.equal(p.state,'interrupted');
  assert.equal((await f.run('create')).ok,false);assert.equal(f.writes().length,1);
});
test('failure to deploy, uncertainty, nonempty data and revision conflicts stop later changes',async()=>{
  for(const status of ['FAIL','PROCESSING','UNKNOWN']){
    const f=fixture({status});assert.equal((await f.run('create')).ok,false);
    assert.equal(f.writes().filter(x=>x.path==='preview/app').length,1);
  }
  for(const o of [{records:[{}]},{before:({path,draft})=>{if(path==='app')draft['61'].revision='99'}}]){
    const f=fixture(o);assert.equal((await f.run('create')).ok,false);assert.equal(f.writes().filter(x=>x.path==='preview/app/deploy').length,3);
  }
});
test('navigation during a request and concurrent starts cannot create duplicates',async()=>{
  const f=fixture({before:({path,location})=>{if(path==='preview/app')location.hash='#/space/8'}});
  assert.equal((await f.run('create')).ok,false);assert.equal(f.writes().length,1);
  const other=fixture();const rs=await Promise.all([other.run('create'),other.run('create')]);
  assert.equal(rs.filter(r=>r.ok).length,1);assert.equal(other.writes().filter(x=>x.path==='preview/app').length,3);
});

test('modified defaults, review visibility and queue order are detected on re-read without repair',async()=>{
 const f=fixture();assert.ok((await f.run('create')).ok);
 const writes=f.writes().length;
 const mutations=[
  [f.live['63'],'enableDuplicateRecord',true],
  [f.live['61'].properties.biz_state,'defaultValue','運用中'],
  [f.live['63'].properties.review_state,'defaultValue','確認済み'],
  [f.live['63'].properties.readiness,'defaultValue','開始可'],
  [f.live['63'].views['独立レビュー待ち'],'index','5'],
  [f.live['62'].properties.app_changes.referenceTable,'displayFields',['change_state']]
 ];
 for(const [o,k,v] of mutations){
   const was=o[k];o[k]=v;assert.equal((await f.run('verify')).ok,false);o[k]=was;
 }
 assert.ok((await f.run('verify')).ok);assert.equal(f.writes().length,writes);
});
test('read-only verify detects incorrect follow-up routes, sharing defaults and unexpected copies',async()=>{
 const f=fixture();assert.ok((await f.run('create')).ok);
 const count=f.writes().length,original=clone(f.live['63']);
 const internal='社内限定の追加対応を登録',standard='この件の追加対応を登録';
 assert.equal(Object.keys(original.actions).length,2);
 for(const mutation of [
  x=>{x.properties.sharing.defaultValue='共有承認済み'},
  x=>{delete x.properties.sharing.options['社内限定']},
  x=>{x.actions[internal].filterCond=''},
  x=>{x.actions[standard].filterCond=''},
  x=>{x.actions[internal].mappings=x.actions[internal].mappings.filter(m=>m.destField!=='sharing')},
  x=>{x.actions[standard].mappings.push({srcType:'FIELD',srcField:'sharing',destField:'sharing'})},
  x=>{x.actions[standard].mappings.push({srcType:'FIELD',srcField:'review_state',destField:'review_state'})},
  x=>{delete x.actions[internal]},
  x=>{x.actions['extra action']={...x.actions[standard],filterCond:''}}
 ]){
  f.live['63']=clone(original);mutation(f.live['63']);
  const out=await f.run('verify');assert.equal(out.ok,false,String(mutation));
 }
 f.live['63']=original;
 original.actions[internal].mappings.reverse();
 assert.equal((await f.run('verify')).ok,true);
 assert.equal(f.writes().length,count);
});

test('a missing preview filter stops the change application before final deployment',async()=>{
 const f=fixture({before:({method,path,body,draft})=>{
  if(method==='GET'&&path==='preview/app/actions'&&body.app==='63'){
    draft['63'].actions['この件の追加対応を登録'].filterCond='';
  }
 }});
 const result=await f.run('create');
 assert.equal(result.ok,false);assert.match(result.reason,/条件の差異/);
 assert.equal(f.writes().filter(c=>c.path==='preview/app/deploy'&&c.body.apps[0].app==='63').length,1);
 assert.ok(!f.live['63'].actions);
});

test('管理3アプリは同梱のPNGを送信せず作成。手動設定済みアイコンも変更しない',async()=>{
  const f=fixture();
  for(const cmd of ['inspect','create','verify','progress']){
    const expr=pageExpression(cmd,host,7,cmd==='create'?approval:undefined);
    assert.doesNotMatch(expr,/getRequestToken|__REQUEST_TOKEN__|FormData|fetch\(|\.png|uploadFile|fileKey/);
    assert.ok(Buffer.byteLength(expr)<32000);
  }
  const result=await f.run('create');
  assert.ok(result.ok,result.reason);
  const writes=f.writes().filter(c=>c.path==='preview/app/settings');
  assert.deepEqual(writes.map(c=>c.body.theme),['GREEN','BLUE','WHITE']);
  assert.ok(writes.every(x=>!('icon' in x.body)));
  f.live['61'].icon={type:'FILE',file:{name:'my-icon.png'}};
  const before=f.writes().length;
  assert.ok((await f.run('verify')).ok);
  assert.equal((await f.run('create')).ok,false);
  assert.equal(f.live['61'].icon.file.name,'my-icon.png');
  assert.equal(f.writes().length,before);
});
test('パッケージには元の3枚が残り、設置用データはアプリ定義だけ',async()=>{
  for(const name of ['business','application','change']){
    const data=readFileSync(new URL('../kintone-chat-agent/assets/icons/'+name+'.png',import.meta.url));
    assert.equal(data.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  }
  const {gunzipSync}=await import('node:zlib');
  for(const cmd of ['create','verify']){
    const code=pageExpression(cmd,host,7,cmd==='create'?approval:undefined);
    const data=code.match(/"data":"([A-Za-z0-9+/=]+)"/)[1];
    assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(data,'base64'))),plan);
  }
});
test('対象の違い・既存アプリの検出は書き込み前に停止',async()=>{
  for(const opts of [{extra:[{appId:'99',spaceId:'7',name:'業務管理'}]},{space:{isPrivate:false}}]){
    const f=fixture(opts);
    assert.equal((await f.run('create')).ok,false);
    assert.equal(f.writes().length,0);
  }
});
test('データ欠損・改変・照合不能ならAPIを呼ばない',async()=>{
  for(const cmd of ['create','verify']){
    const code=pageExpression(cmd,host,7,cmd==='create'?approval:undefined);
    for(const damaged of [code.replace(/"data":"..../,'"data":"'),code.replace(/"data":"..../,'"data":"AAAA'),
      code.replace(/"sha":"[a-f0-9]+"/,'"sha":"0"')]){
      const f=fixture(),r=await vm.runInContext(damaged,f.context);
      assert.equal(r.ok,false);assert.equal(f.calls.length,0);assert.equal(r.progress.state,'unknown');
    }
  }
});
test('展開機能や照合機能のない環境でも事前照会はできるが作成しない',async()=>{
  for(const name of ['DecompressionStream','crypto']){
    const f=fixture();delete f.context[name];
    assert.ok((await f.run()).ok);assert.equal((await f.run('create')).ok,false);
    assert.equal(f.writes().length,0);
  }
});
test('作成前にタブが変わると後続を止め、完了したIDだけ保持',async()=>{
  for(const n of [1,2,3]){
    let f;
    f=fixture({before:({path,location,live})=>{
      if(path==='apps'&&Object.keys(live).length===n-1)location.hash='#/space/77';
    }});
    const r=await f.run('create');
    assert.equal(r.ok,false);
    assert.equal(f.writes().filter(w=>w.path==='preview/app').length,n-1);
    assert.deepEqual(clone(r.progress.ids),['61','62'].slice(0,n-1));
  }
});
