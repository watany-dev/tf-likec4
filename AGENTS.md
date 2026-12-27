# AGENTS.md — tf-likec4

開発者とコーディングエージェント向けの文書です。ツールの使い方は [README](README.md)、仕様とロードマップは [docs/spec.md](docs/spec.md) を参照してください。

## 目的・構成

Terraform の plan（`terraform show -json`）から LikeC4 DSL を生成し、インフラ変更と図を同じ PR で同期させる CLI。
Node 24 / npm / strict TypeScript / Vite+。単一 npm パッケージ。図の見た目・CLI の形・品質の基準は [cdk-likec4](https://github.com/watany-dev/cdk-likec4) に揃える。

- 図のモデル部分は Terraform（plan と `.tf`）を唯一の定義元とする。人が書くのはビュー・説明文・外部システムと利用者だけ。
- 処理は 読む → plan・`.tf` → 評価 → グラフ → 要素 → 推論 → 出力 の一方向。I/O は `src/cli/` に限り、`src/core/` は純粋関数にする。
  `src/core/` では Node の組み込みモジュール（`node:` の有無とサブパスを問わない）と `cli/` の import、`globalThis`・`process`・`Date`・`performance`・`fetch`・`crypto`・`Math.random`・`console` を
  `vite.config.ts` の lint の overrides が禁じる。
- `src/` では型を狭める `as` も lint が禁じる。必ずある値は `src/core/must.ts` の `must()` で取り出し、無ければ内部エラーで止める。入力しだいで無くなる値には使わず、`InputError` か分岐で扱う。
- `fixtures/<name>/` はゴールデンテスト用の Terraform 構成で、`plan.json` は本物の Terraform が書いた plan、`expected/model.c4` はその生成済み期待図。
  どちらも手編集せず、`npm run plan:update`（要 Terraform）と `npm run golden:update` で再生成し、差分をレビューする。
- `tests/` unit/PBT、`formal/` 独立 npm プロジェクト（tla-ts）、`web/` 最小説明ページ。

## 必須ルール

- 決定性: 同じ plan・`.tf`・設定から、バイト単位で同じ出力を得る。時刻・乱数・絶対パス・OS 依存の改行を出力しない。適用の前後で出力を変えない。
- **plan の値を出力しない。** plan の JSON には変数・パスワード・環境変数が平文で入る。`model.c4`・警告・エラーに出してよいのは、アドレス、属性名、型、IAM アクション、リージョン、設定に書かれた ARN だけ。account ID はマスクする。
- `generated/` 配下の生成物を手編集しない。手書きファイルは生成要素を ID で参照するだけにする。
- 生成時に Terraform・AWS 認証・ネットワークを使わない。資格情報、`apply` ステップを追加しない。CI の Terraform は、架空の資格情報で fixture を plan することと `terraform console` にだけ使う。
  例外は npm 公開の workflow のみで、トークンは置かず OIDC で行う。
- 推論した関係はすべて根拠（evidence）と確度を持つ。根拠なしの矢印を出さない。分からないときは確度を下げるか、出さずに警告する。
- 式の評価は、分からなければ不明とする。Terraform と違う値を返さない。
- `docs/invariants.md` の INV 番号は再採番・再利用しない。変更・追加は実装・テストと同じ PR で行う。
- formal は抽象モデル。証明の範囲を明記し、生成 `.tla/.cfg` を手編集しない。
- カバレッジ95%、mutation90%の閾値を、単に通す目的で下げない。
- PR 前の mutation は変更した `src/` のファイルに絞ってよい（90%の閾値は絞った範囲にもかかる）。src 全体の mutation は週次の workflow とリリース前に確認する。
- Vite+ を更新するときは overrides の core alias / Vitest / coverage も公式 bundled version と揃える。

## 必要環境とコマンド

Node.js **24.22.1**（`.nvmrc`、最低24.11）、npm 11.19.1（Node 同梱版）、git。
Terraform は `plan:*`・`aws-schema:update`・`terraform-values:*` だけに要る（1.17.3。CI のバージョンと揃える）。AWS アカウント、Java、Graphviz の native binary は不要。

```sh
npm ci
npm run formal:install
npm run check        # typecheck/lint/format/trace/unit+PBT/verify:fold/verify:arn/validate/formal/build/build:cli/verify:cli
npm run pack:smoke   # npm pack の tarball を別ディレクトリに入れて型検査と gen/check
npm run perf         # 1,000リソース超の合成 plan で gen を測り、中央値が5秒を超えるか、3倍の大きさで4倍を超えて伸びたら失敗
npm run diagram:export
npm run diagram:png    # AWS アイコン付き PNG（初回は npx playwright install chromium）
FC_RUNS=1000 FC_SEED=42 npm run test:pbt
```

mutation（Stryker）は時間がかかるので、PR 前は変更した `src/` のファイルだけを対象にする。src に変更がなければ実行しない。

```sh
files=$(git diff --name-only --diff-filter=d --merge-base origin/main -- 'src/*.ts' | paste -sd, -)
[ -n "$files" ] && npm run mutation -- --mutate "$files"   # PR 前: 変更した src だけ
npm run mutation -- --force                                  # src 全体: 週次 workflow とリリース前
```

Stryker は incremental モードで、前回の結果を `.cache/stryker-incremental.json`（コミットしない）に残し、変わっていない mutant の結果を再利用する。`--force` は全 mutant を測り直す。

feature branch で作業し、修正は失敗テストから始め、push 前に上記検証を実行する。
CI は `docs/ci.md` を参照。ローカル成功と GitHub Actions 実行を混同しない。

## 変更の種類ごとの手順

| 変えるもの                                      | 手順                                       |
| ----------------------------------------------- | ------------------------------------------ |
| サンプルの構成、型・属性の表、関係の規則        | `.claude/skills/change-fixture/SKILL.md`   |
| CLI の挙動を実物で確かめる                      | `.claude/skills/verify-tf-likec4/SKILL.md` |
| 共有設定をまとめる処理（`fold.ts`、`boxes.ts`） | `.claude/skills/verify-fold/SKILL.md`      |
| ARN とリソースの名前の照合（`names.ts`）        | `.claude/skills/verify-arn/SKILL.md`       |
| 式の評価・関数・HCL の構文解析                  | `.claude/skills/verify-evaluator/SKILL.md` |
| PR を出す前の自己レビュー                       | `.claude/skills/review-change/SKILL.md`    |

## ディレクトリ構成

```text
bin/tf-likec4.ts              CLI の薄い入口
lib/                          build:cli の出力 (npm に載せる CLI、コミットしない)
src/core/                     I/O なしの生成器。段ごとの分担は docs/spec.md の「全体構成」
src/index.ts                  パッケージの入口。設定ファイル用の defineConfig
src/cli/                      plan・.tf・設定ファイルの読み込み、plan の探索、model.c4 の読み書き、LikeC4 ワークスペースの検証、各コマンド
fixtures/<name>/*.tf          サンプルの Terraform 構成 (資格情報も data の問い合わせもなしで plan できる)
fixtures/<name>/plan.json     本物の Terraform が書いた plan (値はすべて架空)
fixtures/<name>/expected/     生成済み期待図 model.c4 (1 fixture = 1 LikeC4 workspace)
fixtures/fixtures.ts          fixture の一覧と plan の置き場所
tests/                        unit + ゴールデン + fast-check PBT
tests/apps.ts                 PBT が作る構成。想定する構成と、その書き方を別々に選ぶ
tests/plans.ts                .tf の文字列から plan の JSON を作る、テスト用の小さい Terraform
tests/output-contract.ts      どの出力も守る規則。PBT の generate はここを通す
tests/aws-schema.json         AWS provider のリソースの型と属性の名前 (aws-schema:update)
tests/terraform-values.json   固定した式の Terraform の答え (terraform-values:update)
scripts/                      INV trace、mutation の shard 分割と統合、fold の全探索、Z3 による ARN の照合の検査、fixture の plan、ゴールデン再生成、gen の性能計測、LikeC4 validate/DOT、SVG/PNG export、npm pack の smoke test
scripts/browser/              ブラウザで動くコードを含むスクリプト (DOM の型を使うので tsconfig を分ける)
action.yml、action/run.sh     利用者の PR で check と diff を実行する GitHub Action
formal/                       別 npm/lock/tsconfig の tla-ts 仕様
web/                          Vite+ の最小説明ページ
docs/spec.md                  CLI の仕様とロードマップ
docs/invariants.md            INV の契約
.claude/skills/               変更の種類ごとの手順と検証の skill
.claude/settings.json         Claude Code 用 pstack plugin の有効化
.claude/pstack/               上流のまま取り込んだ pstack (pstack:update、手編集しない)
.claude/commands/pstack/      plugin が読み込まれない環境での /pstack:poteto-mode の入口
```

## 全コマンド

| コマンド                                            | 内容                                                                                                                          |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev` / `npm run build` / `npm run preview` | 説明ページの dev server / dist に生成 / 表示                                                                                  |
| `npm run build:cli`                                 | 公開用の CLI を `lib/` に出力（`tsc -p tsconfig.build.json`、前回の `lib/` は消す）                                           |
| `npm run pack:smoke`                                | `npm pack` の tarball を repo 外の空のディレクトリに入れ、設定の型検査と `gen`/`check` を実行（要ネットワーク）               |
| `npm run cli -- <コマンド> ...`                     | 開発中の CLI を `tsx` で実行                                                                                                  |
| `npm run golden:update`                             | 全 fixture の `expected/model.c4` を CLI で再生成                                                                             |
| `npm run plan:update` / `npm run plan:check`        | 全 fixture を本物の Terraform で plan し、`plan.json` を書く / 比べる（`-- <fixture>` で絞る）                                |
| `npm run aws-schema:update`                         | AWS provider のスキーマから `tests/aws-schema.json` を再生成                                                                  |
| `npm run terraform-values:update`                   | `tests/expressions.ts` の式の答えを `terraform console` で再生成                                                              |
| `npm run terraform-values:check`                    | ランダムな式で、評価器の答えと Terraform の答えを比べる（`-- <個数>`、`FC_SEED` で種を固定）                                  |
| `npm run perf`                                      | build:cli の後、合成 plan の `gen` を5回ずつ測る（`-- <回数>`）                                                               |
| `npm run pstack:update`                             | cursor/plugins の pstack を `.claude/pstack/` に取り込み直す（`-- <commit>` でバージョンを指定、要ネットワーク）              |
| `npm run typecheck` / `npm run lint`                | strict tsc / `vp lint`（Oxlint + type-aware）                                                                                 |
| `npm run format` / `npm run format:check`           | Oxfmt の書き込み / チェック                                                                                                   |
| `npm run trace`                                     | docs の INV の番号（重複・抜け）と PBT テスト名の対応                                                                         |
| `npm run verify:fold`                               | 共有設定をまとめる処理の有界全探索 (INV-17) + negative control                                                                |
| `npm run verify:arn`                                | ARN が指すリソースの読み方が仕様と食い違う例を Z3 で探す (INV-9・INV-12) + negative control                                   |
| `npm test`                                          | unit + ゴールデン + PBT + coverage (src 全体95%以上)                                                                          |
| `npm run test:watch` / `npm run test:pbt`           | watch / PBT のみ                                                                                                              |
| `npm run diagram:validate`                          | 各 `fixtures/*/expected` を `likec4 validate`                                                                                 |
| `npm run diagram:export`                            | 各 fixture の LikeC4 DOT + SVG を `diagrams/<name>/` に生成（WASM Graphviz 表現）                                             |
| `npm run diagram:png`                               | 各 fixture の view を LikeC4 の UI で描画し、AWS アイコン付き PNG を `diagrams/<name>/` に生成                                |
| `npm run formal:install` / `npm run formal:check`   | 独立 formal の `npm ci` / 型検査 + 全状態モデル検査 + negative control                                                        |
| `npm run mutation`                                  | Stryker（既定は src 全体、incremental）、90%以上。`--mutate <files>` で絞り、`--force` で全 mutant を測り直す                 |
| `npm run verify:cli`                                | ビルドした CLI を使い捨てのフォルダで動かし、全機能の出力・終了コード・書かれたファイルを確かめる（先に `npm run build:cli`） |
| `npm run check`                                     | typecheck → lint → format → trace → test → verify:fold → verify:arn → validate → formal → build → build:cli → verify:cli      |

`npm pack`・`npm publish` は `prepack` で `build:cli` を実行する。実行時の依存はなく、`likec4` は `check` だけが使う peerDependency にする。

## テストと検証の範囲

- **ゴールデン**: 本物の Terraform が書いた plan から作った図を `expected/model.c4` とバイト単位で比べる。期待図は生成器の出力を写すだけなので、`tests/references.test.ts` が生成器とは独立に、
  各 fixture の設定で要素どうしを指す参照が、関係・同じ要素・VPC への配置のどれかになるか、理由つきで一覧に載っているかを検査する。どの fixture も使わなくなった行があればテストが失敗する。
- **PBT**: `tests/apps.ts` が想定する構成（どの要素が何をするか）と書き方（直接・`locals`・変数・`for_each`・`dynamic`・`jsonencode` など）を別々に選び、想定する構成から決めた要素と関係に、どの書き方でもなることを検査する。
  plan の JSON は `tests/plans.ts` の小さい Terraform が作る。これが本物と同じ形を作ることは `tests/plans.test.ts` が fixture の plan と比べて確かめる。
- **差分テスト**: 式の評価は `terraform console` と比べる。固定した式は `npm test`、ランダムな式は `npm run terraform-values:check`。
- **全探索**: 共有設定をまとめる処理は小さい入力の全通り（`npm run verify:fold`）。
- **Z3**: ARN の照合は、長さを限らない文字列の制約として仕様と比べる（`npm run verify:arn`）。
- **形式検査**: 図と構成を揃える手順、並行する PR、`watch` の有限モデル（`formal/`）。実 AWS の障害・IAM・任意サイズのグラフを証明するものではない。
- **表**: `registry.ts`・`relation-rules.ts` の型と属性が AWS provider のスキーマにあり、どの行も使われることを `tests/registry.test.ts` が検査する。

INV の一覧と、どのテストが守るかは [不変条件](docs/invariants.md)。

## CI/CD・依存更新

[CI の設計](docs/ci.md)。ci（PR/main/手動）、mutation（手動/週次）、diagram（PR/main/手動、図の artifact）、compat（手動/週次、最新の likec4 での互換テスト）、release（タグから手動、npm 公開）。デプロイ資格情報が要る処理は入れていない。
Dependabot は npm ルート・formal・Actions を週次更新する。Vite+ の更新時は `npm exec -- vp toolchain` と overrides の整合性を確認する。
