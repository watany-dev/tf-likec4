# 変更のたびに生成

## Sub-features

- 始めに1回 `gen` し、plan・`.tf`・設定ファイルの変更ごとに繰り返す。エラーでも止まらない。

## How to get to it (user POV)

`npx likec4 start architecture` と並べて `npx tf-likec4 watch`。止めるのは Ctrl+C。

## Driving it with drive.sh

`drive.sh watch`。起動して `model.c4` ができるのを待ち、設定の `title` を足して図が変わるのを待ち、自分が起動したプロセスだけを止める。

## Gotchas

- 変化に気づくまで最大0.6秒ほどかかる。すぐに見ると前の図のまま。
- `terraform plan` は実行しない。
