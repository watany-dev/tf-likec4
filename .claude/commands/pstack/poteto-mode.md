---
description: pstack の poteto-mode で作業を進める。tf-likec4 の機能追加・バグ修正・リファクタリング・調査など、非自明な作業を始めるときに使う。
argument-hint: <やりたいこと>
---

このリポジトリに取り込んだ pstack の poteto-mode で、次の作業を進める。引数が空なら、会話で頼まれている作業を対象にする。

$ARGUMENTS

`<pstack>` はこのリポジトリの `.claude/pstack` の絶対パス。セッションの作業フォルダがリポジトリの外のこともあるので、先に絶対パスを確かめる。

1. `<pstack>/docs/harness/claude-code.md` を読む。skill に出てくる Cursor の名前を Claude Code の名前に読み替える表がある。
2. `<pstack>/skills/poteto-mode/SKILL.md` を読み、作業に合う playbook を `<pstack>/skills/poteto-mode/playbooks/` から選んで、手順どおりに進める。
3. ほかの pstack の skill は、`Skill` ツールではなく `<pstack>/skills/<name>/SKILL.md` を読んで使う。

plugin として入っていないので、次だけ読み替える。

- サブエージェントの `pstack:poteto-agent` と `pstack:comment-sicko` は、使えなければ `general-purpose` で起動し、依頼文の先頭で `<pstack>/agents/<name>.md` を読ませる。`poteto-agent` には `<pstack>/skills/poteto-mode/SKILL.md` の絶対パスも渡す。
- 役割ごとのモデルを決める `~/.claude/rules/pstack-models.md` が無ければ、読み替えの表の既定で進める。`setup-pstack` は求めない。
- `cursor-team-kit` の skill（`/deslop`、`control-cli` など）は無い。CLI を動かす確認は `verify-tf-likec4` で代え、ほかは飛ばして理由を1行残す。

AGENTS.md のハードルールと、実行環境の決まり（ブランチ、PR の書き方など）は pstack より優先する。
