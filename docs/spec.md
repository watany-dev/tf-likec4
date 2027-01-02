# tf-likec4 仕様

Terraform の plan から LikeC4 のモデルを生成し、インフラの変更と図を同じ PR で同期させる CLI。
[cdk-likec4](https://github.com/watany-dev/cdk-likec4) の Terraform 版で、図の見た目・CLI の形・品質の基準を揃える。
守る性質は [不変条件](invariants.md)、使い方は [README](../README.md)。

## 1. ゴールと非ゴール

- 図のモデル部分は Terraform を唯一の定義元とする。人が書くのはビュー・説明文・外部システムと利用者だけ。
- 図の更新を忘れた PR は CI で失敗させる。
- 矢印は根拠を示せるものだけ出す。分からないことは、確度を下げるか、出さずに知らせる。

非ゴール: AWS 以外の provider の描画、Terraform の実行、state の読み取り（値の漏れと認証を避けるため）、アプリのコードの解析、公開サービスへの図の publish。

## 2. 全体構成

処理は一方向で、I/O は最初と最後だけにある。

| 段     | ファイル                                                                      | 役割                                                                                         |
| ------ | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 読む   | `src/cli/load.ts`、`discover.ts`、`load-config.ts`                            | plan の JSON、`.tf`、設定ファイルを読む                                                      |
| plan   | `src/core/plan.ts`                                                            | plan の書式の検査、module・ブロック・インスタンスの取り出し                                  |
| `.tf`  | `src/core/hcl.ts`、`source.ts`                                                | HCL の構文解析、plan と食い違わない部分だけを式の出どころにする                              |
| 評価   | `src/core/evaluate.ts`、`functions.ts`、`value.ts`                            | 変数・`locals`・出力・`for_each`・関数をインスタンスごとに解決し、値か、参照先を持つ値にする |
| グラフ | `src/core/graph.ts`、`names.ts`                                               | 値が指すリソースを、参照・ARN・名前から探す。`terraform_remote_state` をまたぐ               |
| 要素   | `src/core/registry.ts`、`boxes.ts`、`fold.ts`                                 | どのリソースが要素になり、どれがどの要素に入るか                                             |
| 推論   | `src/core/infer-*.ts`、`relation-rules.ts`、`relations.ts`                    | 関係と根拠、向きごとに1本にまとめる                                                          |
| 設定   | `src/core/config.ts`、`overrides.ts`                                          | 設定の検査、`kinds` と `hide` を要素に適用する                                               |
| 出力   | `src/core/naming.ts`、`placement.ts`、`rows.ts`、`emit.ts`                    | ID・タイトル、VPC のグループ、`model.c4` の文字列                                            |
| 書く   | `src/cli/write.ts`、`validate-workspace.ts`、`main.ts`、`watch.ts`、`init.ts` | `gen`・`check`・`watch`・`explain`・`diff`・`init`                                           |

## 3. 入力

### plan の JSON

`terraform show -json <plan file>` の出力（書式 1.x）。使うのは `configuration`（式と module）、`planned_values`（インスタンスと、決まった値）、`variables`（変数の値）だけ。

- `prior_state`・`resource_changes`・`output_changes` は読まない。適用の前後で図が変わる元になるため（INV-7）。
- `planned_values` の値は、式から答えが出ないときの補いにだけ使う。適用してから分かる値は使わず、同じ構成なら同じ出力になるようにする。
- 失敗した run の plan（`errored`）、plan の書式でない JSON、plan ファイルそのもの（zip）は、直し方を示して終了コード2で止める。
- 消えるリソース（`planned_values` にないもの）と、`count = 0` のブロックは描かない。

### `.tf` ファイル

plan の JSON は次を含まないので、`.tf` を読んで補う。

| 書き方                              | JSON に残るもの          | `.tf` がないとき                 |
| ----------------------------------- | ------------------------ | -------------------------------- |
| `locals` を通る参照                 | `local.x` という名前だけ | 参照先を特定できない。警告する   |
| `jsonencode` の中                   | 参照先の一覧だけ         | `uses`（medium）で描き、警告する |
| `dynamic` ブロックの中              | ない                     | 気づけない                       |
| `ephemeral` ブロックを通る参照      | ブロックのアドレスだけ   | 参照先を特定できない。警告する   |
| `for_each` のどのキーがどれを指すか | `for_each` 全体の参照    | どれか1つと見て medium           |
| オブジェクトを取る属性の中のキー    | 属性全体の参照           | 型が合えば medium か、警告する   |

「オブジェクトを取る属性」は、ブロックに見えても provider のスキーマでは属性のもの。関係の表では、`aws_security_group` の `ingress`・`egress`（`security_groups`）と、`aws_bedrockagent_agent` の `prompt_override_configuration`（`override_lambda`）がこれに当たる。セキュリティグループか、`cluster_security_group_id` のようなその属性、または Lambda への参照だけを候補とし、根拠には親の属性の名前を書く。同じ属性のほかのキー（`description` など）が指していても区別できない。
`override_lambda` には Lambda の ARN を文字列でも書けるが、同じ属性のほかのキーがリソースを参照していると、文字列は参照の一覧に残らない。一覧に Lambda への参照がなく、plan の値でこのキーが `null` でなければ、矢印を描かずに `--source` を促す警告を出す。値そのものは使わない。適用後に決まった値と区別できず、適用の前後で図が変わるため（INV-7）。

`.tf` は plan と食い違わないときだけ使う（INV-16）。ブロックの一覧、属性の名前、式が指すものを比べ、違えばその module かブロックを plan だけで読み、`terraform plan` のやり直しを促す。
`ephemeral` ブロックは要素にせず、`data` と同じように、それが読むリソースへの参照として扱う（5章）。ブロックの中身は plan にないので、`.tf` と比べられない。`.tf` がないときの警告は、`aws_` で始まる型のものだけに出す。ほかの provider の `ephemeral`（`random_password` など）は、plan のリソースを読まない。
`module` の `source` がローカルのパスならその先を、そうでなければ `.terraform/modules/modules.json` の指す先を読む。`*.tf.json` と override ファイルのある module は plan だけで読む。

### 式の評価

Terraform の言語の部分集合を、値が分かる範囲で評価する。結果は、リテラル、リソースの属性への参照、module の出力、リスト、オブジェクト、いくつかの候補、不明、のどれか。
分からなければ不明とし、誤った値を返さない。型の変換も Terraform に合わせる。`tolist`・`toset`・`tomap`・条件式・変数の `type` は、混ざった数と文字列を文字列に揃え、set は並べ替えて重複を除く。JavaScript の数で正確に表せない数と、順序が決まらない set の並びは不明にする。本物の Terraform と比べる差分テストがこれを検査する（[docs/ci.md](ci.md) の terraform job）。

## 4. 要素

`resource` ブロック1つを1つの要素の候補とし、`count`・`for_each` のインスタンスは分けない（INV-8）。型ごとの扱いは `src/core/registry.ts` の表で定義する。
`aws_alb`・`aws_alb_*` は `aws_lb`・`aws_lb_*` の別名なので、要素も関係も同じ扱いにする。

- **描く**: どの表にもない AWS の型も含めて要素になる。kind とアイコンは `KIND_RULES` の最初の行。
- **付属**（`ATTACH_RULES`）: 名前で指した親リソースの要素に入る。`aws_s3_bucket_policy`、`aws_lambda_permission`、`aws_apigatewayv2_route`、`aws_subnet` など。親リソースがどの plan にもなければ描かず、件数だけ知らせる。
  - FSx の部品（`aws_fsx_data_repository_association`、`aws_fsx_ontap_storage_virtual_machine`、`aws_fsx_ontap_volume`、`aws_fsx_openzfs_volume`、`aws_fsx_openzfs_snapshot`、ONTAP と OpenZFS のボリュームに付けた `aws_fsx_s3_access_point_attachment`）は、cdk-likec4 と同じく、親がちょうど1つに決まるときだけ親の要素に入る。親がどの plan にもないか、1つに決まらなければ、独立した要素になり、親の候補があれば `uses` の関係を作る（INV-33）。親も部品なら、その親が入る要素までたどる。OpenZFS の `root_volume_id` を指すボリューム、スナップショット、アクセスポイントは、ファイルシステムを親とする。
- **共有**（`SHARED_RULES`）: セキュリティグループ、ターゲットグループ、タスク定義など。それを使う要素が1つだけで、その要素が持ってよいものなら入り、そうでなければ独立した要素になって使う側から `uses` の関係を作る（INV-17）。Blue/Green で入れ替わるターゲットグループは、いつも独立した要素。
- **隠す**（`HIDDEN`）: IAM のロールとポリシー（関係になる）、ロググループ（書く側と読む側の関係になる。Lambda などが購読していて、書く側が plan にないものだけは要素にする）、アカウント全体の設定など。

ID は module 呼び出し・型・名前から作る（`module.api.aws_lambda_function.this` → `apiLambdaFunctionThis`）。英数字だけにし、LikeC4 の予約語と先頭の数字を避け、衝突は `InputError` にする（INV-3）。
タイトルは名前で、`this`・`main`・`default` のように内容を表さない名前なら module か型の名前にする。

## 5. 関係

| via              | 元になるもの                                                                                                                 | 確度                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `event-source`   | イベントソースマッピング、SNS の購読、EventBridge のターゲット・Scheduler・Pipes、S3 の通知、`event_pattern` など            | high。`event_pattern` は medium                   |
| `integration`    | API Gateway・AppSync・CloudFront・ALB/NLB・Route 53・RDS Proxy などの振り分け先                                              | high                                              |
| `pipeline`       | CodePipeline のアクション                                                                                                    | high。対象が1つに決まらなければ medium            |
| `iam`            | ロールを使う要素から、ポリシーの文が指す要素へ。アクションから read・write・readwrite・publish・invoke・trigger などを決める | high。アクションが分からなければ `uses` の medium |
| `ref`            | 属性が指すもの（DLQ、ログの出力先、証明書、KMS の鍵、DB の認証情報など）                                                     | 表による                                          |
| `metric`         | ロググループのメトリクスフィルタの指標を見るアラーム                                                                         | medium                                            |
| `env`            | 環境変数の値にある名前・ARN・エンドポイント                                                                                  | medium                                            |
| `security-group` | 通信を許す規則                                                                                                               | medium                                            |

- 参照先が1つに決まらない（`each.value` の一部しか分からないなど）ときは medium。
- `data` か `ephemeral` を指す参照は、そのブロックが読むリソースを指すものとする。引数がリソースへの参照なら high、名前か ARN の文字列なら medium。`aws_secretsmanager_secret_version` は `secret_id` のシークレットを読むものとする。
- `aws_rds_cluster` の `master_username`・`master_password`・`master_password_wo` か、`aws_db_instance` の `username`・`password`・`password_wo` がシークレットのバージョンを指せば、データベースからシークレットへ `uses` の関係を作る。文字列で書いた値と、シークレットにも同じものを入れただけの値（`random_password` など）からは、関係を作らない。
- 同じ2つの要素の同じ向きの関係は1本にする。確度の高いものを選び、同じなら `src/core/index.ts` の `inferRelations` の順（イベント・統合、IAM、参照、鍵、セキュリティグループ）で最初のものを選ぶ。kind と via が同じ関係の根拠は足し合わせる。
- `Resource: "*"` と、`NotAction`・`NotResource` の文は、対象を特定しないので関係にしない。件数を知らせ、`--verbose` で1件ずつ出す。`Deny` は関係にしない。条件（`Condition`）は見ない。
- ARN の名前は丸ごと一致させ、`*`・`?` のある名前（`table/orders-*`、`arn:aws:s3:::*-logs/*`）はどのリソースにも対応付けない。cdk-likec4 と同じ扱い。`Resource: "*"` と同じく対象を特定しないものとして件数に入れる。
  - 名前の後ろの `*` は名前に数えない。`<bucket>/*`、`table/<name>/index/*`、`<log group>:*` は、その名前のリソースを指す。
  - Secrets Manager が名前の後に付ける6文字は、`-??????` か `-*` と書いても、そのままの6文字でも、その名前のシークレットを指す。
- イベントソースのポーリングのための IAM 許可は、逆向きの矢印にしない。
- 信頼ポリシーが EKS クラスタの OIDC provider を指すロール（IRSA）は、クラスタの要素が使うものとする。Pod は plan にないので、どの Pod かは分からない。GitHub Actions など、ほかの provider のロールは対象にしない。
- IAM アクションのワイルドカードは、`src/core/iam-actions.ts` のデータを扱うアクションのうち合うものすべてとして読む。`lambda:*`・`states:*` は invoke、`sns:*`・`events:*` は publish、`dynamodb:*`・`s3:*`・`sqs:*` は readwrite になる。表のどれにも合わなければ名前の先頭で決め、表にないサービスの `*` は readwrite とする。
- `relations.minConfidence`（既定 `medium`）より低い関係は出さない。

## 6. 複数の root module と環境

- plan に `<環境>/<root module>` の名前を付ける。名前が1つもなければ root module は `terraform`、環境は `default`。
- root module ごとに LikeC4 の module を作る。`terraform_remote_state` は、backend の種類と場所（`.tf` の `backend` ブロック）が一致する root module の出力として解決する（INV-13）。
- ほかの root module のリソースを名前・ARN で指す設定も、同じ環境の中で解決する。
- root module が2つ以上なら、警告はリソースを `rename` と同じ `<root>/<アドレス>` で指す。
- 論理モデルは環境の和集合、デプロイモデルは環境 → リージョン → root module の入れ子に `instanceOf` を置く（INV-14）。

## 7. 出力

`model.c4` 1ファイル。`specification`・`model`・`deployment`・`views` を持ち、要素には `tfAddress` と `tfTypes`、関係には via・confidence・evidence の metadata を付ける。

- ビュー: `index`（全体）、root module が複数ならそれぞれの図（ID は root module の ID。`index`・`alarms`・`encryption` なら `<ID>-root`）、`alarms`、`encryption`、環境ごとのデプロイ図。アラームと KMS の鍵は、線が多く図の主題を隠すので既定の図から外す。
- module の要素: 要素が50を超える root module（アラームと鍵は数えない）では、要素が2つ以上ある `module` の呼び出しを入れ子の要素（`module-<名前>`）に折りたたみ、呼び出しごとのビュー（`<root>--<名前>--<名前>`）を作る。module の要素を開くとそのビューに移る（INV-32）。設定の `foldModules` で、いつも要素に折りたたむかグループにするかを決められる。要素の参照は、どちらでも `<root>.<ID>` のまま通る。LikeC4 が入れ子の中の ID も、1つしかなければ見つけるため。アラームと鍵は module の要素に入れない。
- グループ: `module` の呼び出し（要素が2つ以上のとき）、VPC、サブネットの種別。`foldModules` で module を折りたたんだときは、module のグループの代わりに要素になる。S3 のバケットのアクセスポイントと FSx の S3 アクセスポイントの VPC は接続元の制限なので、グループを決めるのに使わない。種別はデフォルトルートの宛先で public（IGW）・private（NAT など）・isolated（なし）に分ける。
- 出してよいのは、アドレス、属性名、IAM アクション、リージョン、型、設定の `title`・`describe`。plan にある値は出さない（INV-6）。警告には、設定にそのまま書かれた ARN も出す。変数などから来た ARN と名前は「its value is not shown」として伏せる。12桁続く数字は `*` で隠す（INV-4）。

## 8. CLI と設定

コマンドとオプションは README の「使い方」。終了コードは成功0、`check` の差分と LikeC4 のエラー1、入力と使い方の誤り2。内部エラーは握りつぶさず stack trace を出して異常終了する。
設定ファイルは `tf-likec4.config.ts`（Node の型の除去で読む）。未知のキーと、該当するリソースのないキーは、近い候補を示してエラーにする。

- `kinds` と `hide` のキーは、要素の Terraform の型か、`rename` と同じアドレス。付属や共有で要素に入ったものは指せない。同じ要素に型とアドレスの両方が一致すれば、アドレスを使う。
- `hide` は推論の後で要素を外す。隠した要素に入っていたものは、`explain` が `not drawn: hide in …` と表示する。隠した要素を通る関係を、その先につなぎ直しはしない。
- `out` と `plans` は設定ファイルからの相対パス。`--out`・`--plan` が優先する。
- `watch` は読んだファイルの更新時刻・大きさ・inode を0.3秒ごとに見て、変化が止まってから `gen` を繰り返す。この状態は読む前に記録するので、`gen` の途中の変化にも気づく（INV-34）。OS の通知は使わない。設定ファイルが import するほかのファイルの変更には気づかない。
- `diff` は `gen` が書いた形だけを読む。差があっても終了コードは0。見せるのは、要素の kind・title・アドレス・`describe` の説明文と、関係の kind・via・確度。module・型・アイコン・根拠・グループ・ビューだけの違いは、違うことだけを表示する。
- GitHub Action（`action.yml`）は `check` と `diff` を呼ぶだけで、終了コードは `check` のもの。PR の base の `model.c4` と、checkout した `model.c4` を比べる。

npm の公開 API は `defineConfig` と設定の型だけで、生成器の関数は公開しない。

## 9. 非機能要件

- Node.js 24.11 以上。実行時の依存なし。`check` だけが peerDependency の likec4（`^1.61.1`）を使う。
- 1,000 リソースの plan の `gen` が5秒以内で、大きさに対してほぼ線形（`npm run perf`）。
- Linux・macOS・Windows で同じバイト列。

## 10. ロードマップ

- **v0.1**: この文書の範囲。
- 次の候補: npm への公開、他の provider の要素（関係なし）、`aws_cloudformation_stack` の中身。どれも未着手で、順番も決めていない。
- cdk-likec4 のロードマップのうち作らないもの: ヒント API（Terraform には construct の metadata にあたるものがない。設定ファイルの `rename`・`title`・`describe`・`kinds`・`hide` で足りる）、`fold.maxDepth`（要素は入れ子にならず、グループは `module` の呼び出しに従う）、`maskAccountId: false`（account ID を必ず隠す規則に反する）。

## 11. 知られている限界

- 関係の表と型の表は手で保守する。AWS provider の新しい型は、表になければアイコンのない要素として出る。スキーマは `npm run aws-schema:update` で更新し、表にある名前が消えればテストが失敗する。
- サンプルはこのリポジトリのために書いた構成なので、実際の環境での精度の証拠としては弱い。
- `.tf` を読めない module（レジストリの module で `terraform init` をしていないなど）では、`locals`・`dynamic` の中と `ephemeral` を通る関係が欠落する。
