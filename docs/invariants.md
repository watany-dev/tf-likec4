# Invariants

`INV-<n>` は再利用・付け直しをしない。変更時は同じ PR で仕様・図・PBT を更新する。
`npm run trace` は各 ID が `tests/*.pbt.test.ts` のテスト名に存在することを検査する。コメントの中と、`skip`・`todo` などで無効にしたテストは数えない。
下の表の番号が1から最大まで重複なく並ぶことと、テスト名の番号がすべて表の有効な行にあることも検査する。使わなくなった番号は「廃止」、使わなかった番号は「欠番」で始まる行として残す。
これは意味の証明ではない。PBT のアサーションとモデル検査は別途実行する。

「アプリ」は fast-check が作る Terraform の構成（`tests/apps.ts`）で、想定する構成（どの要素があり、何が何をするか）と、その書き方（直接の参照、`locals`、変数と出力、`for_each`、`dynamic`、`jsonencode`、`aws_iam_policy_document` など）を別々に選ぶ。
テストは想定する構成から期待する要素と関係を決め、書き方から plan の JSON と `.tf` を作って生成器に渡す。
[仕様](spec.md) を参照。

| ID     | 守る条件                                                                                                                                                                                                                                   | 検証                                                           |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| INV-1  | 決定性。同じ plan・`.tf`・設定から同じバイト列を出し、plan の JSON のキー順・配列の順（順序に意味のないもの）・`.tf` のファイル順と宣言の順を入れ替えても変わらない。                                                                      | generator.pbt.test.ts、golden.test.ts                          |
| INV-2  | 描く型の `resource` ブロックはちょうど1つの要素になり、付属の型・隠す型だけの要素はない。例外は、購読されていて書き手が plan にないロググループと、INV-33 の部品。                                                                         | generator.pbt.test.ts                                          |
| INV-3  | 要素と module の ID は重複しない。2つのものが同じ ID になる入力（`rename` を含む）は、両方のアドレスを示す `InputError` で止め、連番を付けない。                                                                                           | generator.pbt.test.ts、config.pbt.test.ts、emit.test.ts        |
| INV-4  | 出力に、12桁続く数字（account ID）、改行以外の制御文字、CR、作業ディレクトリなどの絶対パスがない。                                                                                                                                         | generator.pbt.test.ts                                          |
| INV-5  | すべての関係が via・confidence・evidence を持ち、根拠は plan にあるブロックのアドレスで始まる。両端は出力にある要素。                                                                                                                      | generator.pbt.test.ts                                          |
| INV-6  | plan と設定にある値（変数、パスワード、環境変数など）を `model.c4` にも警告（`--verbose` も）にもエラーにも出さない。出すのはアドレス・属性名・IAM アクション・リージョン・設定に書いた ARN だけ。                                         | generator.pbt.test.ts、json-problem.pbt.test.ts                |
| INV-7  | 同じ構成なら、適用前の plan と適用後の plan から同じバイト列を出す。`.tf` があってもなくても成り立つ。形式モデルでは、main を適用しただけでは `check` が失敗しない。                                                                       | generator.pbt.test.ts、formal/src/deployment.ts                |
| INV-8  | `count`・`for_each` のインスタンスの数とキーは出力に影響せず、キーは出力に現れない。                                                                                                                                                       | generator.pbt.test.ts                                          |
| INV-9  | 関係は構成どおり。IAM は使う側 → 対象、イベントソースは出す側 → 受け取る側、統合は振り分ける側 → 振り分け先を向き、構成にない関係を high で出さない。                                                                                      | generator.pbt.test.ts、names.test.ts、scripts/verify-arn.ts    |
| INV-10 | 付属のリソースは、どの module に書いても親リソースの要素に入る。                                                                                                                                                                           | generator.pbt.test.ts                                          |
| INV-11 | 要素が2つ以上ある module の呼び出しごとに（1つの要素に折りたたまないとき）グループがあり、各要素は1つのビューのグループの中にちょうど1回出る。                                                                                             | generator.pbt.test.ts                                          |
| INV-12 | 関係は書き方によらない。直接の参照、`locals`、module の変数と出力、`for_each` の値、`dynamic` を通しても同じ要素と関係になる。                                                                                                             | generator.pbt.test.ts、scripts/verify-arn.ts                   |
| INV-13 | 複数の root module の plan は1つの図になり、`terraform_remote_state` は state の場所が一致する root module の出力としてだけ解決できる。同じ環境・同じ root module の plan が2つあれば `InputError`。                                       | generator.pbt.test.ts                                          |
| INV-14 | 複数の環境の論理モデルは各環境の和集合で、デプロイモデルの環境は、その環境の plan にある要素をちょうど `instanceOf` する。                                                                                                                 | generator.pbt.test.ts                                          |
| INV-15 | `.tf` なしでも要素はすべて揃い、`.tf` があれば出ない関係を confidence high で出さない。plan でキーが欠落した参照と文字列の ARN（`relation-rules.ts` の `unplaced`）は、medium の関係か、`--source` を促す警告になる。                      | generator.pbt.test.ts                                          |
| INV-16 | plan と食い違う module の `.tf` は読まず、その module は plan だけで読んだのと同じ結果になり、警告が1件出る。                                                                                                                              | generator.pbt.test.ts                                          |
| INV-17 | 共有できる設定は、それを使う要素がちょうど1つで、その要素が持ってよいときだけその要素に入る。それ以外は独立した要素になる。結果は順序によらない。                                                                                          | fold.pbt.test.ts、scripts/verify-fold.ts                       |
| INV-18 | `rename` は ID だけを変え、`model.c4` の全箇所が新しい ID になる（ID の順で決まる `rank` の行を除く）。                                                                                                                                    | config.pbt.test.ts                                             |
| INV-19 | `title`・`describe` は、指した要素か module のタイトルと説明文だけを変える。                                                                                                                                                               | config.pbt.test.ts                                             |
| INV-20 | `relations.minConfidence` は、それより低い確度の関係だけを外し、要素を外さない。                                                                                                                                                           | config.pbt.test.ts                                             |
| INV-21 | 設定のキーの順序は出力にもエラーにも影響せず、空の設定は設定なしと同じ。                                                                                                                                                                   | config.pbt.test.ts                                             |
| INV-22 | `check` は、`model.c4` がどう編集されても終了コード1で最初に違う行を示し、何も書かない。形式モデルでは、最新の main に対して `check` を通ったものだけがマージされれば、PR が並行しても main の図は main の構成の図になる。                 | cli.pbt.test.ts、formal/src/deployment.ts、formal/src/merge.ts |
| INV-23 | `check` は、手書きのビューが生成した ID を参照していれば通し、ない ID を参照していればファイルと行を示して終了コード1にする。                                                                                                              | cli.pbt.test.ts                                                |
| INV-24 | `rank` の行は、矢印のある要素の最上段と最下段のうち、5つ以上ある大きいほう（同数なら上）の後半を ID 順で反対の端に移す。それ以外は何も動かさない。                                                                                         | rows.pbt.test.ts                                               |
| INV-25 | HCL の構文解析は、式を文字列に戻して再び解析しても同じ式になり、字句の間の空白・改行・コメントに影響されない。                                                                                                                             | hcl.pbt.test.ts                                                |
| INV-26 | `--root` は、各フォルダで単体実行したのと同じ `model.c4` と行を出し、ほかに何も書かない。`node_modules`、`.` で始まるディレクトリ、シンボリックリンクの先、plan でない `plan.json` を数えない。                                            | discover.pbt.test.ts、cli.pbt.test.ts                          |
| INV-27 | `explain` は、すべての要素と関係について `model.c4` と同じ kind・via・確度・根拠を表示し、すべての `resource` ブロックの扱い（どの要素に入ったか、なぜ描かないか）を1回ずつ表示する。                                                      | explain.pbt.test.ts、config.pbt.test.ts                        |
| INV-28 | `check` の `Fix:` の行は、パスにどんな文字があっても、シェルでそのまま動く同じ入力の `gen` のコマンド。パスに12桁続く数字があれば、隠すと動かないので（INV-4 が優先）、コマンドの代わりに同じオプションの `gen` を実行するように案内する。 | cli.pbt.test.ts                                                |
| INV-29 | `kinds` は、指した要素の kind だけを変える。ほかの要素と、すべての関係は変わらない。                                                                                                                                                       | config.pbt.test.ts                                             |
| INV-30 | `hide` は、指した要素とその関係を、モデル・ビュー・デプロイ図のすべてから外し、ほかの要素と関係を変えない。                                                                                                                                | config.pbt.test.ts                                             |
| INV-31 | `diff` は、2つの `model.c4` の片方にしかないか、中身の違う要素と関係を、それぞれちょうど1回ずつ表示し、ほかには何も表示しない。中身は、要素の kind・title・アドレス・`describe` の説明文と、関係の kind・via・確度。                       | model-diff.pbt.test.ts                                         |
| INV-32 | module を1つの要素に折りたたんでも、元の要素・関係・`alarms`・`encryption` は変わらず、元の各要素は1つのビューにちょうど1回、直接出る。                                                                                                    | folds.pbt.test.ts                                              |
| INV-33 | FSx の部品（`registry.ts` の `standsAlone`）は、親の要素がちょうど1つに決まるインスタンスではその要素に入る。それ以外では独立した要素になり、親の候補へだけ `uses` の関係を作る。                                                          | generator.pbt.test.ts                                          |
| INV-34 | `watch` が待っている間、最後の `gen` が読んだファイルはいまのファイルと同じか、次の確認で違いに気づく。書き方（上書き、`mv`、削除）、更新時刻、変わるときによらない。                                                                      | watch.pbt.test.ts、formal/src/watch.ts                         |

## 範囲と再現

- PBT は既定で100回。`FC_RUNS=1000 FC_SEED=42 npm run test:pbt` で回数と種を決める。失敗すると seed と path が出る。
- INV-17 は `npm run verify:fold` が、要素2つと設定4つまでの使い方の全通り（5,303,038 通り。使う側が持ってよいか、要素のまま残すかのフラグは設定3つまで）を実際の `foldShared` に通し、わざと誤りを入れた実装で反例が出ることも確かめる。
- INV-9 と INV-12 のうち ARN の文字列の照合は、`npm run verify:arn` が Z3 で検査する。名前と ARN の長さは限らない。範囲は [verify-arn の skill](../.claude/skills/verify-arn/SKILL.md)。
- INV-7・INV-22・INV-34 の形式モデルは、構成3つ（67 状態）、PR 2本（23 状態）、ファイル2つと変更3回ずつ（6,161 状態）の有限状態モデルの安全性だけを示す。範囲は [formal/README](../formal/README.md)。
- INV-22 の「最新の main に対して」は GitHub の設定で守る（README の「CI での使い方」）。`check` だけでは守れない。
- 式の評価は、固定した式の Terraform の答え（`tests/terraform-values.json`）との一致を `npm test` が、ランダムな式を本物の `terraform console` と比べる差分テストを `npm run terraform-values:check` が検査する。値を不明とすることは許し、誤った値を返すことは許さない。
- 対応表（型・属性の名前）は、AWS provider のスキーマ（`tests/aws-schema.json`）にあることを `tests/registry.test.ts` が検査する。
- 実 AWS での動作、IAM の実際の可否、任意サイズの構成は証明していない。
