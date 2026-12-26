#!/usr/bin/env bash
# What action.yml runs: tf-likec4 check, then what the pull request changes in the diagram, for the job
# summary and, if asked for, one comment that later runs update. Exits as check does.
set -euo pipefail

read -r -a command <<<"$COMMAND"
read -r -a args <<<"$ARGS"
work=$(mktemp -d)
trap 'rm -r -- "$work"' EXIT

status=0
# The bash of macOS takes an empty array for one that is not set.
"${command[@]}" check ${args[@]+"${args[@]}"} || status=$?

if [ -n "${BASE_SHA:-}" ]; then
  # A checkout has the commit of the pull request alone unless fetch-depth says more.
  git cat-file -e "$BASE_SHA^{commit}" 2>/dev/null ||
    git fetch --quiet --no-tags --depth=1 origin "$BASE_SHA"
  # The diagram can be new in this pull request.
  git show "$BASE_SHA:./$MODEL" >"$work/base.c4" 2>/dev/null || : >"$work/base.c4"
  [ -e "$MODEL" ] && cp -- "$MODEL" "$work/head.c4" || : >"$work/head.c4"
  marker="<!-- tf-likec4: $DIRECTORY/$MODEL -->"
  {
    echo "$marker"
    echo "## Diagram: \`$MODEL\`"
    echo
    [ "$status" -eq 0 ] || printf 'check failed, so this may not be the diagram of the plan. See the log of the job.\n\n'
    "${command[@]}" diff "$work/base.c4" "$work/head.c4"
  } >"$work/body.md"
  # GitHub takes a comment of up to 65,536 characters.
  if [ "$(wc -c <"$work/body.md")" -gt 60000 ]; then
    head -c 59000 "$work/body.md" | sed '$d' >"$work/short.md"
    printf '```\n\nThe rest is too long to show.\n' >>"$work/short.md"
    mv -- "$work/short.md" "$work/body.md"
  fi
  cat -- "$work/body.md" >>"$GITHUB_STEP_SUMMARY"
  if [ "$COMMENT" = true ]; then
    comments="repos/$GITHUB_REPOSITORY/issues/$PR_NUMBER/comments"
    known=$(MARKER=$marker gh api --paginate "$comments?per_page=100" \
      --jq '.[] | select(.user.type == "Bot" and (.body | startswith(env.MARKER))) | .id' | sed -n 1p) || known=
    if [ -n "$known" ]; then
      request=(-X PATCH "repos/$GITHUB_REPOSITORY/issues/comments/$known")
    else
      request=("$comments")
    fi
    # The token of a pull request from a fork cannot write; the summary has the same text.
    gh api "${request[@]}" -F "body=@$work/body.md" >/dev/null ||
      echo "::warning::tf-likec4 could not write its comment on the pull request."
  fi
fi
exit "$status"
