# 機能の一覧

| 機能                                          | 利用者から見た入口                            | `drive.sh` の名前 |
| --------------------------------------------- | --------------------------------------------- | ----------------- |
| [図の生成と検査](gen-check.md)                | `gen`、`check`                                | `gen-check`       |
| [根拠の表示](explain.md)                      | `explain <id>`、`explain <元> <先>`           | `explain`         |
| [複数の root module と環境](several-roots.md) | `--plan <環境>/<root>=<file>`、設定の `plans` | `several-roots`   |
| [フォルダをまとめて回す](root.md)             | `--root <dir>`                                | `root`            |
| [設定ファイル](config.md)                     | `tf-likec4.config.ts`                         | `config`          |
| [雛形を作る](init.md)                         | `init`                                        | `init`            |
| [変更のたびに生成](watch.md)                  | `watch`                                       | `watch`           |
| [図の差分](diff.md)                           | `diff`、GitHub Action                         | `diff`            |
| [入力の誤り](errors.md)                       | 間違った plan・オプション                     | `errors`          |

npm から入れた状態（bin、型、peerDependency）は `npm run pack:smoke` が確かめる。
