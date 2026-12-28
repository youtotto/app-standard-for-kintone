# 確認事項

開発・改善管理の「次の対応」の下に、問いを1行ずつ残す。質問がなければ不要。

「残りは？」なら未確認行を期限順に。「点検して」なら、対象行から問いに直接関係する根拠だけをたどり、答えが出たら止める。報告だけならそこで終了。

設定・実表示・業務判断を分ける。ルールの記載がなければ判明した事実と人に聞くことを返す。以前からの維持を問われたら当時の記録と照合する。Desk受付などの出典は必要なときだけ許可範囲で原本と照合。番号違いや質問文だけで断定しない。

## 読み取り

node scripts/confirmations.mjs にJSONを標準入力し、出力を対象タブで実行。ID・版は文字列。

- locate に domain・actor・today と既知の space・changes を渡す。返った入力で一覧は pending、詳細は list。一覧の条件を保って必要なページを読み、対応番号と行IDで集約。partial は一部取得、invalid は要確認。
- 詳細で inspect。list の入力に row・revision・scope を追加。台帳内は {}、同一スペースの関連先まで許可済みなら {"linked":true}。個別指定は inventory（アプリ管理）・business（業務管理）のID。台帳に名称がなければ指定された target（実機ID）、別スペースなら許可済みの target と targetSpace を使う。
- 問いに合わせて入力の直下に view（一覧名かID）、rules:true（業務ルール）、access:true（閲覧権限）を選ぶ。実表示は返った screen を対象一覧で実行して確認。gaps は証拠不足。

## 記録を許可されたときだけ

直前の版と approved:true で、同じ行に新事実だけを追記。行番号で代用しない。保存後は残件を再読。競合・結果不明なら再送せず実物を確認。是正完了・独立レビュー・運用判断・委譲は変えない。

- recordInspection は inspect と同じ対象・検査、proof、grant（purpose は「AI点検」、許可された domain・actor・space・changes・id・key・row）、finding（source 出典、observed 実測、画面確認時の count と screenProof）。部分回答・人の判断待ちは remaining に残して確認中。全体を確認できた場合だけ conclusion と needsHuman:false で確認済。
- add は question と任意の to・due、start は row と必要な to・due、answer は本人回答の by・row・today・原文 answer と部分回答時の remaining。現行仕様は[別途許可された範囲](records.md)で更新。
