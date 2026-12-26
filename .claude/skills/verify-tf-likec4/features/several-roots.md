# 複数の root module と環境

## Sub-features

- root module ごとに LikeC4 の module が1つでき、`terraform_remote_state` をまたぐ関係が出る。
- 環境ごとのデプロイ図に、その環境にある要素だけが並ぶ。

## How to get to it (user POV)

`--plan prod/app=app.json --plan prod/network=network.json` か、設定の `plans`。

## Driving it with drive.sh

`drive.sh several-roots`。`fixtures/multi-root` を、設定の `plans` と、`--plan`・`--source` の両方で動かし、同じ `model.c4` になることと、`deployment view prod`・`deployment view staging` があることを確かめる。

## Gotchas

- `--plan` で動かすときは `--source` を root module ごとに渡す。plan が別のフォルダにあると、`.tf` は自動では見つからない。
- 設定に `title` があると図が変わるので、`--plan` の側にも同じ設定を使う。
