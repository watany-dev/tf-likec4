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

`src/deployment.ts` を tla-ts 0.0.14（コマンド名は `tla`）が TLA+/cfg に変換し、有限状態を全探索する。
公開された状態変更関数は action、boolean 関数は invariant。
`Deployment.tla` / `Deployment.cfg` は生成物（gitignore）。手編集しない。

## 仕様・検査範囲

図と Terraform の構成を揃える手順の抽象モデル。PR で `.tf` を直し、plan を作り、`gen` で図を作り、CI で `check` し、マージし、適用する。
状態は、どの版の構成から作ったかの番号（ブランチの `.tf`、`plan.json`、`model.c4`、main の `.tf` と図、AWS の実物）と、図を手で編集したか、いまの状態で `check` を通ったか。
構成は3版（まだ plan していない・plan した・適用した、がすべて違う場合を表せる最小の数）、アクションは8つ、到達可能な状態は67。

- `MainDiagramIsOfMainConfig`（INV-22）: main の図は、いつも main の構成の図。
- `CheckedMeansCurrent`（INV-22）: `check` を通ったなら、図はいまの `.tf` の図で、手編集されていない。
- `ApplyKeepsMainCurrent`（INV-7）: 適用したあとで同じ `.tf` を plan し直しても、main の図のまま。適用だけで `check` が失敗することはない。
- `npm test` は型検査とモデル検査の後、仕様か手順を1か所ずつ壊した4つの一時コピーを検査し、決めた不変条件に反例が出たときだけ成功とする。
  壊し方は、`gen` が適用後にしか分からないことを図に出す、`check` が古い plan を読む、`check` が図を比べない、`check` なしでマージする、の4つ。
- 全状態に有効な action があるため deadlock 検査は無効化しない。
- liveness/fairness は主張しない。いつかマージされる・適用されることは示さない。

モデルの仮定は、CI の `check` がそのブランチの `.tf` から作った plan を読むこと。古い `plan.json` を渡せば `check` は古い図を通す（2つめの壊し方がその反例）。README の「CI での使い方」が plan を同じ job で作る理由はこれ。

生成器がこのモデルの `gen` のとおり、plan の構成だけで決まり適用の有無によらないこと（INV-7）と、`check` が違いを見つけること（INV-22）は、実際のコードに対する PBT が検査する。
プログラムと仕様の refinement 証明ではない。並行する PR 同士のマージ、適用の途中の失敗、手での変更（drift）は対象外。

## 生成器の畳み込みは別の検査

共有できる設定の畳み込み（INV-17）は状態を持たない純粋関数なので、このサブプロジェクトの手書きモデルではなく、
実際の `src/core/fold.ts` に小さい入力を全通り入れる `npm run verify:fold`（ルートの `scripts/verify-fold.ts`）で検査する。
手順は `.claude/skills/verify-fold/SKILL.md`。
