# 図の差分

## Sub-features

- 2つの `model.c4` の、増えた・減った・変わった要素と関係を Markdown で出す。差があっても終了コード0。
- GitHub Action（`action.yml`）が、PR の base との差分を job summary とコメントに出す。

## How to get to it (user POV)

`git show origin/main:architecture/generated/model.c4 > old.c4` の後、`npx tf-likec4 diff old.c4`。

## Driving it with drive.sh

`drive.sh diff`。要素の kind を1つ変えた図と比べ、その1行だけが前後で出ること、自分自身との差がないことを確かめる。
Action は `tests/action.test.ts` が、使い捨ての git リポジトリと偽の `gh` で動かす。本物の runner では ci.yml の check job が動かす。

## Gotchas

- ID を変える `rename` は、削除と追加として出る。
