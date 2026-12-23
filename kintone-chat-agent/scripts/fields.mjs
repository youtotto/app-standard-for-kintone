// Resolve a field from the same template used for installation.
import {readFileSync} from 'node:fs';
const plan=JSON.parse(readFileSync(new URL('../assets/plan.json',import.meta.url),'utf8'));
const [target,...codes]=process.argv.slice(2);
const app=plan.find(p=>p.name===target||p.token==='@'+target);
if(!app)throw Error('業務管理 / アプリ管理 / 開発・改善管理 と項目コードを指定');
const fields=new Map();
function collect(items,group=''){
  for(const [code,f] of Object.entries(items)){
    const values=f.options?JSON.stringify(Object.keys(f.options)):f.type;
    const lookup=f.lookup?' → '+f.lookup.relatedKeyField:'';
    fields.set(code,[group+code,f.label,f.required?'必須':'',values+lookup].filter(Boolean).join(' '));
    if(f.fields)collect(f.fields,code+'.');
  }
}
collect(app.properties);
collect(app.refs);
if(codes.some(code=>!fields.has(code)))throw Error('該当する項目コードがありません');
for(const key of codes.length?codes:fields.keys())console.log(fields.get(key));
