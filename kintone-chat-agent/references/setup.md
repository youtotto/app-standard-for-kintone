# 初回の設置

同名・別名・作成途中の管理先を探し、既存なら再利用。停止・一部停止の選択肢や判断の適用日がない旧環境では、代替値で記録せず不足項目を伝え、設定変更の了承を得る。新設は場所と公開範囲を示す。対象は通常スペース。

ページ内実行を許可され、Node.js 22以上が使えれば、スキル直下で下記を実行。出力は対象スペースのタブで使う式。最初は inspect のみ。長い式は全文を渡せる方法を使う。実行前に受け渡した式を元の出力と照合し、欠落・改変がないと確認できなければ実行しない。読み取り結果でホスト、スペース、スレッド、公開区分を確認する。

```text
node scripts/session.mjs inspect HOST SPACE
node scripts/session.mjs create HOST SPACE HOST/SPACE/THREAD/private/standard
node scripts/session.mjs progress HOST SPACE
node scripts/session.mjs verify HOST SPACE
```

create は一度だけ。新設時に同梱のアイコン3枚を同じホストに送信し、業務管理（緑）、アプリ管理（青）、開発・改善管理（紫）に設定する。送信失敗時は自動再送しない。公開スペースなら了承後に private を public にする。中断時は同じタブの progress と実物を照合し不足だけ補う。create 成功時はアイコンの種類・ファイル名・サイズを含めて照合済み。verify は後日または復旧時の再確認用。

接続できないときは[接続方針](../SKILL.md#接続できないとき)に従う。別ブラウザの利用を本人が了承した場合も、最初は inspect のみ。

[定義](../assets/plan.json)の業務管理、アプリ管理、開発・改善管理の順に基本項目を作り反映。@business、@application、@change に発行IDを対応させ、関連・配置・一覧・アクションを反映して照合。レコード再利用は無効。
