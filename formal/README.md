# 独立した tla-ts サブプロジェクト

ルートとは別の `package.json` / `package-lock.json` / strict tsconfig を持つ。
Java や AWS アカウントは不要。Node 24.11+ が必要。

```sh
cd formal
npm ci
npm run typecheck
npm run check
npm test
```

`src/*.ts` を tla-ts（コマンド名は `tla`）が TLA+/cfg に変換し、有限状態を全探索する。
公開された状態変更関数は action、boolean 関数は invariant。
`src/*.tla` / `src/*.cfg` は生成物（gitignore）。手編集しない。
`npm test` は型検査とモデル検査の後、仕様にわざと誤りを入れた9つの一時コピーを検査し、決めた不変条件に反例が出たときだけ成功とする。
どのモデルにも、いつも有効な action があるか、最初に戻る action があるので、deadlock 検査は無効化しない。liveness/fairness は主張しない。

## 図と構成を揃える手順（`src/deployment.ts`）

図と Terraform の構成を揃える手順の抽象モデル。PR で `.tf` を直し、plan を作り、`gen` で図を作り、CI で `check` し、マージし、適用する。
状態は、何番目の構成から作ったか（ブランチの `.tf`、`plan.json`、`model.c4`、main の `.tf` と図、AWS の実物）と、図を手で編集したか、いまの状態で `check` を通ったか。
構成は3つ（まだ plan していない・plan した・適用した、がすべて違う場合を表せる最小の数）、アクションは8つ、到達可能な状態は67。

- `MainDiagramIsOfMainConfig`（INV-22）: main の図は、いつも main の構成の図。
- `CheckedMeansCurrent`（INV-22）: `check` を通ったなら、図はいまの `.tf` の図で、手編集されていない。
- `ApplyKeepsMainCurrent`（INV-7）: 適用したあとで同じ `.tf` を plan し直しても、main の図のまま。適用だけで `check` が失敗することはない。
- 入れる誤りは、`gen` が適用後にしか分からないことを図に出す、`check` が古い plan を読む、`check` が図を比べない、`check` なしでマージする、の4つ。

モデルの仮定は、CI の `check` がそのブランチの `.tf` から作った plan を読むこと。古い `plan.json` を渡せば `check` は古い図を通す（2つめの誤りがその反例）。README の「CI での使い方」が plan を同じ job で作る理由はこれ。

生成器がこのモデルの `gen` のとおり、plan の構成だけで決まり適用の有無によらないこと（INV-7）と、`check` が違いを見つけること（INV-22）は、実際のコードに対する PBT が検査する。
プログラムと仕様の refinement 証明ではない。適用の途中の失敗と、手での変更（drift）は対象外。いつかマージされる・適用されることは示さない。

## 並行する PR（`src/merge.ts`）

構成と図を1つずつ変える PR が2本あり、1つの main にマージされる。到達可能な状態は23。

- `MainDiagramIsOfMainConfig`（INV-22）: どの順で更新・`gen`・`check`・マージをしても、main の図は main の構成の図。
- 仮定は、`check` がマージ後の構成と図を見ること（GitHub が PR で checkout する merge commit）と、マージするのは**いまの main に対して** `check` を通ったものだけであること。
  後のほうは GitHub の設定（ブランチを最新にすることの必須化か merge queue）で守る。README の「CI での使い方」に書いてある。
- main が進んだ後の Git のマージは2つの図の行を混ぜるので、どの構成の図でもないと仮定する。たまたま正しい図になる場合や、衝突で止まる場合は数えない。
- 入れる誤りは、前の main に対する `check` のままマージする、`check` がブランチだけを見る、の2つ。1つめは、キューを足す PR と、それを ARN で許可する PR で、実際の Git と `check` でも起きる。

## `watch`（`src/watch.ts`）

`gen` が plan と `.tf` を順に、ファイルの状態（更新時刻・大きさ・inode）を記録してから読み、`model.c4` を書いて待つ。どの段階の間でも、人とツールがファイルを変える。
ファイルは2つ、変更はそれぞれ3回まで、到達可能な状態は6,161。

- `WaitSeesEveryChange`（INV-34）: 待っている間、読んだ内容はいまの内容と同じか、次の確認で違うと分かる。
- 仮定は、変更のたびにファイルの状態が前と違うものになること。更新時刻が秒単位のファイルシステムで、同じ秒に同じ大きさで上書きされた変更は見分けられない。
  状態を記録するときになかったファイルが、その直後の読み込みまでにでき、後で消えたときも、状態は元に戻るので見分けられない。
- 0.3秒の間隔は、確認の間に何回でも変更が入ることとして表す。いつか追いつくことは示さない。
- 入れる誤りは、`gen` の後に状態を記録して更新時刻で変更を見分ける（この検査の前の実装）、読んでから状態を記録する、確認のたびに読んだときの状態を忘れる、の3つ。
- 実際の `watch` は `tests/watch.pbt.test.ts` が、上書き・`mv`・削除・未来の時刻をいろいろな時点で起こして検査する。

## 生成器の純粋関数は別の検査

共有できる設定を使う側の要素にまとめる処理（INV-17）は状態を持たない純粋関数なので、このサブプロジェクトの手書きモデルではなく、
実際の `src/core/fold.ts` に小さい入力を全通り入れる `npm run verify:fold`（ルートの `scripts/verify-fold.ts`）で検査する。
手順は `.claude/skills/verify-fold/SKILL.md`。
ARN の照合は、`src/core/names.ts` の表を読み込む `npm run verify:arn`（ルートの `scripts/verify-arn.ts`、Z3）で検査する。手順は `.claude/skills/verify-arn/SKILL.md`。
