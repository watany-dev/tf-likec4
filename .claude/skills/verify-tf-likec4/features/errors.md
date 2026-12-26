# 入力の誤り

## Sub-features

- plan がない、plan ファイルそのもの（zip）、JSON でない、plan でない JSON、知らないオプション。
- どれも終了コード2。plan の誤りは `Fix:` の行が直し方を、オプションの誤りは使い方を示す。

## How to get to it (user POV)

`plan.json` を作り忘れる、`terraform show` を通さずに plan ファイルを渡す、など。

## Driving it with drive.sh

`drive.sh errors`。上の5つを動かし、終了コード2、`Fix:` の行（オプションの誤りは `Usage:`）、stack trace がないこと、何も書かれないことを確かめる。

## Gotchas

- 終了コード1は `check` の「違いがある」だけに使う。入力の誤りが1になっていたらバグ。
