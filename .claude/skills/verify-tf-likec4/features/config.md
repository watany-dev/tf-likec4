# 設定ファイル

## Sub-features

- `rename`・`title`・`describe`・`relations.minConfidence`・`plans`。
- 未知のキーと、該当するリソースのないキーは、近い候補を示して終了コード2。

## How to get to it (user POV)

`plan.json` と同じディレクトリに `tf-likec4.config.ts` を置く。

## Driving it with drive.sh

`drive.sh config`。`fixtures/orders` に `rename` と `title` を書いた設定を足し、`model.c4` に新しい ID とタイトルが出て `check` が通ること、間違ったアドレスの `rename` が終了コード2になることを確かめる。

## Gotchas

- `import { defineConfig } from "tf-likec4"` は npm で入れた場所でしか解決できない。`drive.sh` はオブジェクトをそのまま export する。型の検査は `npm run pack:smoke` で検査する。
