# 管理3アプリの設置・更新

通常スペースで同名・別名・作成途中の管理先を探し、既存なら再利用する。旧環境の不足を代替値で補わない。新設は場所と公開範囲を示す。

ページ内実行の許可を確認し、Node.js 22以上でスキル直下から実行。各出力は対象スペースのタブで使う式。全文を元の出力と照合し、一致しなければ実行しない。ホスト、スペース、公開区分、対象IDを照合する。

## 既存の管理アプリの更新

~~~text
node scripts/upgrade.mjs diagnose HOST SPACE
node scripts/upgrade.mjs stage HOST SPACE TICKET
node scripts/upgrade.mjs deploy HOST SPACE TICKET
~~~

diagnose で差分を示す。ready のときだけ、提示されたアプリの不足分（比較欄、または[確認事項](confirmations.md)の表・一覧）を本人の了承後に stage。下書きで既存設定と一覧の保持を確認し、反映許可後に deploy、再診断。current は追加不要、blocked は原因を確認。同じタブで各段階の ticket を使う（15分）。失効・結果不明時は再送せず実物と下書きを確認する。

## 初回の設置

inspect でスレッドも確認する。

```text
node scripts/session.mjs inspect HOST SPACE
node scripts/session.mjs create HOST SPACE HOST/SPACE/THREAD/private/standard
node scripts/session.mjs progress HOST SPACE
node scripts/session.mjs verify HOST SPACE
```

create は一度だけ。設置用の設定データは展開前にSHA-256で照合する。アイコンは assets/icons/ に同梱するだけで、設置時には送信しない。公開スペースなら了承後に private を public にする。中断時は同じタブの progress と実物を照合し不足だけ補う。verify は後日または復旧時の再確認用。

接続できないときは[接続方針](../SKILL.md#接続できないとき)に従う。別ブラウザの利用を本人が了承した場合も、最初は inspect のみ。

[定義](../assets/plan.json)の業務管理、アプリ管理、開発・改善管理の順に基本項目を作り反映。@business、@application、@change に発行IDを対応させ、関連・配置・一覧・アクションを反映して照合。レコード再利用は無効。
