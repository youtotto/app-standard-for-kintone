import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {cycleExpression} from '../kintone-chat-agent/scripts/cycle.mjs';
import {baselineExpression} from '../kintone-chat-agent/scripts/baseline.mjs';
import {handoff} from '../kintone-chat-agent/scripts/handoff.mjs';

const args=['example.cybozu.com','7','101','102','103','1'];
const host=args[0];
function mock(){
  const f={revision:'14',space:'59',puts:[],app:{$id:'1',$revision:'5',app_key:'A-1',app_name:'貸出',kintone_id:'201',settings_baseline:''},
    entry:{$id:'2',$revision:'3',change_state:'完了',change_type:'検証',fit_state:'充足',docs_state:'更新済み',follow_state:'対象外',
      review_state:'未確認',risk_level:'★2',decision_route:'継承',change_detail:'現行の確認',verification:'T1 照合済み',main_app:'A-1',also_apps:[]},
    properties:{id:{code:'id',type:'SINGLE_LINE_TEXT',expression:'private_formula'}},
    views:{貸出中:{fields:['id','user'],filterCond:'private_filter'}},
    layout:[{type:'ROW',fields:[{type:'LABEL',label:'private_label'}]}],actions:{返却:{destApp:{app:'99'}}}};
  f.extra={
    'app/status':{enable:false,states:null,actions:null},
    'app/acl':{rights:[]},'record/acl':{rights:[]},'field/acl':{rights:[]},
    'app/notifications/general':{notifications:[],notifyToCommenter:false},
    'app/notifications/perRecord':{notifications:[]},'app/notifications/reminder':{notifications:[],timezone:'Asia/Tokyo'},
    'app/customize':{scope:'NONE',desktop:{js:[],css:[]},mobile:{js:[],css:[]}},
    'app/plugins':{plugins:[]}
  };
  const names={'101':'業務管理','102':'アプリ管理','103':'開発・改善管理','201':'貸出'};
  const ctx={location:{origin:'https://'+host,pathname:'/k/',hash:'#/space/7'},crypto,TextEncoder,kintone:{api:async(url,method,b)=>{
    const path=url.slice(6,-5);
    if(method==='PUT'){
      assert.equal(path,'record');assert.equal(b.app,'102');assert.equal(b.id,'1');
      assert.equal(b.revision,f.app.$revision);
      assert.deepEqual(Object.keys(b.record),['settings_baseline']);
      f.puts.push(b);f.app.settings_baseline=b.record.settings_baseline.value;
      f.app.$revision=String(+f.app.$revision+1);
      if(f.lost)throw {message:'private_response'};
      if(f.after)f.after();
      return {revision:f.app.$revision};
    }
    assert.equal(method,'GET');const override=f.hook?.(path,b);if(override)return override;
    if(path==='space')return {id:b.id,isGuest:false};
    if(path==='app')return {appId:b.id,spaceId:b.id==='201'?f.space:'7',name:names[b.id]};
    if(path==='records'){
      assert.ok(['102','103'].includes(b.app));
      const row=b.app==='102'?f.app:f.entry;
      assert.equal(b.query,'$id = '+row.$id+' limit 2');
      return {records:[Object.fromEntries(b.fields.filter(k=>k in row).map(k=>[k,{value:row[k]}]))]};
    }
    assert.equal(b.app,'201');
    if(path in f.extra)return {revision:f.revision,...structuredClone(f.extra[path])};
    const key={'app/form/fields':'properties','app/views':'views','app/form/layout':'layout','app/actions':'actions'}[path];
    assert.ok(key,path);return {revision:f.revision,[key]:structuredClone(f[key])};
  }}};
  const run=async code=>JSON.parse(JSON.stringify(await vm.runInNewContext(code,ctx)));
  f.page=ctx;
  f.lookup=()=>run(cycleExpression('app',...args));
  f.read=async()=>{const r=await f.lookup();return {...r.settings[0],checkId:r.checkId}};
  f.save=async checkId=>run(baselineExpression(...args,checkId,f.entry.$id,f.entry.$revision));
  f.init=async()=>{const a=await f.read();assert.equal(a.comparison.state,'empty');f.entry.verification+=a.comparison.evidence;assert.ok((await f.save(a.checkId)).saved);};
  return f;
}

test('別スペースの初回照合、確認後の限定保存、一覧の追加を検知し再照合。設定値や個人情報を複写しない',async()=>{
  const f=mock();await f.init();assert.equal(f.puts.length,1);
  assert.doesNotMatch(f.app.settings_baseline,/private|貸出中|返却/);
  const b=await f.read();assert.equal(b.comparison.state,'matched');assert.equal(b.comparison.review,false);
  f.views.未返却一覧={fields:['user'],filterCond:'private_filter'};f.revision='15';
  const a=await f.read();
  assert.deepEqual(a.comparison.diff,[{kind:'view',op:'added',name:'未返却一覧'}]);
  assert.equal(a.comparison.previous,'14');assert.equal(a.revision,'15');
  assert.equal(a.comparison.review,true);assert.doesNotMatch(JSON.stringify(a),/private/);
  assert.equal(f.puts.length,1);
  await assert.rejects(f.save(a.checkId),/使い回し/);
  f.entry.$id='3';f.entry.change_type='改修';f.entry.change_detail='未返却一覧を追加';f.entry.verification='2件'+a.comparison.evidence;
  await f.save(a.checkId);
  const final=await f.read();assert.equal(final.comparison.state,'matched');assert.equal(final.comparison.change,'3');
  assert.equal(f.puts.length,2);
});
test('順不同のキーを無視し、列順・項目・配置・削除を検出。削除済み名称を推測しない',async()=>{
  const f=mock();await f.init();f.views.貸出中={filterCond:'private_filter',fields:['id','user']};
  assert.equal((await f.read()).comparison.state,'matched');
  f.views.貸出中.fields.reverse();f.properties.id.required=true;delete f.actions.返却;f.layout=[];
  const c=(await f.read()).comparison;
  assert.equal(c.state,'different');assert.deepEqual(c.diff,[
    {kind:'field',op:'changed',name:'id'},{kind:'view',op:'changed',name:'貸出中'},
    {kind:'layout',op:'changed',name:'layout'},{kind:'action',op:'removed',count:1}]);
});
test('設定版だけ変わった場合は軽微と断定しない。引き継ぎで設定版14→15を明示し、元の判断は維持',async()=>{
  const f=mock();await f.init();f.revision='15';
  const a=await f.read();assert.equal(a.comparison.state,'versionOnly');assert.equal(a.comparison.review,true);
  const decision={change_key:'C1',readiness:'開始可',launch_note:'本人のみ',launch_on:'2026-12-01',launch_by:['本人']};
  for(const [source,settings] of [[f.app,[{app:'201',revision:'15'}]],[{...f.app,settings_baseline:undefined},[a]]]){
    const row=JSON.parse(JSON.stringify(source));
    const out=handoff('compact',{rows:[row,decision],settings});
    assert.match(out.rows[0].check_original.join(),/14→15/);assert.equal(out.rows[1].readiness,'開始可');
    assert.doesNotMatch(JSON.stringify(out),/settings_baseline|checksum|receipt|private/);
    assert.deepEqual(handoff('compact',out),out);
  }
});
test('欄なし・破損・別アプリ・所属変更は基準を上書きしない',async()=>{
  for(const kind of ['missing','broken','checksum','foreign','moved']){
    const f=mock();await f.init();const r=JSON.parse(f.app.settings_baseline);
    if(kind==='missing')delete f.app.settings_baseline;
    if(kind==='broken')f.app.settings_baseline='{';
    if(kind==='checksum'){r.revision='99';f.app.settings_baseline=JSON.stringify(r);}
    if(kind==='foreign'){r.app='333';f.app.settings_baseline=JSON.stringify(r);}
    if(kind==='moved')f.space='20';
    const c=(await f.read()).comparison;assert.equal(c.review,true);assert.ok(!c.receipt);
    await assert.rejects(f.save('check-aaaaaaaa'));assert.equal(f.puts.length,1);
  }
});
test('台帳の再編集、設定変更、途中の権限不足、完了前、相談だけ、別の対象、試験欄なしで更新しない',async()=>{
  for(const mutate of [f=>f.app.$revision='7',f=>f.revision='15',f=>f.entry.change_state='対応中',
    f=>f.entry.change_type='相談',f=>f.entry.main_app='A-2',f=>f.entry.verification='',
    f=>f.hook=p=>p==='app/views'?{views:{},revision:'17'}:null,
    f=>f.hook=p=>{if(p==='app/actions')throw {code:'GAIA_NO01',message:'private'}}]){
    const f=mock(),a=await f.read();f.entry.verification+=a.comparison.evidence;mutate(f);
    await assert.rejects(f.save(a.checkId));assert.equal(f.puts.length,0);
  }
});
test('応答不明、保存中の設定変更、保存値不一致で自動再送しない',async()=>{
  for(const mutate of [f=>f.lost=true,f=>f.after=()=>f.revision='15',f=>f.after=()=>f.app.settings_baseline='']){
    const f=mock(),a=await f.read();f.entry.verification+=a.comparison.evidence;mutate(f);
    await assert.rejects(f.save(a.checkId),/再送せず/);assert.equal(f.puts.length,1);
  }
});
test('通常照会に書き込み処理が混入しない。保存は正しい引数のときだけ生成',()=>{
  for(const mode of ['app','locate','check','screen'])assert.doesNotMatch(cycleExpression(mode,...args),/['"](PUT|POST|DELETE)['"]/);
  assert.throws(()=>baselineExpression(...args,'bad','2','3'));
});

test('原因不明の設定14→15を過去の調査や別版の試験で解消できない',async()=>{
  const f=mock();await f.init();f.revision='15';const {comparison:c,checkId}=await f.read();
  assert.equal(c.state,'versionOnly');
  f.entry.$id='1';f.entry.change_type='調査';
  await assert.rejects(f.save(checkId),/使い回し/);
  f.entry.$id='3';await assert.rejects(f.save(checkId),/差分/);
  for(const wrong of [c.evidence,c.evidence+'実測'+c.evidence,'実測'+c.evidence.replace('201','204'),
    '実測'+c.evidence.replace('15','16'),'実測'+c.evidence.replace('比較13種に差分なし','一覧追加1件')]){
    f.entry.verification=wrong;
    await assert.rejects(f.save(checkId),/差分/);
  }
  assert.equal(f.puts.length,1);assert.equal((await f.read()).comparison.state,'versionOnly');
});
test('壊れた比較データは引き継ぎで一致扱いしない。元の記録・設定は出力しない',async()=>{
  const f=mock();await f.init();const r=JSON.parse(f.app.settings_baseline);r.revision='15';
  const out=handoff('compact',{rows:[{...f.app,settings_baseline:JSON.stringify(r)}],settings:[{app:'201',revision:'15'}]});
  assert.ok(out.rows[0].check_original);assert.equal(out.settings[0].review,true);
  assert.ok(!JSON.stringify(out).includes(r.checksum));
});
test('差分を記録する前に別の変更が入った場合は同じ件数でも保存しない',async()=>{
  const f=mock();await f.init();f.revision='15';f.entry.$id='3';f.views.未返却={fields:['id']};
  const a=await f.read();f.entry.verification='確認済み'+a.comparison.evidence;
  f.views.未返却.fields=['id','user'];
  await assert.rejects(f.save(a.checkId),/照合結果/);
  assert.equal(f.puts.length,1);
});

test('浅い結果に一覧名と検証用の一行を返し、照合値や実設定は返さない',async()=>{
  const f=mock();await f.init();f.revision='15';f.views.取消の確認={fields:['id']};
  const a=await f.lookup();
  assert.equal(a.state,'different');assert.equal(a.review,true);
  assert.deepEqual(a.differences,['一覧追加 取消の確認']);
  assert.equal(a.evidence,'【App ID 201／設定版14→15／一覧追加1件】');
  assert.match(a.checkId,/^check-[a-f0-9]{8}$/);
  assert.doesNotMatch(JSON.stringify(a),/receipt|fingerprint|[a-f0-9]{64}|private_/);
  assert.throws(()=>baselineExpression(...args,'0'.repeat(64),'3','1'));
});
test('別のタブ・再照合・時間超過後に以前の番号で保存不可',async()=>{
  const f=mock(),g=mock(),a=await f.lookup();
  f.entry.verification+=a.evidence;g.entry.verification+=a.evidence;
  await assert.rejects(g.save(a.checkId),/再照合/);
  const b=await f.lookup();
  await assert.rejects(f.save(a.checkId),/再照合/);
  f.page.Date={now:()=>Date.now()+16*60*1000};
  await assert.rejects(f.save(b.checkId),/再照合/);
  assert.equal(g.puts.length+f.puts.length,0);
});
test('書き込みの応答を失っても同じ番号は再使用できない',async()=>{
  const f=mock(),a=await f.lookup();f.entry.verification+=a.evidence;f.lost=true;
  await assert.rejects(f.save(a.checkId),/再送せず/);
  await assert.rejects(f.save(a.checkId),/再照合/);
  assert.equal(f.puts.length,1);
});
test('比較基準の保存処理はトークン取得、直接通信、永続保存を使わない',()=>{
  for(const expr of [cycleExpression('app',...args),baselineExpression(...args,'check-abcde012','3','1')])
    assert.doesNotMatch(expr,/getRequestToken|__REQUEST_TOKEN__|fetch\s*\(|XMLHttpRequest|localStorage|sessionStorage|document\.cookie/);
});
test('照合に失敗した後は直前の照合番号を流用できない',async()=>{
  const f=mock(),a=await f.lookup();f.entry.verification+=a.evidence;
  f.hook=p=>{if(p==='app/views')throw {code:'GAIA_NO01'}};
  const result=await f.lookup();assert.equal(result.state,'incomplete');assert.ok(!result.checkId);f.hook=null;
  await assert.rejects(f.save(a.checkId),/再照合/);assert.equal(f.puts.length,0);
});

function approval(f){
  for(const code of ['申請理由','承認者','承認日']){
    f.properties[code]={code,type:code==='承認者'?'USER_SELECT':code==='承認日'?'DATE':'MULTI_LINE_TEXT',required:code==='申請理由'};
    f.layout.push({type:'ROW',fields:[{code}]});
  }
  f.extra['app/status']={enable:true,states:{
    下書き:{},承認待ち:{assignee:{type:'ONE',entities:[{entity:{type:'FIELD_ENTITY',code:'承認者'}}]}},承認済み:{}},
    actions:[{name:'申請',from:'下書き',to:'承認待ち'},{name:'承認',from:'承認待ち',to:'承認済み',filterCond:'private_cond'}]};
  f.revision=String(+f.revision+1);
}
function complete(f,r){
  Object.assign(f.entry,{$id:'3',change_type:'改修',docs_state:'更新済み',follow_state:'確認済み',fit_state:'充足',risk_level:'★4',decision_route:'再判断',
    change_detail:'申請理由・承認者・承認日を同じ画面に配置。承認プロセスを有効化',
    reason:'申請と承認の担当を分けるため',verification:'申請から承認まで操作。担当外の承認は不可。'+r.evidence,
    review_state:'確認済み',review_note:'別チャットで実物と試験結果を確認'});
}
test('項目3個＋フォーム＋承認を1件にまとめる。項目だけ・軽微扱い・未解決では更新しない',async()=>{
  const f=mock();await f.init();approval(f);
  const r=await f.lookup();
  assert.equal(r.state,'different');
  assert.equal(r.differences.length,5);
  assert.match(r.details.join(),/申請理由.*必須/);
  assert.match(r.details.join(),/下書き→承認待ち.*承認待ち→承認済み/);
  assert.deepEqual(r.relatedFields,['承認待ち の作業者欄 承認者']);
  assert.doesNotMatch(JSON.stringify(r),/private_|[a-f0-9]{64}/);
  for(const change of [{change_detail:'申請理由、承認者、承認日を配置'},{change_detail:'承認者、承認日を配置。プロセスも変更'},
    {review_state:'一部確認'},{decision_route:'継承'},{risk_level:'★2'},{docs_state:'更新待ち'},
    {reason:''},{follow_state:'要確認'},{fit_state:'未確認'},{review_note:''}]){
    complete(f,r);Object.assign(f.entry,change);
    await assert.rejects(f.save(r.checkId));assert.equal(f.puts.length,1);
  }
  complete(f,r);await f.save(r.checkId);
  assert.equal(f.puts.length,2);
  assert.doesNotMatch(f.app.settings_baseline,/承認|下書き|申請|private_/);
  const out=await f.lookup();assert.equal(out.state,'matched');assert.equal(out.settings[0].comparison.change,'3');
});
test('件数が同じでも作業者・条件・遷移先の変更を検知。個人や条件は出力しない',async()=>{
  const f=mock();approval(f);await f.init();
  const p=f.extra['app/status'];p.states.承認待ち.assignee.entities[0].entity={type:'USER',code:'private_user'};
  p.actions[1].filterCond='private_new_cond';p.actions[0].to='承認済み';f.revision='16';
  const r=await f.lookup();
  assert.deepEqual(r.differences,['プロセス変更']);
  assert.match(r.details[0],/作業者指定が変更/);assert.match(r.details[0],/承認 の遷移先・条件/);
  assert.match(r.details[0],/下書き→承認済み/);
  assert.doesNotMatch(JSON.stringify(r),/private_/);
});
test('権限3種・通知3種・カスタマイズ・プラグイン。権限変更を★4以下で確定しない',async()=>{
  const f=mock();await f.init();f.revision='15';
  const x=f.extra;
  for(const k of ['app','record','field'])x[k+'/acl'].rights.push({entity:{type:'USER',code:'private_user'}});
  for(const k of ['general','perRecord','reminder'])x['app/notifications/'+k].notifications.push({title:'private_title',targets:[{}]});
  x['app/customize'].scope='ADMIN';x['app/customize'].desktop.js.push({type:'URL',url:'https://private_host/'});
  x['app/customize'].mobile.css.push({type:'FILE',file:{fileKey:'private_file_key'}});
  x['app/plugins'].plugins.push({id:'private_id',name:'private_plugin',enabled:true});
  const r=await f.lookup();assert.equal(r.differences.length,8);
  assert.match(r.details.join(),/ADMIN PC\(JS 1 CSS 0\) モバイル\(JS 0 CSS 1\)/);
  assert.doesNotMatch(JSON.stringify(r),/private_/);
  complete(f,r);f.entry.change_detail=r.reviewAreas.join('、')+'を変更';
  await assert.rejects(f.save(r.checkId),/★5/);
  f.entry.risk_level='★5';await f.save(r.checkId);
  assert.doesNotMatch(f.app.settings_baseline,/private_/);
  x['app/plugins'].plugins[0].name='別言語';
  assert.equal((await f.lookup()).state,'matched');
  x['app/plugins'].plugins[0].enabled=false;
  x['app/acl'].rights[0].entity.code='private_other';
  x['app/customize'].mobile.css[0].file.fileKey='private_replacement';
  x['app/notifications/perRecord'].notifications[0].title='private_change';
  const a=await f.lookup();assert.equal(a.differences.length,4);assert.doesNotMatch(JSON.stringify(a),/private_/);
});
test('読めない種類を削除扱いせず、取得できた差分のみ表示。保存用番号を発行しない',async()=>{
  const f=mock();await f.init();approval(f);
  const old=await f.lookup();complete(f,old);
  f.hook=p=>{if(['app/status','app/actions'].includes(p))throw {code:'GAIA_NO01',message:'private_error'};
    if(p==='record/acl')return {revision:f.revision};};
  const a=await f.lookup();assert.equal(a.state,'incomplete');assert.equal(a.review,true);
  assert.equal(a.missing.length,3);assert.equal(a.checkId,undefined);assert.equal(a.evidence,undefined);
  assert.equal(a.differences.length,4);assert.doesNotMatch(JSON.stringify(a),/削除|private_/);
  f.hook=null;await assert.rejects(f.save(old.checkId));assert.equal(f.puts.length,1);
});
test('旧基準の4種を比較し、追加9種は初回と明示。従来の項目の差も落とさない',async()=>{
  const {hashSettings}=await import('../kintone-chat-agent/scripts/settings.mjs');
  const f=mock();await f.init();const {checksum,...legacy}=JSON.parse(f.app.settings_baseline);
  legacy.format=1;legacy.items=legacy.items.filter(t=>['field','view','action','layout'].includes(t[0])).map(t=>t.slice(0,3));
  f.app.settings_baseline=JSON.stringify({...legacy,checksum:await hashSettings(legacy)});
  const r=await f.lookup();assert.equal(r.state,'expanded');assert.equal(r.review,true);
  assert.deepEqual(r.differences,[]);assert.equal(r.firstInspection.length,9);
  assert.equal(handoff('compact',{rows:[f.app],settings:[{app:'201',revision:'14'}]}).settings[0].review,true);
  approval(f);const b=await f.lookup();assert.equal(b.state,'different');assert.equal(b.differences.length,4);
  assert.match(b.evidence,/追加9種は初回/);assert.doesNotMatch(b.evidence,/プロセス変更/);
  complete(f,b);await assert.rejects(f.save(b.checkId),/未記載/);
  f.entry.change_detail+='。追加範囲も実物と照合';await f.save(b.checkId);
  assert.equal((await f.lookup()).state,'matched');
});
test('版だけの変更で不明を明記した記録は根拠にできない',async()=>{
  const f=mock();await f.init();f.revision='15';const r=await f.lookup();complete(f,r);
  f.entry.reason='版変更理由は不明';f.entry.change_detail='版変更理由を確認中';
  await assert.rejects(f.save(r.checkId),/未解決/);assert.equal(f.puts.length,1);
});
test('上限を超えたら基準を切り詰めず更新を保留',async()=>{
  const f=mock();for(let i=0;i<380;i++)f.properties['x'+i]={type:'NUMBER'};
  const r=await f.lookup();assert.equal(r.state,'incomplete');assert.match(r.missing.join(),/上限/);
  assert.equal(r.checkId,undefined);assert.equal(f.puts.length,0);
});
