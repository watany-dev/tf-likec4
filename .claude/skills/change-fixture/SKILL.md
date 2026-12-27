---
name: change-fixture
description: ゴールデンテスト用の Terraform 構成（fixtures/）や、型・属性・関係の表（registry.ts、relation-rules.ts）を追加・変更するとき、plan・期待図・不変条件・PBT を同期し、資格情報なしで検証する。
---

# サンプルの構成と対応表を安全に変更する

1. `AGENTS.md` と `docs/invariants.md` を読み、影響する既存 ID を選ぶ。新しい条件だけ末尾に新番号を追加し、既存 ID を再利用しない。
2. 失敗するテストを先に足す。
   - 型・属性の対応: `tests/infer-rules.test.ts`、`tests/boxes.test.ts`、`tests/placement.test.ts` に、`.tf` の文字列から `tests/plans.ts` の `planOf` で作った最小の構成を置く。
   - 書き方によらない性質: `tests/apps.ts` に種類か書き方を足し、`tests/generator.pbt.test.ts` に通す。
   - 期待する矢印は、生成器の出力を写さず、AWS での意味（誰が誰を呼ぶか）から先に決める。
3. `fixtures/<name>/` の `.tf` を変える。provider はほかの fixture と同じバージョンと架空の資格情報・`skip_*` にし、AWS に問い合わせる `data` を入れない。値はすべて架空にする。
   root module か環境が複数あるなら、`fixtures/fixtures.ts` の `PLANS` に足す。
4. `npm run plan:update -- <name>`（要 Terraform 1.17.3）で `plan.json` を、`npm run golden:update` で `expected/model.c4` を再生成する。どちらも手編集しない。
   差分（要素・kind・関係の向き・確度・警告）をレビューし、誤っていれば期待図ではなく生成器を直す。
5. `npx vp test run tests/registry.test.ts tests/references.test.ts` を実行する。
   前者は、表の型と属性が AWS provider のスキーマにあること、後者は、fixture の参照がどれも図のどこかに現れることを検査する。
   図に現れないのが正しい参照は、理由を付けて `tests/references.test.ts` の一覧に足す。
6. `npm run check && npm run diagram:export` を実行し、`src/` を変えたなら AGENTS.md の手順で変更したファイルに絞った mutation を実行する。失敗時の fast-check の seed/path を保存し、閾値を下げず原因を直す。
7. AWS provider のバージョンを上げるときは、全 fixture のバージョンを揃えて変え、`npm run aws-schema:update` の差分（消えた属性）を表に反映する。
8. 利用者に見える挙動が変わるなら README と `docs/spec.md` も直す。変更した INV、検証結果、証明していないことを報告する。
