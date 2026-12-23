import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expression} from '../kintone-chat-agent/scripts/customize.mjs';

const host='example.cybozu.com', origin='https://'+host;
const expr=(cmd,...args)=>expression(cmd,host,'7','23',...args);
const existing=(n,key)=>({type:'FILE',file:{name:n,fileKey:key,size:'5',contentType:'text/javascript'}});
const external={type:'URL',url:'https://example.org/lib.js?do-not-echo'};
function setup(t){
  const root=mkdtempSync(join(tmpdir(),'customize-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const path=(name,data)=>{const file=join(root,name);writeFileSync(file,data);return file};
  const js=path('work.js','throw Error("not executed"); // 日本語');
  const css=path('例.css','.example {color:navy}');
  const old=path('old.js','const v=4;');
  const init={revision:'4',scope:'ADMIN',desktop:{js:[external,existing('old.js','previewKey')],css:[]},
    mobile:{js:[],css:[existing('base.css','otherKey')]}};
  const f={uploads:[],calls:[],draft:structuredClone(init),live:structuredClone(init),space:'7',
    path,js,css,old,add:'desktop:add:'+js,style:'mobile:add:'+css,replace:'desktop:replace:'+old};
  f.live.desktop.js[1].file.fileKey='liveKey';
  const loc={origin,pathname:'/k/',hash:'#/space/7/thread/1'};
  const env=f.env={location:loc,crypto,FormData,TextEncoder,Blob,atob,setTimeout:fn=>fn(),
    fetch:async(url,opt)=>{
      f.uploads.push({url,opt,file:opt.body.get('file')});
      if(f.onUpload)return f.onUpload();
      return {ok:true,json:async()=>({fileKey:'newKey'+f.uploads.length})};
    },
    kintone:{getRequestToken:()=>'fixture-token',api:async(url,method,body)=>{
      f.calls.push({url,method,body:structuredClone(body)});
      if(method==='GET'){
        if(url==='/k/v1/app.json')return {appId:'23',spaceId:f.space,name:'例'};
        if(url==='/k/v1/app/customize.json')return structuredClone(f.live);
        if(url==='/k/v1/preview/app/customize.json')return structuredClone(f.draft);
        if(url==='/k/v1/preview/app/deploy.json')return {apps:[{app:'23',status:f.status??'SUCCESS'}]};
      }
      if(method==='PUT'&&url==='/k/v1/preview/app/customize.json'){
        if(f.putError)throw f.putError;
        const copy={scope:body.scope,revision:'5',desktop:{},mobile:{}};
        for(const dev of ['desktop','mobile'])for(const kind of ['js','css']){
          copy[dev][kind]=body[dev][kind].map(e=>{
            if(e.type==='URL')return e;
            const key=e.file.fileKey;
            if(!key.startsWith('newKey'))return f.draft[dev][kind].find(x=>x.file?.fileKey===key);
            const file=f.uploads[Number(key.slice(6))-1].file;
            return {type:'FILE',file:{name:file.name,size:String(file.size),fileKey:'savedKey'}};
          });
        }
        f.draft=copy;
        if(f.lost)throw Error('sensitive');
        if(f.corrupt)copy.desktop.js.reverse();
        return {revision:'5'};
      }
      if(method==='POST'&&url==='/k/v1/preview/app/deploy.json'){
        f.live=structuredClone(f.draft);
        if(f.badLive)f.live.desktop.js=[];
        return {};
      }
      throw Error('Unexpected request');
    }}};
  f.run=code=>runInNewContext(code,env);
  f.stage=(...files)=>f.run(expr('stage','4','ADMIN',...files));
  f.deploy=token=>f.run(expr('deploy',token));
  f.writes=()=>f.calls.filter(x=>x.method!=='GET');
  return f;
}

test('inspect is read-only, redacts keys and URL parameters',async t=>{
  const f=setup(t),code=expr('inspect'),r=await f.run(code);
  assert.ok(r.ok);assert.equal(r.live.revision,'4');assert.equal(f.uploads.length+f.writes().length,0);
  assert.doesNotMatch(code,/getRequestToken|__REQUEST_TOKEN__|fetch\(/);
  assert.doesNotMatch(JSON.stringify(r),/fileKey|previewKey|do-not-echo|fixture-token/);
});
test('approved PC JS and mobile CSS preserve order and preview keys; deployment is separate and revision-bound',async t=>{
  const f=setup(t),r=await f.stage(f.add,f.style);
  assert.ok(r.ok,r.reason);assert.equal(f.uploads.length,2);
  for(const {url,opt} of f.uploads){
    assert.equal(url,origin+'/k/v1/file.json');assert.equal(opt.redirect,'error');
    assert.equal(opt.credentials,'same-origin');assert.equal(opt.mode,'same-origin');
    assert.equal(opt.body.get('__REQUEST_TOKEN__'),'fixture-token');
  }
  assert.match(await f.uploads[0].file.text(),/日本語/);assert.equal(f.uploads[1].file.name,'例.css');
  assert.equal(f.writes().length,1);
  const {body}=f.writes()[0];assert.equal(body.app,'23');assert.equal(body.revision,'4');
  assert.deepEqual(body.desktop.js,[external,{type:'FILE',file:{fileKey:'previewKey'}},{type:'FILE',file:{fileKey:'newKey1'}}]);
  assert.equal(body.mobile.css[0].file.fileKey,'otherKey');assert.equal(f.live.revision,'4');
  assert.doesNotMatch(JSON.stringify(r),/fileKey|do-not-echo|fixture-token|newKey|savedKey/);
  const code=expr('deploy',r.receipt);assert.doesNotMatch(code,/getRequestToken|__REQUEST_TOKEN__/);
  const done=await f.run(code);
  assert.ok(done.ok,done.reason);assert.equal(done.live.revision,'5');
  assert.deepEqual(f.writes()[1].body,{apps:[{app:'23',revision:'5'}]});
  assert.equal((await f.deploy(r.receipt)).ok,false);assert.equal(f.writes().length,2);
});
test('replacement keeps position; duplicate and missing target fail before any upload',async t=>{
  const f=setup(t);
  for(const spec of ['desktop:add:'+f.old,'desktop:replace:'+f.js]){
    assert.equal((await f.stage(f.style,spec)).ok,false);
    assert.equal(f.uploads.length,0);
  }
  const r=await f.stage(f.replace);
  assert.ok(r.ok,r.reason);assert.equal(f.draft.desktop.js.length,2);
  assert.equal(f.draft.desktop.js[1].file.name,'old.js');assert.equal(f.draft.desktop.js[1].file.fileKey,'savedKey');
});
test('first use with no existing entries permits explicit scope; different devices use independent uploads',async t=>{
  const f=setup(t);
  for(const c of [f.draft,f.live]){c.scope='NONE';c.desktop.js=[];c.mobile.css=[]}
  const r=await f.run(expr('stage','4','ALL',f.add,'mobile:add:'+f.js,'desktop:add:'+f.css));
  assert.ok(r.ok,r.reason);assert.equal(f.uploads.length,3);assert.equal(f.draft.scope,'ALL');
  assert.notEqual(f.writes()[0].body.desktop.js[0].file.fileKey,f.writes()[0].body.mobile.js[0].file.fileKey);
});
test('invalid input, malformed JS, duplicate entries or unsafe scope do not produce a write expression',t=>{
  const f=setup(t);
  for(const args of [['-1','ADMIN',f.add],['4','NONE',f.add],['4','ADMIN',f.add,f.add],
    ['4','ALL','desktop:add:'+f.path('bad.js','let = ;')],['4','ALL','desktop:add:'+f.path('a.html','<p>')],
    ['4','ALL','desktop:add:'+f.path('empty.css','  ')],['4','ALL','desktop:delete:'+f.js]])
    assert.throws(()=>expr('stage',...args));
  assert.throws(()=>expression('inspect',host+'/x',7,23));assert.throws(()=>expr('deploy','4-5'));
});
test('wrong host, tab, space, revision, pending edits and global scope changes fail closed',async t=>{
  for(const alter of [f=>f.env.location.origin='https://other.cybozu.com',f=>f.env.location.hash='#/space/77',
    f=>f.space='6',f=>f.live.revision='3',f=>f.draft.revision='6',f=>f.draft.mobile.css=[],
    f=>{f.live.scope=f.draft.scope='ALL'},f=>{f.live.scope=f.draft.scope='NONE'},
    f=>{f.live.desktop.js=f.draft.desktop.js=Array(30).fill(external)}]){
    const f=setup(t);alter(f);assert.equal((await f.stage(f.add)).ok,false);
    assert.equal(f.uploads.length+f.writes().length,0);
  }
});
test('payload corruption stops before sending',async t=>{
  const f=setup(t),code=expr('stage','4','ADMIN',f.add).replace(/"sha256":"[a-f0-9]+"/,'"sha256":"invalid"');
  assert.equal((await f.run(code)).ok,false);assert.equal(f.uploads.length,0);
});
test('token and upload failures redact details; no retry or save after uncertain upload',async t=>{
  for(const change of [f=>f.env.kintone.getRequestToken=()=>{throw Error('fixture-token')},
    f=>f.onUpload=()=>{throw Error('fixture-token')},f=>f.onUpload=()=>({ok:false}),
    f=>f.onUpload=()=>({ok:true,json:async()=>({})})]){
    const f=setup(t);change(f);
    const r=await f.stage(f.add);assert.equal(r.ok,false);assert.doesNotMatch(JSON.stringify(r),/fixture-token/);
    assert.equal((await f.stage(f.add)).ok,false);assert.ok(f.uploads.length<=1);assert.equal(f.writes().length,0);
  }
});
test('navigation after upload prevents subsequent sends and writes',async t=>{
  const f=setup(t);f.onUpload=()=>{f.env.location.hash='#/space/8';return {ok:true,json:async()=>({fileKey:'one'})}};
  assert.equal((await f.stage(f.add,f.style)).ok,false);assert.equal(f.uploads.length,1);assert.equal(f.writes().length,0);
});
test('lost PUT response, conflict or invalid read-back never issues a receipt or repeats PUT',async t=>{
  for(const alter of [f=>f.lost=true,f=>f.putError={code:'GAIA_CO02'},f=>f.corrupt=true]){
    const f=setup(t);alter(f);const r=await f.stage(f.add);
    assert.ok(!r.ok&&!r.receipt&&r.writeStarted);assert.doesNotMatch(JSON.stringify(r),/sensitive/);
    assert.equal((await f.stage(f.add)).ok,false);assert.equal(f.writes().length,1);
  }
});
test('changed draft, live revision or receipt blocks deployment',async t=>{
  for(const change of [f=>f.draft.revision='6',f=>f.live.revision='6',f=>f.draft.desktop.js.reverse(),
    f=>f.draft.scope='ALL',f=>f.space='5']){
    const f=setup(t),r=await f.stage(f.add);change(f);
    assert.equal((await f.deploy(r.receipt)).ok,false);assert.equal(f.writes().length,1);
  }
});
test('deployment failure, timeout or wrong live configuration cannot report success',async t=>{
  for(const change of [f=>f.status='FAIL',f=>f.status='PROCESSING',f=>f.badLive=true]){
    const f=setup(t),r=await f.stage(f.add);change(f);
    assert.equal((await f.deploy(r.receipt)).ok,false);assert.equal(f.writes().length,2);
  }
});
