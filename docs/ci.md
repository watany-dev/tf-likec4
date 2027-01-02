# CI

**ローカルでの検証成功と GitHub Actions 上の成功は別物。** 実行結果は Actions タブで確認する。

| Workflow     | trigger               | 実行                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------ | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ci.yml       | main push / PR / 手動 | 両 npm lock の install、typecheck、lint、format、INV trace、unit+ゴールデン+PBT+coverage、共有設定をまとめる処理の有界全探索+negative control、Z3 による ARN の照合の検査+negative control、全 fixture の LikeC4 validate、formal 型+モデル検査+negative control、Vite+ build、公開用 CLI の build、npm pack の tarball を repo 外に入れた設定ファイルの型検査と gen/check、1,000リソース超の合成 plan での gen の性能（中央値5秒以内）。terraform job は、本物の Terraform で全 fixture を plan し直して `plan.json` と比べ、ランダムな式 3,000 個の値を `terraform console` と比べる。check job の最後に、このリポジトリの GitHub Action（`action.yml`）を fixture で動かす。platforms job は、`engines` の下限の Node（ubuntu）と、`.nvmrc` の Node の Windows・macOS で、unit+ゴールデン+PBT（coverage なし）と `pack:smoke` だけを実行する |
| mutation.yml | 手動 / 日曜04:17 UTC  | src 全体の Stryker（`--force`）を12の shard に分けて4並列で実行し、report job が統合して src 全体の90%を判定。shard ごとの HTML/JSON と統合 JSON の artifact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| compat.yml   | 手動 / 月曜03:41 UTC  | node_modules の likec4 だけを npm の最新版（`likec4@latest`）に差し替え、unit+ゴールデン+PBT（`check` が使う LikeC4 の API とパーステストを含む）と全 fixture の LikeC4 validate。バージョンは job summary に出す                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| diagram.yml  | main push / PR / 手動 | 全 fixture の validate、LikeC4 DOT → 同梱 Graphviz WASM SVG、LikeC4 UI → AWS アイコン付き PNG（view ごとにアイコン数と空でないことを検査）、artifact、zip なしの代表 PNG                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| release.yml  | 手動（タグから）      | pack job が lifecycle script なしの install と `npm pack` だけで tarball を作り、verify job がタグと main・version の照合、`npm run check`、その tarball の `npm run pack:smoke`、`npm run perf` を行う。publish job（environment `npm`、id-token:write）は tarball の sha256 を pack の値と照合して `npm publish` するだけ（trusted publishing、provenance 付き）                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

いずれも timeout / concurrency を設定し、権限は job の contents:read のみ（release.yml の publish job だけ OIDC 用の id-token:write を足す）。
Actions は commit SHA 固定、checkout の資格情報永続化は無効。
検査の一覧は `package.json` の `check` を基準とし、`tests/ci-steps.test.ts` が、ci.yml の check job の step にそのコマンドが同じ順で並ぶことと、release.yml の `npm run check` を実行する job がちょうど1つで、その job が ci.yml の check job と同じ npm のコマンド（`check` を展開し、`--` 以降の引数を除く）を同じ順で実行してから `npm publish` することを確かめる。`- run:`、`- name:` の下の `run:`、`run: |` の各行のどれに書いても読む。`check` か片方の workflow だけを変えると `npm test` が失敗する。
platforms job の Node の下限は `package.json` の `engines` と揃える（`tests/ci-steps.test.ts` が確かめる）。lint・verify:fold・formal・perf など OS によらない検査は check job だけで実行する。
ルートと `formal/` の `.npmrc` の `engine-strict=true` により、`engines` の外の Node では `npm ci` が EBADENGINE で止まる。
`.gitattributes` により、どの OS でも LF で checkout する（期待図をバイト単位で比べるため）。
AWS 認証・デプロイ・外部クラウドへの図 publish は不要。terraform job は Terraform の binary（HashiCorp の配布元）と AWS provider（registry.terraform.io）を取得するが、fixture の provider は架空の資格情報と `skip_*` の設定で、AWS の API を呼ばない。Terraform のバージョンは fixture の `plan.json` を書いたバージョンに固定し、`tests/ci-steps.test.ts` が揃っていることを確かめる。
plan の JSON は provider のバージョンでも変わるので、fixture は AWS provider のバージョンを固定している。バージョンを上げるときは `npm run plan:update`・`npm run aws-schema:update`・`npm run golden:update` の差分を同じ PR でレビューする。
Dependabot は npm ルート、npm formal、github-actions を週次更新する。
ci.yml と diagram.yml は lock の likec4 で検証するので、新しい LikeC4 の破壊的変更は compat.yml が週次で見つける。失敗はスケジュール実行の失敗として GitHub が cron を最後に変えた人に通知する（issue は作らず、権限は contents:read のまま）。対応範囲（peerDependency の `^1.61.1`）を変えるときは README と spec の「非機能要件」も直す。
Vite+ 関連は group 化するが、core alias / Vitest pin の整合性は更新 PR で人間も確認する。

## ローカルで同じ検証

```sh
npm ci
npm run formal:install
FC_RUNS=100 FC_SEED=42 npm run check
npm run pack:smoke
npm run perf
FC_RUNS=100 FC_SEED=42 npm run mutation -- --force
npm run diagram:export
npm run plan:check                                  # 要 Terraform 1.17.3
FC_SEED=42 npm run terraform-values:check -- 3000   # 要 Terraform 1.17.3
npx playwright install chromium   # 初回のみ
npm run diagram:png
```

カバレッジは `src/`（生成器）全体95%以上、mutation は `src/` 全体90%以上を要求する。mutation は PR ごとの CI では実行せず、PR 前は変更したファイルに絞って手元で実行し（AGENTS.md の「必要環境とコマンド」）、src 全体は週次の mutation.yml とリリース前に確かめる。src 全体は11519 mutant（2026-12-26）あり 1 job では2時間を超えるので、mutation.yml は `scripts/mutation-shards.ts` の表で src を mutant 数がほぼ均等な12に分ける（表にないファイルは最後の shard に入る）。shard 単体ではスコアでは失敗にせず、report job が shard の数・重複・未完了の mutant を確かめてから src 全体のスコアを `stryker.config.json` の break と比べる。大きなファイルを足して shard が偏ったら表を組み替える。モジュール読み込み時に評価される表の mutant（static mutant。`registry.ts` はほぼすべて）は、mutant ごとに全テストを実行し、最初に失敗したテストで打ち切られる。そこで Stryker のテストランナーの中（`STRYKER_MUTATOR_WORKER` がある）だけ、`vite.config.ts` がテストファイルをゴールデンテスト → ほかの単体テスト → PBT の順に実行し、`tests/setup.ts` が fast-check の反例の縮小を止める（`endOnFailure`）。どちらも mutant が死ぬかどうかは変えず、死ぬまでの時間だけを縮める。以前は単体テストでしか検出できない mutant が PBT の後まで待たされ、4並列の負荷で Stryker の時間切れ（Timeout）になっていた。それでも、同じ static mutant ばかりの `relation-rules.ts`（667個）が約80分、`registry.ts`（1410個）は90分の上限で打ち切られたので、shard の上限は240分にしている。
plan の fixture（`fixtures/**/plan*.json`）は本物の Terraform が書いたものをコミットし、`npm test` は Terraform なしで動く。
formal は別プロジェクトで検査し、通常の Vitest や Stryker の対象に混ぜない。
共有設定をまとめる処理の有界全探索（`npm run verify:fold`、1コアで約20秒）も Vitest の外の tsx スクリプトで、coverage と Stryker の対象に入れない。
ARN の照合の検査（`npm run verify:arn`、1コアで約15秒）も同じ扱い。Z3 は npm の `z3-solver`（WASM）で、別のバイナリは要らない。Z3 が時間内に答えなければ失敗にする。
性能（`npm run perf`）も tsx スクリプトで、build:cli と8つの大きさの合成 plan の生成・5回ずつの `gen` を合わせて4 vCPU で約25秒かかる。時間は子プロセスの起動から終了までの wall time で、Node の起動と `lib/` の読み込みを含む。検査は2つある。1つは spec の目標で、基準の大きさ（root module 9つ、1,509リソース）の中央値が5秒を超えたら失敗する。実測は400〜500 msなので、これだけでは10倍遅くなっても失敗しない。もう1つは伸び方で、基準から root module の数を3倍にした構成と、root module ごとのサービス数を3倍にした構成、小さい root module 40個の構成からその数を3倍にした構成、それにサービスごとのメトリクスフィルタとアラームを40組にした構成からその数を3倍にした構成を測り、共有の root module だけの構成の中央値（Node の起動など大きさで変わらない分）を引いた時間がそれぞれの元の構成の4倍を超えたら失敗する。線形なら約3倍（手元の実測は2.3〜3.2倍）、2乗なら約9倍になる。メトリクスの多い構成を分けるのは、アラームとフィルタの組ごとの処理が、基準の大きさではほかの処理に埋もれて検出できないため。比を見るので runner の速さには左右されにくい。拾えるのは、元の構成の大きさで2乗の部分がその時間の4分の1ほどを超える退行で、それより小さい2乗はここでは検出できない。
図 SVG は Graphviz の表現であり LikeC4 UI の screenshot ではなく、アイコンを描かない。アイコン付きの確認は `diagram:png` の PNG（LikeC4 UI を Playwright の Chromium で撮影）で行う。Chromium は Playwright の配布元から取得し、AWS やクラウドへの publish は行わない。
`diagram:png` は、view ごとに描いたアイコンの数が LikeC4 の computed view でアイコンを持つノードの数と一致しないとき（30秒待っても揃わないとき）と、書く PNG を読み直して寸法が100px未満か色が16色未満のときに失敗する。PNG のピクセル比較はしない（runner のフォントや LikeC4 のレイアウトで揺れるため）。
diagram.yml は `api-lambda-dynamodb` の `index` view を `archive: false` で zip なしの artifact にも上げ、job summary にリンクを書く。この artifact は GitHub の実行ページからブラウザで画像として開ける（GitHub にログインした人だけ）。画像を PR や summary に埋め込むには公開 URL と `contents: write` が要るので、ここではしない。

## リリース

npm への公開は release.yml が npm の trusted publishing（OIDC）で行う。npm のトークンは発行せず、GitHub の secret にも置かない。
npmjs.com の tf-likec4 の Settings → Trusted publishing に、リポジトリ `watany-dev/tf-likec4`、workflow のファイル名 `release.yml`、environment `npm` を登録しておく（大文字小文字まで一致させる）。
GitHub の Settings → Environments の `npm` に承認者（Required reviewers）を設定し、承認するまで publish job が始まらないようにする。
`v*` のタグは ruleset で更新と削除を禁じ、公開したあとでタグを動かせないようにする。

release.yml は3つの job に分かれる。OIDC のトークンは同じ job のどのプロセスからも取り出せるので、トークンを持つ job では依存を入れず、テストも走らせない。公開する tarball も、テストを走らせる job では作らない。テストで動く依存が `lib/` や tarball を書き換えても、公開物に届かないようにするため。

- pack（contents:read だけ）: `npm ci --ignore-scripts` のあと `npm pack` で tarball を作る。動くのは `prepack` の `build:cli`（Node と tsc）と npm だけで、信頼するのは TypeScript と npm になる。tarball を artifact に上げ、名前と sha256 を job の output と summary に出す
- verify（contents:read だけ）: タグの commit が `origin/main` の祖先か、タグと `package.json` の version が一致するかを確かめ、`npm ci`、`npm run check` を行い、pack の tarball を `npm run pack:smoke -- --tarball <file>` で試す
- publish（id-token:write、environment `npm`）: artifact の tarball の sha256 が pack の output と一致するかを確かめて summary に出し、`npm publish <tarball> --ignore-scripts` で公開する。verify の中で artifact を上げ直されても、sha256 の照合で止まる。tarball をそのまま公開するので `prepack` は走らない。checkout は setup-node が読む `.nvmrc` だけ

artifact は30日残す。environment の承認を待てる上限（30日）より先に消えないようにするため。

1. `package.json` と `package-lock.json` の version を上げる PR を出し、main に入れる（`npm version <x.y.z> --no-git-tag-version`）
2. main で src 全体の mutation を確かめる（mutation.yml を手動で起動するか、手元で `npm run mutation -- --force`。手元では2時間以上かかる）
3. main の先頭に `v<x.y.z>` のタグを打って push する
4. `gh workflow run release.yml --ref v<x.y.z>` で起動し、pack と verify が通ったら environment `npm` の承認で公開する。タグ以外から起動した実行、main の履歴にないタグ、タグと version が合わない実行は verify で止まる
5. `gh release create v<x.y.z> --generate-notes` で GitHub Release を作る

最初の公開（v0.1.0）だけは、npm にパッケージがまだなく trusted publishing を登録できないので、メンテナが手元から `npm publish --access public` で公開する（provenance なし）。まだ公開していない。
