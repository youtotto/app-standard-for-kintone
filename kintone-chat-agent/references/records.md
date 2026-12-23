# 3アプリに残す情報

依頼者の要望とAIや担当者の提案を分け、誰が何を決めたか、何を確かめたか、何が未確認かを該当欄の本文に書く。

|管理先|人が読む欄|
|---|---|
|業務管理|流れ biz_path、手順 biz_flow、判断 rule_current、例外と再開 rule_exception、未決と相談先 rule_pending|
|アプリ管理|使い方 app_guide、現行仕様 current_spec、連携 impact_in・impact_out、変更可否 setting_rules、復旧 guide_reset|
|開発・改善管理|依頼 request_body、変更内容 change_detail、結論 chosen、理由 reason、本人の判断 launch_note、試験結果 verification、次の対応 next_step|

業務とアプリには現行だけを残す。リッチエディターでは短い段落と太字を使い、誰がいつ進めるか、人が止める場合とシステムが止める場合を示す。提案は検討中の対応に置く。本文を画面と照らし、試験結果が説明を裏付けているか確かめる。食い違いがあれば根拠まで戻る。
