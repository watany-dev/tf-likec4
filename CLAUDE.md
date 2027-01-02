# CLAUDE.md — tf-likec4

steering・必須ルール・コマンドは AGENTS.md にまとめ、ここでは import するだけにする。Claude Code 固有の設定だけをこのファイルに書く。

@AGENTS.md

## エージェントワークフロー（pstack）

poteto の pstack（upstream は `cursor/plugins` の `pstack/`）を、2 つの経路で使えるようにしている。

- 手元の Claude Code: `.claude/settings.json` で plugin（`pstack@cursor-plugins`）を有効にしている。フォルダを信頼すると、マーケットプレイスと plugin の導入を求められる。
- クラウドのセッションとプロジェクトのスレッド: リポジトリの設定にある plugin は読み込まれない。代わりに、本体の写しを `.claude/pstack/` に置き、
  `/pstack:poteto-mode` の入口を `.claude/commands/pstack/` に置いている。`/pstack:<name>` が見つからないときは、`.claude/pstack/skills/<name>/SKILL.md` を読んで従う。

`.claude/pstack/` は手編集しない。`npm run pstack:update` で上流の最新に入れ替え（`-- <commit>` でバージョンを指定）、差分をレビューする。取り込んだ commit は `.claude/pstack/UPSTREAM` にある。

使い方と決まり:

- 初回だけ `/pstack:setup-pstack` でモデルと推論予算を選ぶ。結果は `~/.claude/rules/pstack-models.md`（ユーザー側）に書かれる。
  モデル設定をこのリポジトリや CLAUDE.md に書かない。
- 非自明な作業は `/pstack:poteto-mode <やりたいこと>` から始め、playbook に従う。迷ったら `/pstack:poteto-help`。
- 優先順位は、AGENTS.md の必須ルール > pstack の skill・playbook。pstack が Cursor 専用機能（Bugbot、Automations など）を
  要求したら、その手順は飛ばして理由を 1 行残す。
- pstack が書く PR・コミットも conventional commits とし、AGENTS.md の「必要環境とコマンド」の検証を push 前に実行する。
