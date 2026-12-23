// Offline draft for new business apps, or a loss check on two existing layouts.
// No API calls. The returned draft is not a PUT request.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const profiles=JSON.parse(readFileSync(new URL('../assets/layouts.json',import.meta.url),'utf8'));
const types=new Set(('SINGLE_LINE_TEXT MULTI_LINE_TEXT RICH_TEXT NUMBER CALC TIME DATE DATETIME MULTI_SELECT DROP_DOWN RADIO_BUTTON CHECK_BOX FILE USER_SELECT LINK RECORD_NUMBER CREATOR CREATED_TIME MODIFIER UPDATED_TIME ORGANIZATION_SELECT GROUP_SELECT REFERENCE_TABLE').split(' '));
const fixed=new Set(['ORGANIZATION_SELECT','GROUP_SELECT','REFERENCE_TABLE']);
const wide=new Set(['RICH_TEXT','MULTI_LINE_TEXT','REFERENCE_TABLE']);
const row=(...fields)=>({type:'ROW',fields});
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const key=x=>typeof x==='string'&&x.trim().length>0;
function check(ok,message){if(!ok)throw Error(message)}
function only(obj,keys){check(object(obj)&&Object.keys(obj).every(k=>keys.includes(k)),'未対応の指定があります')}
function text(s,max){
 check(key(s)&&[...s].length<=max&&!/[\r\n]/.test(s),'見出し・案内を短い1行にしてください');
 return s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}
function heading(n,title){
 const width=Math.min(550,104+18*[...title].length);
 const label='<div><span style="background-color: #cfe3f8;"><font color="#175d9b" size="3"><b> '+String(n).padStart(2,'0')+' </b></font></span>&nbsp;&nbsp;<font color="#163e66" size="4"><b>'+text(title,24)+'</b></font></div>';
 return row({type:'LABEL',label,size:{width:String(width)}},{type:'HR',size:{width:String(920-width)}});
}
function part(code,f,width){
 check(key(code)&&object(f)&&types.has(f.type)&&(f.code===undefined||f.code===code),'フィールドの種類・コードを確認してください');
 const result={type:f.type,code};
 if(width&&!fixed.has(f.type)){
   result.size={width:String(width)};
   if(wide.has(f.type))result.size.innerHeight='90';
 }
 return result;
}
function inspect(layout){
 const fields=new Map(),ids=new Map(),labels=new Map(),tables=new Map();
 function register(code,type,parent,closed){
   check(key(code)&&!fields.has(code),'項目コードの欠落または重複');
   fields.set(code,{type,parent,closed});
 }
 function walk(rows,inGroup=false){
   check(Array.isArray(rows)&&rows.length>0,'空のレイアウトです');
   for(const r of rows){
     check(['GROUP','SUBTABLE','ROW'].includes(r.type),'行の種類が不明です');
     if(r.type!=='ROW'){
       check(!inGroup,'グループ内のテーブル・グループを確認してください');
       register(r.code,r.type,null,false);
       if(r.type==='GROUP'){walk(r.layout,true);continue}
     }
     check(Array.isArray(r.fields)&&r.fields.length,'空の行があります');
     const tab=r.type==='SUBTABLE';
     if(tab)tables.set(r.code,JSON.stringify(r.fields.map(f=>f.code)));
     for(const f of r.fields){
       if(['HR','LABEL','SPACER'].includes(f.type)){
         check(!tab,'テーブルに装飾行があります');
         if(f.elementId){
           check(!ids.has(f.elementId),'要素IDの重複');
           ids.set(f.elementId,f.type);
         }
         if(f.type==='LABEL'&&f.label)labels.set(f.label,(labels.get(f.label)||0)+1);
       }else{
         check(types.has(f.type),'未対応の項目形式');
         register(f.code,f.type,tab?r.code:null,inGroup);
       }
     }
   }
 }
 walk(layout);
 return {fields,ids,labels,tables};
}
function visible(keys,fields){
 check(Array.isArray(keys)&&keys.every(k=>fields.has(k)&&!fields.get(k).closed&&fields.get(k).type!=='GROUP'),'常時表示すべき項目を確認してください');
}
export function compare(input){
 only(input,['mode','before','after','visible']);
 const a=inspect(input.before),b=inspect(input.after);
 check(a.fields.size===b.fields.size,'項目総数に差があります');
 for(const [k,f] of a.fields){
   const target=b.fields.get(k);
   check(target&&target.type===f.type&&target.parent===f.parent,'項目の欠落・種類変更・テーブル変更');
 }
 for(const [k,v] of a.tables)check(b.tables.get(k)===v,'テーブル列の順序が変わっています');
 for(const [k,v] of a.ids)check(b.ids.get(k)===v,'既存の要素IDが失われています');
 for(const [k,count] of a.labels)check((b.labels.get(k)||0)>=count,'既存ラベルの差分を確認してください');
 visible(input.visible??[],b.fields);
 return {count:b.fields.size,manualReview:true};
}
export function propose(input){
 only(input,['mode','profile','properties','sections','titles','beforeRow','visible','system']);
 const {profile,properties,sections,titles={},beforeRow={},visible:important=[],system=[]}=input;
 check(input.mode==='new'&&Object.hasOwn(profiles,profile),'新規業務アプリの用途を指定してください');
 const template=profiles[profile],roles=Object.keys(template.sections);
 only(sections,roles);only(titles,Object.keys(sections));
 check(object(properties)&&object(beforeRow)&&Array.isArray(system),'項目または案内の入力形式を確認してください');
 const layout=[],addProperties={},seen=new Set(),usedNotes=new Set();
 const gap=()=>row({type:'SPACER',size:{width:'920',height:'8'}});
 const get=code=>{
   check(key(code)&&Object.hasOwn(properties,code)&&!seen.has(code),'項目が未定義または重複しています');
   seen.add(code);const f=properties[code];
   check(object(f)&&(!Object.hasOwn(f,'code')||f.code===code),'項目定義が一致しません');
   return f;
 };
 let n=0;
 for(const role of roles){
   if(!Object.hasOwn(sections,role))continue;
   const rows=sections[role];
   check(Array.isArray(rows)&&rows.length,'使わない段落は省略してください');
   if(n)layout.push(gap());
   layout.push(heading(++n,titles[role]??template.sections[role]));
   for(const codes of rows){
     check(Array.isArray(codes)&&codes.length>=1&&codes.length<=3,'1行の項目数を確認してください');
     const defs=codes.map(get);
     if(Object.hasOwn(beforeRow,codes[0])){
       const hint=text(beforeRow[codes[0]],80);
       layout.push(row({type:'LABEL',label:'<div><font color="#455565" size="2">'+hint+'</font></div>',size:{width:'920'}}));
       usedNotes.add(codes[0]);
     }
     if(defs.some(f=>f.type==='SUBTABLE'||wide.has(f.type)))check(codes.length===1,'長文・テーブル・関連一覧は単独行にしてください');
     if(defs[0].type==='SUBTABLE'){
       const columns=defs[0].fields;
       check(object(columns)&&Object.keys(columns).length,'テーブルの列がありません');
       layout.push({type:'SUBTABLE',code:codes[0],fields:Object.entries(columns).map(([k,f])=>part(k,f))});
     }else{
       layout.push(row(...defs.map((f,i)=>part(codes[i],f,Math.floor(920/codes.length)))));
     }
   }
 }
 check(n>0&&Object.hasOwn(sections,'identity'),'基本情報の段落が必要です');
 check(Object.keys(beforeRow).every(k=>usedNotes.has(k)),'案内の対象は各行の先頭項目です');
 if(system.length){
   const group='system_fields';
   check(!Object.hasOwn(properties,group),'システム管理項目のコードが重複しています');
   const inner=system.map(k=>{
     const f=get(k);
     check(!f.required&&!f.lookup&&['CALC','NUMBER','SINGLE_LINE_TEXT','MULTI_LINE_TEXT'].includes(f.type),'入力・確認が必要な項目は表に残してください');
     return row(part(k,f,920));
   });
   addProperties[group]={type:'GROUP',code:group,label:'システム管理項目',openGroup:false};
   layout.push(gap(),{type:'GROUP',code:group,layout:inner});
 }
 check(Object.keys(properties).every(k=>seen.has(k)),'配置されていない項目があります');
 const index=inspect(layout);visible(important,index.fields);
 return {profile,addProperties,layout,viewIdeas:template.views,manualReview:true};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
   const input=JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,''));
   const result=input.mode==='compare'?compare(input):propose(input);
   console.log(JSON.stringify(result,null,2));
 }catch(e){
   console.error(e instanceof SyntaxError||e instanceof TypeError?'入力形式を確認してください':e.message);
   process.exitCode=2;
 }
}
