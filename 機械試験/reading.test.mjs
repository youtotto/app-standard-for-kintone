import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {cycleExpression} from '../kintone-chat-agent/scripts/cycle.mjs';

const host='example.cybozu.com',ids=['7','101','102','103','4'];
const names={'101':'業務管理','102':'アプリ管理','103':'開発・改善管理','201':'出荷','202':'検査証跡'};
const wrap=data=>Object.fromEntries(Object.entries(data).map(([k,value])=>[k,{value:structuredClone(value)}]));
const table=data=>({id:'1',value:wrap(data)});
const change=(id,patch={})=>({$id:String(id),$revision:'3',main_app:'A-1',main_biz:'B-1',also_apps:[],
  readiness:'開始可',review_state:'確認済み',change_state:'完了',...patch});

function fixture(){
  const version={'201':'15','202':'4'};
  const location={origin:'https://'+host,pathname:'/k/',hash:'#/space/7/thread/8'};
  const calls=[],hooks={};
  const biz=n=>({$id:n,$revision:'3',biz_key:'B-'+n});
  const app=n=>({$id:n,$revision:'3',app_key:'A-'+n,app_name:names['20'+n],kintone_id:'20'+n,main_biz:'B-1',also_biz:[]});
  const main=app('1'),other=app('2');
  other.also_biz=[table({also_biz_id:'B-2',relation_note:'共用'})];
  const c=change(4,{change_key:'C-4',parent_key:'C-2',also_apps:[table({also_app_id:'A-2',relation_note:'照合'})],
    request_body:'秘密の依頼内容',review_note:'検証時の結論',launch_by:[{code:'user_only',name:'非公開の氏名'}],
    launch_note:'本人の発言'});
  const rows={'101':[biz('1'),biz('2')],'102':[main,other],'103':[c]};
  function search(b){
    // A match on a secondary app alone must be returned by the query.
    assert.equal(b.query,'main_app in ("A-1","A-2") or also_app_id in ("A-1","A-2") or main_biz in ("B-1","B-2") limit 500');
    assert.equal(b.totalCount,true);
    assert.deepEqual([...b.fields],['$id','$revision','readiness','review_state','change_state','change_type','effective_on']);
    return rows['103'].filter(r=>['A-1','A-2'].includes(r.main_app)||['B-1','B-2'].includes(r.main_biz)||
      r.also_apps.some(x=>['A-1','A-2'].includes(x.value.also_app_id.value)));
  }
  const api=async(url,method,b)=>{
    assert.equal(method,'GET');
    const path=url.match(/^\/k\/v1\/(.+)\.json$/)[1];
    calls.push({path,body:structuredClone(b)});
    const override=hooks.before?.(path,b,calls);
    if(override)return override;
    switch(path){
      case 'space':return {id:'7',isGuest:false};
      case 'app':return {appId:b.id,name:names[b.id],spaceId:'7'};
      case 'record':{
        const row=rows[b.app]?.find(r=>r.$id===b.id);
        assert.ok(row,'業務データを読まない');return {record:wrap(row)};
      }
      case 'records':{
        let list;
        if(b.app==='103')list=search(b);
        else {
          const [,key,val]=b.query.match(/^(\w+) = (".+") limit 2$/);
          assert.equal(key,b.app==='101'?'biz_key':'app_key');
          list=rows[b.app].filter(r=>r[key]===JSON.parse(val));
        }
        return {totalCount:String(list.length),records:list.slice(0,500).map(r=>
          wrap(Object.fromEntries(Object.entries(r).filter(([k])=>b.fields.includes(k)))))};
      }
      default:{
        const revision=version[b.app];
        switch(path){
          case 'app/form/fields':return {revision,properties:{kind:{code:'kind',label:'種類',type:'DROP_DOWN',expression:'private_formula'}}};
          case 'app/settings':return {revision,description:'<b>検査後に出荷</b>'};
          case 'app/form/layout':return {revision,layout:[{type:'GROUP',code:'inspection',layout:[{type:'ROW',fields:[{type:'LABEL',label:'<i>一覧にない場合は確定</i>'}]}]}]};
          case 'app/views':return {revision,views:{'検査待ち':{filterCond:'status in ("未検査")'}}};
          case 'app/actions':return {revision,actions:{'追加検査':{}}};
          default:assert.fail(path);
        }
      }
    }
  };
  const run=async(mode='check')=>JSON.parse(JSON.stringify(await vm.runInNewContext(
    cycleExpression(mode,host,...ids),{location,kintone:{api},crypto,TextEncoder})));
  return {main,other,c,rows,calls,hooks,location,run,version};
}

test('locate resolves main, secondary, shared business and parent without fetching settings or history',async()=>{
  const f=fixture(),r=await f.run('locate');
  assert.deepEqual(r.targets.map(x=>x.key),['B-1','B-2','A-1','A-2','C-4']);
  assert.deepEqual(r.settings.map(x=>x.app),['201','202']);assert.equal(r.parentKey,'C-2');
  assert.ok(!f.calls.some(x=>x.path.startsWith('app/')||x.path==='records'&&x.body.app==='103'));
  assert.doesNotMatch(JSON.stringify(r),/開始可|検証時の結論|秘密|next_step|verification/);
});
test('screen gathers only current labels inside groups, list filters and actions',async()=>{
  const f=fixture(),x=await f.run('screen'),a=x.settings[0].guide;
  assert.equal(x.settings.length,2);assert.equal(a.description,'検査後に出荷');
  assert.deepEqual(a.labels,[{at:'form/inspection/1/1',text:'一覧にない場合は確定'}]);
  assert.deepEqual(a.views,[['検査待ち','status in ("未検査")']]);assert.deepEqual(a.actions,['追加検査']);
  assert.doesNotMatch(JSON.stringify(x),/private_formula|検証時の結論|秘密|<i>|開始可/);
  f.hooks.before=p=>p==='app/actions'?{revision:'15'}:null;
  await assert.rejects(f.run('screen'),/情報不足/);
});
test('each expression includes only its readers, no approval generation',()=>{
  for(const mode of ['locate','screen','check']){
    const src=cycleExpression(mode,host,...ids);
    assert.equal(src.includes('function checkCycle('),mode==='check');
    assert.equal(src.includes('function readScreen('),mode==='screen');
    assert.doesNotMatch(src,/launch_note|launch_by|human_question|review_note|request_body/);
  }
});
test('host, hash and ids are checked before reading and the tab is checked after every GET',async()=>{
  for(const bad of ['x','example.cybozu.com/path','https://example.cybozu.com'])assert.throws(()=>cycleExpression('check',bad,...ids));
  assert.throws(()=>cycleExpression('check',host,'7','101','101','103','4'));
  assert.throws(()=>cycleExpression('write',host,...ids));assert.throws(()=>cycleExpression('check',host,...ids,'extra'));
  const f=fixture();f.location.hash='#/space/77';await assert.rejects(f.run(),/スペース/);assert.equal(f.calls.length,0);
  f.location.hash='#/space/7';f.hooks.before=()=>{f.location.origin='https://other.cybozu.com'};
  await assert.rejects(f.run(),/スペース/);assert.equal(f.calls.length,1);
});
test('guest space, wrong management name and unverified cross-space targets stop',async()=>{
  const f=fixture();f.hooks.before=p=>p==='space'?{id:'7',isGuest:true}:null;await assert.rejects(f.run(),/スペース/);
  f.hooks.before=(p,b)=>p==='app'&&b.id==='101'?{appId:'101',name:'別の管理',spaceId:'7'}:null;await assert.rejects(f.run(),/名称/);
  f.hooks.before=(p,b)=>p==='app'&&b.id==='202'?{appId:'202',name:'別のアプリ',spaceId:'17'}:null;
  await assert.rejects(f.run(),/所属/);
});
test('refuse partial joins, hidden fields, malformed secondary links and duplicate or management app ids',async()=>{
  const f=fixture();f.other.kintone_id='103';await assert.rejects(f.run(),/混同/);
  f.other.kintone_id='201';await assert.rejects(f.run(),/重複/);
  f.other.kintone_id='202';delete f.other.also_biz;await assert.rejects(f.run(),/非表示/);
  f.other.also_biz=[];f.main.app_key='A-2';await assert.rejects(f.run(),/固定ID/);
  f.c.also_apps=[table({relation_note:'ID欠落'})];await assert.rejects(f.run(),/副対象/);
});
test('mixed settings revisions and edits during history lookup stop the read',async()=>{
  const f=fixture();f.hooks.before=p=>p==='app/views'?{revision:'7'}:null;await assert.rejects(f.run('screen'),/設定/);
  f.hooks.before=(p,b)=>{if(p==='records'&&b.app==='103')f.main.$revision='5'};await assert.rejects(f.run(),/読取中/);
  f.hooks.before=(p,b)=>{if(p==='records'&&b.app==='103')f.version['202']='5'};await assert.rejects(f.run(),/設定変更/);
});
test('check provides references and versions only, with no permission inferred from an empty list',async()=>{
  const f=fixture(),r=await f.run();
  assert.deepEqual(Object.keys(r).sort(),['confirmations','mode','notice','parentKey','related','settings','targets','warnings']);
  assert.equal(r.confirmations,null);
  assert.deepEqual(r.settings.map(x=>[x.app,x.revision]),[['201','15'],['202','4']]);
  const settings=f.calls.filter(x=>x.path.startsWith('app/'));
  assert.deepEqual(settings.map(x=>x.body.app),['201','202','201','202']);
  assert.ok(settings.every(x=>x.path==='app/form/fields'));
  assert.deepEqual(r.targets.at(-1),{app:'103',id:'4',key:'C-4',revision:'3',url:'https://example.cybozu.com/k/103/show#record=4'});
  assert.deepEqual(r.related,[]);assert.deepEqual(r.warnings,[]);
  assert.match(r.notice,/検索漏れ/);assert.match(r.notice,/許可は判定しない/);
  assert.doesNotMatch(JSON.stringify(r),/秘密|非公開|本人の発言|検証時の結論|user_only|private_formula|開始可/);
});
test('確認事項は指定対応の件数だけ。回答の本文と確認先は照会結果に出さない',async()=>{
  const f=fixture();
  f.c.confirmation_items=[table({confirm_question:'社外秘',confirm_to:'管理者名',confirm_result:'返答の原文',confirm_due:null,desk_ref:'',confirm_state:'確認済'})];
  const r=await f.run();
  assert.deepEqual(r.confirmations,{total:1,done:1,open:0,invalid:0,overdue:null});
  assert.doesNotMatch(JSON.stringify(r),/社外秘|管理者名|返答の原文/);
});
test('current and secondary stops, holds, unimplemented proposals and unrelated changes stay distinct',async()=>{
  const f=fixture(),unrelated={main_app:'A-9',main_biz:'B-9'};
  f.c.readiness='開始不可';
  f.rows['103'].push(change(5,{...unrelated,also_apps:[table({also_app_id:'A-2'})],review_state:'要修正'}),
    change(6,{...unrelated,main_biz:'B-2',change_state:'保留'}),change(7,{...unrelated,main_app:'A-2',readiness:'確認待ち'}),
    change(8,{readiness:'未判定',change_state:'検討中'}),change(9,{readiness:'未判定',change_state:'見送り'}),
    change(10,{...unrelated,readiness:'開始不可'}));
  const r=await f.run();
  assert.deepEqual(r.related.map(x=>x.id),['4','5','6','7']);
  assert.deepEqual(r.related.map(x=>x.reason),['停止・要修正','停止・要修正','保留・確認待ち','保留・確認待ち']);
  assert.ok(r.related.every(x=>x.revision==='3'&&x.url.endsWith('record='+x.id)));
});
test('at the 500-record boundary, flag possible gaps even if total count matches',async()=>{
  const f=fixture();
  for(let n=5;n<=503;n++)f.rows['103'].push(change(n));
  const r=await f.run();assert.match(r.warnings.join(),/500/);
});
test('missing, incomplete or hidden history stays unresolved and does not conceal a visible stop',async()=>{
  const f=fixture();f.c.readiness='開始不可';
  f.hooks.before=(p,b)=>p==='records'&&b.app==='103'?{records:[wrap(change(5,{review_state:null}))],totalCount:'2'}:null;
  const r=await f.run();assert.match(r.warnings.join(),/件数/);assert.match(r.warnings.join(),/閲覧権限/);
  assert.match(r.warnings.join(),/検索結果にない/);assert.deepEqual(r.related.map(x=>x.reason),['停止・要修正']);
  f.hooks.before=(p,b)=>p==='records'&&b.app==='103'?{}:null;
  const x=await f.run();assert.ok(x.warnings.length);assert.equal(x.related[0].reason,'停止・要修正');
});
test('a missing history status or revision still surfaces known stops with an explicit warning',async()=>{
  const f=fixture();f.c.readiness='開始不可';
  f.hooks.before=(p,b)=>p==='records'&&b.app==='103'?{totalCount:'2',records:[
    wrap(change(4,{readiness:null})),wrap(change(5,{$revision:null,review_state:'要修正'}))
  ]}:null;
  const r=await f.run();
  assert.match(r.warnings.join(),/状態/);assert.match(r.warnings.join(),/版/);
  assert.deepEqual(r.related.map(x=>[x.id,x.revision,x.reason]),[['4','3','停止・要修正'],['5',null,'停止・要修正']]);
});

test('未実装の相談や作業の確認待ちは保留としない。運用の停止・保留・要修正は検討中でも見落とさない',async()=>{
  const f=fixture();
  const proposal={readiness:'未判定',review_state:'未確認',change_state:'検討中',decision_route:'再判断'};
  f.rows['103'].push(change(5,proposal),change(6,{...proposal,change_state:'未着手'}),
    change(7,{...proposal,change_state:'確認待ち'}));
  const before=await f.run();
  assert.deepEqual(before.related,[]);assert.deepEqual(before.warnings,[]);
  f.rows['103'].push(change(8,{...proposal,readiness:'開始不可'}),
    change(9,{...proposal,review_state:'要修正'}),change(10,{...proposal,readiness:'確認待ち'}),
    change(11,{...proposal,change_state:'保留'}));
  assert.deepEqual((await f.run()).related.map(x=>[x.id,x.reason]),[
    ['8','停止・要修正'],['9','停止・要修正'],['10','保留・確認待ち'],['11','保留・確認待ち']]);
});

test('共用先の一部停止と副対象の停止・再開をすべて示す。予定も自動許可しない',async()=>{
  const f=fixture(),other={main_app:'A-9',main_biz:'B-9',change_type:'運用変更'};
  const sub={...other,also_apps:[table({also_app_id:'A-2'})]};
  f.rows['103'].push(change(5,{...other,main_biz:'B-2',readiness:'一部停止',effective_on:'2027-01-01'}),
    change(6,{...sub,readiness:'停止',effective_on:'2027-01-02'}),
    change(7,{...sub,readiness:'開始可',effective_on:'2027-02-01'}),
    change(8,{...sub,readiness:'未判定',change_state:'検討中'}),
    change(9,{...other,readiness:'停止'}));
  const r=await f.run();
  assert.deepEqual(r.related.map(x=>[x.id,x.reason,x.effectiveOn]),[
    ['5','一部停止','2027-01-01'],['6','停止','2027-01-02'],['7','運用変更・再開範囲を確認','2027-02-01']]);
  assert.deepEqual(r.warnings,[]);
  assert.doesNotMatch(JSON.stringify(r),/本人の発言|秘密|開始可/);
});
test('停止は適用日不明でも参照先を返し、判断の確認を促す',async()=>{
  const f=fixture();f.c.readiness='停止';
  const r=await f.run();assert.equal(r.related[0].reason,'停止');
  assert.match(r.warnings.join(),/適用日/);
});

test('別々の通常スペースにある主・副対象へ台帳から到達し、関連履歴は管理先で確認',async()=>{
  for(const mode of ['locate','screen','check']){
    const f=fixture();
    f.hooks.before=(p,b)=>{
      if(p==='space')return {id:b.id,isGuest:false};
      if(p==='app'&&['201','202'].includes(b.id))return {appId:b.id,name:names[b.id],spaceId:b.id==='201'?'9':'17'};
    };
    f.rows['103'].push(change(5,{readiness:'一部停止',effective_on:'2026-12-24'}));
    const r=await f.run(mode);
    assert.deepEqual(r.settings.map(x=>[x.app,x.space,x.key]),[['201','9','A-1'],['202','17','A-2']]);
    assert.equal(r.settings[1].target,host+':202:7:101:102:103:2:3:17');
    if(mode==='screen')assert.equal(r.settings[1].guide.fields[0][1],'種類');
    if(mode==='check')assert.equal(r.related[0].reason,'一部停止');
    assert.ok(!f.calls.some(x=>x.path==='apps'||(x.path.startsWith('record')&&Number(x.body.app)>103)));
  }
});
test('管理先の分散・所属なし・ゲスト・閲覧不可・名称相違は設定を読み進めない',async()=>{
  for(const bad of ['management','none','guest','denied','name']){
    const f=fixture();
    f.hooks.before=(p,b)=>{
      if(p==='app'&&b.id==='102'&&bad==='management')return {appId:'102',name:'アプリ管理',spaceId:'17'};
      if(p==='app'&&b.id==='201')return {appId:'201',name:bad==='name'?'別名':names['201'],spaceId:bad==='none'?null:'17'};
      if(p==='space'&&b.id==='17'){
        if(bad==='denied')throw {code:'GAIA_NO01',message:'secret'};
        return {id:'17',isGuest:bad==='guest'};
      }
    };
    await assert.rejects(f.run('screen'),/所属|権限|名称/);
    assert.ok(!f.calls.some(x=>x.path.startsWith('app/')));
  }
});

test('主対象と副対象の設定版を別々に照合し、停止の根拠も残す',async()=>{
  const f=fixture();
  const {createHash}=await import('node:crypto');
  for(const [row,app,revision] of [[f.main,'201','15'],[f.other,'202','3']]){
    const body={app,change:'1',format:1,items:[['field','a'.repeat(64),'b'.repeat(64)],
      ['layout','c'.repeat(64),'d'.repeat(64)]],key:row.app_key,revision,space:'7'};
    row.settings_baseline=JSON.stringify({...body,checksum:createHash('sha256').update(JSON.stringify(body)).digest('hex')});
  }
  f.rows['103'].push(change(6,{readiness:'一部停止',effective_on:'2026-12-24'}));
  const r=await f.run();
  assert.equal(r.settings[0].comparison.state,'sameVersion');
  assert.equal(r.settings[1].comparison.state,'versionChanged');
  assert.match(r.warnings.join(),/202 設定版 3→4/);
  assert.equal(r.related[0].reason,'一部停止');
  f.other.settings_baseline=f.other.settings_baseline.replace('"revision":"3"','"revision":"4"');
  assert.equal((await f.run()).settings[1].comparison.state,'invalid');
});
