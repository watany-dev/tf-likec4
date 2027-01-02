---
name: review-change
description: tf-likec4 の変更を PR に出す前に、差分の影響範囲を洗い出し、批判的な視点で問題を探し、証拠を揃えるための自己レビューの手順。src/、表、fixture、workflow を変えたときに使う。
---

# PR を出す前の自己レビュー

pstack の `/pstack:blast-radius`・`/pstack:interrogate`・`/pstack:no-comments`・`/pstack:unslop` を使う（plugin が無い環境では `.claude/pstack/skills/<name>/SKILL.md` を読む）。下の手順は、tf-likec4 で必ず見る点。
終わったら、PR の本文に「確かめたこと」と「確かめていないこと」を分けて書く。

## 1. 影響範囲を洗い出す

変えた関数・表の行ごとに、使う側を `grep` で全部開き、次の問いに答える。

| 変えたもの                    | 一緒に見るもの                                                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 出力の1行                     | 全 fixture の期待図、`explain`（INV-27）、`tests/output-contract.ts`、手書きのビューから参照される ID                   |
| ID・タイトル                  | 利用者のビューと `rename`・`title` のキーが壊れる。README の「開発中のバージョン」で済む範囲か、PR に移行の仕方を書くか |
| 警告・エラー                  | 値や account ID が入らないか（INV-4、INV-6）。`Fix:` の行はそのまま動くか（INV-28）                                     |
| 型・属性の表                  | 先に一致する行に隠れていないか。`tests/registry.test.ts`                                                                |
| 評価・構文解析                | `.tf` ありと plan だけの両方（INV-15、INV-16）。`verify-evaluator`                                                      |
| `check` の CLI の契約         | 終了コード、`verify-tf-likec4` の `features/`                                                                           |
| `package.json` の `check`     | ci.yml と release.yml の step。`tests/ci-steps.test.ts`                                                                 |
| `src/` のファイルの追加・削除 | `scripts/mutation-shards.ts` の表。spec の「全体構成」                                                                  |

## 2. 批判的に検証する

次の入力を1つずつ、変えた部分で試す。答えが分からないものは、テストか `npm run cli` で実際に動かす。思っただけで済ませない。

- **plan**: 適用前と適用後。`count = 0`。`for_each` のキーに `.`・`"`・`/`・日本語・12桁の数字。`module` の中の `module`。`moved`・`import` で名前が変わったもの。値がまだ分からない属性。`sensitive` な値。
- **`.tf`**: ない。plan より古い、新しい。`dynamic`、`try`、ヒアドキュメント、CRLF、BOM、コメントの中の括弧。
- **関係**: 自分自身を指す。互いに指し合う。2つの環境で違う。`Deny`、`"*"`、`NotResource`。同じ名前の別の型。
- **パス**: 空白、`'`、`$`、Windows の `\`、`-` で始まる名前。
- **値の漏れ**: パスワードにした目印の文字列が、`model.c4`・警告・エラー・`explain` のどこにも出ないか。
- **テストが本当に失敗するか**: 直したバグを戻すと、足したテストが失敗するか。mutation で生き残った変異は、テストの漏れか、要らないコードか。

見つけた問題は、最小の入力に縮め、失敗するテストを足してから直す。1つ見つかったら、同じ形の誤りがほかの関数にもないか探す。

## 3. 余分を削る

- 使われない引数・分岐・export・設定。1か所からしか呼ばれない薄い関数。
- コードを読めば分かるコメント、変更の経緯を書いたコメント。残すのは、なぜそうするかと、外部の仕様だけ。
- README・spec の、実際の挙動と違う文。例は動かして確かめる。

## 4. 証拠を揃える

1. `npm run check`。失敗したら、直したあとは失敗したものだけ実行し直す。
2. 変えた `src/` に絞った mutation（AGENTS.md の手順）。
3. CLI の挙動が変わるなら `verify-tf-likec4` の該当の機能。図が変わるなら `npm run diagram:png` の画像を実際に見る。
4. 本物の Terraform が要る変更なら `npm run plan:check` と `npm run terraform-values:check`。

PR が大きいなら、それぞれ単独で通る単位（ハーネス → 生成器 → 表の追加、など）に分ける。
