# 雛形を作る

## Sub-features

- `tf-likec4.config.ts` と、`--out` の親の `views.c4` を書く。あるファイルは変えない。

## How to get to it (user POV)

使い始めるときに、plan を置くフォルダで `npx tf-likec4 init`。

## Driving it with drive.sh

`drive.sh init`。`init` の後の `gen` と `check` が通ること、2回目の `init` が手で書いた `views.c4` を変えないことを確かめる。

## Gotchas

- 雛形のコメントを外した設定と LikeC4 が動くことは `tests/cli.test.ts` で検査する。雛形を変えたら両方実行する。
