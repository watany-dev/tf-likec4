# 根拠の表示

## Sub-features

- 要素の ID かアドレスで、kind・入ったリソース・関係を出す。
- 2つ渡すと、その間の関係の via・確度・根拠を出す。
- 図に出ていないリソースは、どの要素に入ったか、なぜ描かないかを出す。

## How to get to it (user POV)

図で気になった矢印の両端の ID か、Terraform のアドレスを `npx tf-likec4 explain` に渡す。

## Driving it with drive.sh

`drive.sh explain`。`fixtures/orders` で、関係の根拠に `dynamodb:GetItem` が出ること、IAM ロールが `not drawn` と理由つきで出ること、ない名前なら終了コード2と `Did you mean` が出ることを確かめる。

## Gotchas

- module の中のリソースは `module.<名前>.` まで要る。省くと近い候補を出して終わる。
