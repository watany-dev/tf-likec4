# フォルダをまとめて実行する

## Sub-features

- `<dir>` の下の `plan.json` か `tf-likec4.config.ts` のあるフォルダごとに実行し、行の頭にフォルダ名を付ける。
- 終了コードはフォルダごとの最大値。

## How to get to it (user POV)

モノレポの親フォルダで `npx tf-likec4 gen --root envs`。

## Driving it with drive.sh

`drive.sh root`。2つの fixture を並べ、`gen --root` の後の `model.c4` が各 `expected/model.c4` と一致し、片方だけ壊すと `check --root` が1で、壊していないほうも報告することを確かめる。

## Gotchas

- `node_modules` と `.` で始まるフォルダは探さない。Terraform の plan でない `plan.json` も数えない。
