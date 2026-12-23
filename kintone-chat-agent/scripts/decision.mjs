// Offline formatter. A separated quote is still a supplied source, not proof of authorship.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export function decisionFields(input){
  const bad=()=>{throw Error('human_question は「開始可｜本人原文の範囲」等。抜粋は原文順に／で区切る。answer は本人原文だけ、ai_note は補足、before は判断前の表示。発言元が不明なら確認。')};
  if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['human_question','answer','ai_note','before'].includes(k)))bad();
  const {human_question,answer,before,ai_note=''}=input;
  if(![human_question,answer,before,ai_note].every(x=>typeof x==='string'))bad();
  const lf=s=>s.replace(/\r\n?/g,'\n');
  const label=/【[^】\n]*(?:本人|原文|回答|補足|追記|判断前の表示|確認時点の情報)[^】\n]*】|^[ \t　]*(?:AI|仲介者|アシスタント|本人)(?:の|からの)?(?:補足|追記|提案|回答)?[ \t　]*[：:｜]/imu;
  const clean=s=>!!s.replace(/[\s\u200b\u200c\u200d\ufeff]/gu,'')&&!label.test(lf(s));
  const scope=/^(?:開始可|開始不可|一部停止|停止|保留)｜(.+)$/u.exec(human_question)?.[1];
  if(!scope||!clean(answer)||!before.trim()||before.includes('【判断前の表示】')||
     (ai_note&&(!clean(ai_note)||lf(answer).includes(lf(ai_note).trim()))))bad();
  let offset=0;
  for(const part of scope.split('／')){
    const at=answer.indexOf(part,offset);
    if(!part.trim()||at<0)bad();
    offset=at+part.length;
  }
  const record=[human_question,'【本人の回答（原文）】',answer,'【原文ここまで】'];
  if(ai_note)record.push('【AIの補足（判断外）】',ai_note);
  record.push('【判断前の表示】',before);
  return {human_question,launch_note:lf(record.join('\n'))};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(decisionFields(JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,'')))))}
  catch(e){console.error(e instanceof SyntaxError?'判断の入力JSONを確認':e.message);process.exitCode=2}
}
