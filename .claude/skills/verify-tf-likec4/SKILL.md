---
name: verify-tf-likec4
description: tf-likec4 の CLI（gen・check・explain・--root・設定ファイル）を、利用者と同じようにビルド済みの実物で動かし、出力・終了コード・書かれたファイルを証拠として残す。CLI の挙動を変えたとき、テストだけでなく実物で確かめたいときに使う。
---

# tf-likec4 を実物で動かして確かめる

対象は CLI だけ（`lib/bin/tf-likec4.js`）。サーバーもポートもないので、起動は「ビルドして、使い捨てのフォルダで1回ずつ動かす」になる。同時に実行しても干渉しない。

## 起動

```sh
npm ci              # 初回だけ
npm run build:cli   # lib/ に出力。src を変えたら毎回
```

`tsx` で動かす `npm run cli` は開発用。利用者が動かすのは `lib/` なので、証拠はそちらで取る。

## 動かせる状態かを見る（doctor）

```sh
.claude/skills/verify-tf-likec4/drive.sh doctor
```

Node のバージョン、`lib/` が `src/` より新しいか、`--help` が動くかだけを見る。何も書かない。様子がおかしいときは最初にこれを実行する。

## 動かす

```sh
.claude/skills/verify-tf-likec4/drive.sh all          # 下の全機能
.claude/skills/verify-tf-likec4/drive.sh gen-check    # 1つだけ
```

機能ごとに、fixture を一時フォルダへ写し、コマンドを実行し、終了コードと書かれたファイルを期待と比べる。1つでも違えば終了コード1。
機能の一覧と、手で動かすときの手順・見るところは [features/](features/README.md)。
変更した機能が一覧にないときは、`features/` に1ファイルと `drive.sh` に1関数を足してから証明する。

## 証拠

`reports/verify-cli/<機能>.txt`（コミットしない）に、コマンド・stdout・stderr・終了コード・書かれたファイルの一覧を残す。証拠に数えるための条件:

- `src/core` の関数を直接呼ばず、コマンドラインから動かしたもの。
- 結果のファイルも見たもの。`gen` なら `model.c4` ができて LikeC4 が読めること（`check` が通ること）、`check`・`explain` なら何も書かれていないこと。
- 失敗するケースも実行したもの。`check` は通ることだけでなく、図を1行変えたら失敗することまで見る。
- Terraform を実際に動かした確認が要るなら `npm run plan:check`。`drive.sh` は記録済みの plan を使うだけで、Terraform を動かさない。

## 後片付け

`drive.sh` は自分が作った一時フォルダだけを消し、証拠は残す。常駐するものは起動しない。

## 保守

CLI のオプションか出力を変えたら、同じ PR で `features/` と `drive.sh` を直す。機能の一覧が古いと気づいたら `/pstack:maintain-verification-skill`。
