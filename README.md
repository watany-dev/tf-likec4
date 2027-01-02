# tf-likec4

Terraform の plan（`terraform show -json` の出力）から [LikeC4](https://likec4.dev/) のモデル（`model.c4`）を生成する CLI です。
図のモデル部分を Terraform から作るので、インフラの変更と図の更新を同じ PR でレビューできます。

- **読むのは plan の JSON と `.tf` ファイルだけ**です。Terraform の実行、AWS 認証、ネットワークアクセスは使いません。
- **出力は決定的**です。同じ plan からはバイト単位で同じ `model.c4` ができ、`apply` の前と後でも変わりません。
- **矢印には根拠があります**。リソース間の関係は IAM ポリシー、イベントソース、統合設定、属性の参照、セキュリティグループの規則から推論し、根拠（evidence）と確度を metadata に残します。
- **値は出しません**。plan の JSON には変数やパスワードが平文で入ることがありますが、`model.c4` に書くのはアドレス・属性名・IAM アクション・リージョンだけです。
- 人が書くのはビューや説明文、外部システムなどだけです。手書きのファイルは生成した要素を ID で参照します。

対象は AWS provider（`hashicorp/aws`）のリソースです。CDK 版の [cdk-likec4](https://github.com/watany-dev/cdk-likec4) と同じ考え方で、同じ見た目の図を作ります。

> **v1.0 までは開発中のバージョンです。** 出力する `model.c4` の形や要素の ID が変わることがあります。

## 導入

Node.js 24（24.11 以上）と npm が必要です。Linux・macOS・Windows で動きます。

> v0.1.0 はまだ npm に公開していません。公開するまでは、このリポジトリを clone して `npm ci && npm pack` で作った tarball を入れてください（`npm i -D ./tf-likec4-0.1.0.tgz`）。

`check` が手書きのファイルを読むのに使う [likec4](https://www.npmjs.com/package/likec4)（`^1.61.1`）は peerDependency で、npm 7 以降は一緒に入ります。
入れなかった場合も `gen` は動き、`check` は `npm i -D likec4` を促して終了コード 2 で止まります。tf-likec4 自身は実行時の依存を持ちません。

```sh
terraform plan -out=tfplan
terraform show -json tfplan > plan.json
npx tf-likec4 gen     # plan.json → architecture/generated/model.c4
npx tf-likec4 check   # CI 向け。差分か LikeC4 のエラーがあれば終了コード 1
```

`npx tf-likec4 init` は、設定ファイル（`tf-likec4.config.ts`）と手書き用の `architecture/views.c4` の雛形を作ります。どちらも無くても動き、すでにあるファイルは変えません。

`plan.json` には秘密の値が入ることがあるので、コミットせず `.gitignore` に足してください。コミットするのは `model.c4` だけです。
`model.c4` の改行はどの OS でも LF です。改行を変えて checkout する設定の Git では、`.gitattributes` に `*.c4 text eol=lf` を足してください。

## 使い方

```text
tf-likec4 <gen|check|watch> [--plan [[<env>/]<root>=]<file>]... [--source [<root>=]<dir>]...
                            [--out <dir>] [--config <file>] [--verbose]
tf-likec4 <gen|check> --root <dir> [--out <dir>] [--verbose]
tf-likec4 explain <id> [<to>] [--plan ...] [--source ...] [--config <file>]
tf-likec4 explain <id> [<to>] --root <dir>
tf-likec4 diff <古い model.c4> [<新しい model.c4>] [--out <dir>]
tf-likec4 init [--out <dir>]

  --plan <file>     terraform show -json の出力（既定: 設定ファイルの plans、なければ plan.json）
  --source <dir>    root module の .tf のあるディレクトリ（既定: plan と同じディレクトリにあればそれ）
  -r, --root <dir>  <dir> の下の plan.json をすべて見つけ、フォルダごとに gen・check する
  --out <dir>       model.c4 を置くディレクトリ（既定: 設定ファイルの out、なければ architecture/generated）
  --config <file>   読み込む設定ファイル（既定: tf-likec4.config.ts があればそれ）
  --verbose         件数だけにまとめた警告も 1 件ずつ表示する
```

終了コードは、成功が 0、`check` の差分と LikeC4 のエラーが 1、入力や使い方の誤りが 2 です。
エラーには `Fix:` の行が付き、`check` の差分ではそのまま実行できる `gen` のコマンドを出します。

### `gen`: 図のモデルを生成する

`--out` に `model.c4` を書きます。再生成のたびに上書きするので、このファイルは手で編集しないでください。
ビューや外部システムは `--out` の外に書き、生成した要素を ID で参照します。

```text
architecture/
  generated/
    model.c4      gen が生成する。編集しない
  views.c4        手書き: チームのビューなど
```

LikeC4 の CLI で描画できます（例: `npx likec4 start architecture`）。

### `check`: 図が Terraform と揃っているか確かめる

1. `gen` と同じ生成を行い、コミット済みの `model.c4` とバイト単位で比べます。違えば最初に違う行と、直すための `gen` のコマンドを示して失敗します。
2. 一致したら、`--out` の親ディレクトリを LikeC4 のワークスペースとして読みます。手書きのファイルが Terraform から消えた要素を参照していれば、ファイルと行を示して失敗します。

```text
tf-likec4: architecture/generated/model.c4 is out of date (first difference at line 32).
Fix: Run `tf-likec4 gen` and commit the result.
```

### `watch`: 変更のたびに生成し直す

`gen` を実行し、plan・`.tf`・設定ファイルが変わるたびに繰り返します。`npx likec4 start architecture` と並べて動かすと、図を見ながら設定やビューを直せます。
`terraform plan` は実行しないので、`.tf` を変えたら plan を作り直してください。止めるのは Ctrl+C です。

### `diff`: 図の何が変わったかを見る

`gen` が書いた 2 つの `model.c4` を比べ、増えた・減った・変わった要素と関係を Markdown で出します。新しいほうを省くと、手元の `model.c4` です。

```sh
git show origin/main:architecture/generated/model.c4 > /tmp/main.c4
npx tf-likec4 diff /tmp/main.c4
```

### `explain`: 矢印や要素が出た根拠を見る

LikeC4 の ID か Terraform のアドレスを渡します。2 つ渡すと、その間の関係を出します。

```text
$ tf-likec4 explain terraform.apiLambdaFunctionApi terraform.dynamodbTableOrders
relation terraform.apiLambdaFunctionApi -[read]-> terraform.dynamodbTableOrders
  via: iam
  confidence: high
  evidence:
    - module.api.aws_iam_role_policy.api: dynamodb:GetItem, dynamodb:Query
```

図に出ていないリソースを渡すと、どの要素に入ったか、なぜ描かないかを出します。

### `.tf` ファイルが要る理由

plan の JSON は、`locals` の中身、`dynamic` ブロック、`ephemeral` ブロック、適用前の `jsonencode` のポリシーの中身、`for_each` のどのインスタンスがどれを指すかを含みません。
tf-likec4 は plan と同じディレクトリの `.tf`（module の `source` がローカルのパスなら、その先も）を読んで補います。補わないと決まらない関係は、確度を下げるか、出さずに警告します。

- `.tf` が plan と食い違う module は、古い `.tf` と見て使わず、plan だけで読みます。食い違いは警告します。
- レジストリや Git の module は、`terraform init` が `.terraform/modules` に置いたものを読みます。
- `*.tf.json` と override ファイルのある module は plan だけで読みます。

### 複数の root module と環境

root module ごと、環境ごとの plan をまとめて 1 つの図にできます。

```sh
tf-likec4 gen --plan prod/network=network.json --plan prod/app=app.json
```

- root module ごとに LikeC4 の module が 1 つでき、`terraform_remote_state` をたどって module をまたぐ関係を描きます。
- 環境が複数あると、論理モデルはどれかの環境にあるものの和集合になり、環境ごとのデプロイ図に、その環境にある要素だけがリージョンの下に並びます。

### `--root`: 複数のディレクトリをまとめて実行する

`plan.json` か `tf-likec4.config.ts` のあるフォルダを `<dir>` の下から探し、それぞれで `gen`・`check` を実行したのと同じ結果にします。
`node_modules`、`.` で始まるディレクトリ、シンボリックリンクの下は探しません。

## 設定ファイル

`tf-likec4.config.ts` を置くと自動で読みます。すべて省略できます。

```ts
import { defineConfig } from "tf-likec4";

export default defineConfig({
  // コマンドラインに --plan がないときに読む plan。1 つなら文字列でもよい
  plans: {
    "prod/network": { plan: "plans/prod/network.json", source: "network" },
    "prod/app": { plan: "plans/prod/app.json", source: "app" },
  },
  // Terraform のアドレス（root module が複数なら <root>/ を前に付ける）→ 新しい ID
  rename: { "app/module.api.aws_lambda_function.this": "app.api" },
  // rename の後の ID → タイトル、説明文
  title: { "app.api": "Public API" },
  describe: { "app.api": "注文を受け付ける" },
  // kind（色と形）を変える。キーは Terraform の型かアドレスで、アドレスが優先
  kinds: { aws_iot_topic_rule: "queue" },
  // 要素と、その関係を描かない。型かアドレス
  hide: ["aws_ecr_repository"],
  // module の呼び出しを 1 つの要素に折りたたみ、呼び出しごとの図を作る（true）か、グループで囲む（false）か。
  // 既定では、要素が 50 を超える root module だけ折りたたむ
  foldModules: true,
  // model.c4 を置くディレクトリ。このファイルからの相対パス。--out が優先
  out: "architecture/generated",
  // これより低い確度の関係を出さない。既定は "medium"
  relations: { minConfidence: "high" },
});
```

## 図の読み方

- **要素**は `resource` ブロック 1 つにつき 1 つです。`count`・`for_each` のインスタンスは分けません。
- **付属のリソース**（S3 のバケットポリシー、API Gateway のルート、サブネットなど）は親リソースの要素に入り、IAM のロールとポリシー、ロググループは要素にせず矢印にします（購読されていて、書く側が plan にないロググループだけは要素にします）。
  セキュリティグループ、ターゲットグループ、タスク定義のように共有できるものは、それを使う要素が 1 つならその要素に入り、2 つ以上なら独立した要素になります。
- **グループ**は `module` の呼び出しと、VPC、サブネットの種別（public・private・isolated）です。
- **ビュー**は、全体（`index`）、要素が 50 を超える root module では `module` ごとの図（全体図の module の要素から開ける）、複数の root module があればそれぞれの図（名前がほかのビューと重なれば `<名前>-root`）、アラーム（`alarms`）、KMS の鍵（`encryption`）、環境ごとのデプロイ図です。
- **確度**は、参照が 1 つに決まるものが high、`each.value` の一部しか分からない、環境変数に名前があるだけ、セキュリティグループで通信が許可されているだけ、などが medium です。

どの型がどう描かれるか、どの属性がどの矢印になるかは [仕様](docs/spec.md) にあります。

## CI での使い方

plan は PR のブランチから作ります。資格情報の要る `terraform plan` は、いまの workflow の手順をそのまま使ってください。

```yaml
- run: terraform plan -out=tfplan
- run: terraform show -json tfplan > plan.json
- run: npx tf-likec4 check
```

PR が並行するときは、GitHub の branch protection か ruleset で「Require branches to be up to date before merging」を有効にするか、merge queue を使ってください（workflow に `merge_group` トリガーが要ります）。
それぞれの PR で `check` が通っても、合わせた main では図が古くなることがあります。たとえば、キューを足す PR と、そのキューを ARN で許可する PR は、Git が衝突なしでマージし、矢印のない図が main に残ります。

このリポジトリは GitHub Action でもあります。`check` を実行し、PR が図の何を変えるかを job summary に出します。`comment: true` なら PR のコメントにも書き、2 回目以降は同じコメントを更新します。

```yaml
permissions:
  contents: read
  pull-requests: write # comment: true のときだけ
steps:
  # checkout、npm ci、terraform plan、terraform show -json の後
  - uses: watany-dev/tf-likec4@main
    with:
      comment: true
      # args: --plan app=app.json --plan network=network.json
      # model: architecture/generated/model.c4
      # working-directory: infra
```

Action は、プロジェクトに入れた tf-likec4 を使います（`npx --no-install tf-likec4`。`command` で変えられます）。フォークからの PR ではトークンがコメントを書けないので、警告を出して summary だけにします。

`plan.json` を artifact に上げると秘密の値も上がります。同じ job の中だけで使ってください。

## 制限

- AWS provider のリソースだけを描きます。ほかの provider は警告なしで省き、`explain` で分かります。
- plan の書式は 1.x（Terraform 1.x）に対応します。Terraform 1.17.3 と AWS provider 6.75.0 で確かめています。
- 図に出るのは設定から読める関係だけです。アプリのコードの中だけにある呼び出しは出ません。

## 開発

[AGENTS.md](AGENTS.md) を参照してください。守っている性質は [不変条件](docs/invariants.md)、CI は [docs/ci.md](docs/ci.md) にあります。

## ライセンス

[MIT](LICENSE)
