# 図の生成と検査

## Sub-features

- `gen` は `plan.json` から `architecture/generated/model.c4` を書く。
- `check` は同じ生成をして比べ、違えば終了コード1と `Fix:` の行を出す。一致したら `architecture/` を LikeC4 で読む。
- `.tf` が同じディレクトリにあれば読んで、`locals` などを補う。

## How to get to it (user POV)

`terraform show -json tfplan > plan.json` の後、同じフォルダで `npx tf-likec4 gen` と `npx tf-likec4 check`。

## Driving it with drive.sh

`drive.sh gen-check`。`fixtures/orders` を写し、次を確かめる。

1. `gen` が終了コード0で、`model.c4` が `expected/model.c4` と一致する。
2. `check` が終了コード0で、何も書かない。
3. `model.c4` の1行を変えると `check` が1で、`first difference at line` と `Fix: Run` を出す。その `gen` を実行すると `check` が0に戻る。
4. 手書きのビューが、ない ID を参照すると `check` が1で、ファイルと行を出す。

## Gotchas

- `check` の2段目は likec4 を使うので約1秒かかる。
- `.tf` を写し忘れると plan だけで読み、警告が出て図も変わる。
