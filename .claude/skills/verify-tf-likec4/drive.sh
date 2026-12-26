#!/usr/bin/env bash
# Drives the built CLI as a user does, in folders of its own, and keeps what it printed as evidence.
# Usage: drive.sh doctor | all | <feature>…   (features/README.md lists them)
set -u
repo=$(cd "$(dirname "$0")/../../.." && pwd)
cli=$repo/lib/bin/tf-likec4.js
evidence=$repo/reports/verify-cli
features=(gen-check explain several-roots root config init watch diff errors)
model=architecture/generated/model.c4
work=
failures=0

doctor() {
  node -e 'const [a, b] = process.versions.node.split("."); if (a !== "24" || b < 11) { console.error(`Node.js 24.11 or later of 24 is needed, not ${process.versions.node}`); process.exit(1); }' || return 1
  if [ ! -f "$cli" ] || [ -n "$(find "$repo/src" "$repo/bin" -name '*.ts' -newer "$cli" -print -quit)" ]; then
    echo "lib/ is missing or older than src/. Run: npm run build:cli" >&2
    return 1
  fi
  node "$cli" --help >/dev/null || return 1
  echo "ready: $cli with Node.js $(node --version)"
}

# Runs the CLI in the current folder; $status and $output are of the last run.
run() {
  output=$(node "$cli" "$@" 2>&1)
  status=$?
  printf '$ tf-likec4 %s\n%s\n[exit %s]\n\n' "$*" "$output" "$status" >>"$log"
}

# expect <what> <command…>: the command must succeed.
expect() {
  local what=$1
  shift
  if "$@"; then echo "ok: $what" | tee -a "$log"
  else
    echo "FAILED: $what" | tee -a "$log"
    failures=$((failures + 1))
  fi
}
exits() { [ "$status" -eq "$1" ]; }
prints() { grep -qF -- "$1" <<<"$output"; }
lacks() { ! prints "$1"; }
lacks_in() { ! has "$1" "$2"; }
has() { grep -qF -- "$2" "$1"; }
files() { find . -type f | LC_ALL=C sort; }
fixture() { cp -R "$repo/fixtures/$1/." "${2:-.}"; }

gen-check() {
  fixture orders
  run gen
  expect "gen exits 0" exits 0
  expect "model.c4 is the golden" cmp -s "$model" expected/model.c4
  local before
  before=$(files)
  run check
  expect "check exits 0 for it" exits 0
  sed 's/^  tag generated$/  tag changed/' expected/model.c4 >"$model"
  run check
  expect "check exits 1 after an edit" exits 1
  expect "it names the line" prints "first difference at line"
  expect "it gives the command that fixes it" prints 'Fix: Run `tf-likec4 gen`'
  expect "check wrote nothing" [ "$before" = "$(files)" ]
  run gen
  run check
  expect "that command fixes it" exits 0
  printf 'views {\n  view mine {\n    include terraform.gone\n  }\n}\n' >architecture/views.c4
  run check
  expect "check exits 1 for a view of an element that is gone" exits 1
  expect "it names the file and the line" prints "architecture/views.c4:3"
}

explain() {
  fixture orders
  run explain terraform.apiLambdaFunctionApi terraform.dynamodbTableOrders
  expect "a relation has its evidence" prints "dynamodb:GetItem"
  run explain module.worker.aws_iam_role.worker
  expect "a resource that is no box says why" prints "not drawn: aws_iam_role is no box"
  run explain terraform.apiLambdaFunction
  expect "an unknown id exits 2" exits 2
  expect "it names what is near" prints "Did you mean"
  expect "explain wrote nothing" [ ! -e architecture ]
}

several-roots() {
  fixture multi-root
  run gen
  expect "gen with plans of the config exits 0" exits 0
  expect "model.c4 is the golden" cmp -s "$model" expected/model.c4
  expect "each environment has a view" has "$model" "deployment view prod"
  expect "each environment has a view" has "$model" "deployment view staging"
  printf 'export default { title: { "app.lambdaFunctionApp": "App" } };\n' >title.config.ts
  run gen --config title.config.ts --out other/generated \
    --plan prod/network=plans/prod/network.json --plan prod/app=plans/prod/app.json \
    --plan staging/network=plans/staging/network.json --plan staging/app=plans/staging/app.json \
    --source network=network --source app=app
  expect "the same plans by --plan give the same" cmp -s other/generated/model.c4 expected/model.c4
}

root() {
  mkdir -p envs/orders envs/containers node_modules/orders
  fixture orders envs/orders
  fixture containers envs/containers
  fixture orders node_modules/orders
  run gen --root .
  expect "gen --root exits 0" exits 0
  for name in orders containers; do
    expect "$name has its golden" cmp -s "envs/$name/$model" "envs/$name/expected/model.c4"
  done
  expect "node_modules is left alone" [ ! -e node_modules/orders/architecture ]
  echo "// edited" >>"envs/orders/$model"
  run check --root envs
  expect "check --root exits 1 when one differs" exits 1
  expect "it names that one" prints "orders: tf-likec4: architecture/generated/model.c4 is out of date"
  expect "it reports the other too" prints "containers: "
}

config() {
  fixture orders
  cat >tf-likec4.config.ts <<'CONFIG'
export default {
  rename: { "module.api.aws_lambda_function.api": "orderApi" },
  title: { "terraform.orderApi": "Order API" },
  relations: { minConfidence: "high" },
};
CONFIG
  run gen
  expect "gen exits 0" exits 0
  expect "the element has its new id and title" has "$model" "orderApi = function 'Order API'"
  expect "no relation is below high" lacks_in "$model" "confidence 'medium'"
  run check
  expect "check exits 0 for it" exits 0
  echo 'export default { rename: { "aws_lambda_function.gone": "x" } };' >tf-likec4.config.ts
  run gen
  expect "a key that names nothing exits 2" exits 2
}
init() {
  fixture orders
  run init
  expect "init exits 0" exits 0
  expect "it writes a config file" [ -s tf-likec4.config.ts ]
  expect "it writes views.c4" [ -s architecture/views.c4 ]
  run gen
  run check
  expect "check exits 0 with both" exits 0
  echo "// mine" >architecture/views.c4
  run init
  expect "a second init leaves a file alone" has architecture/views.c4 "// mine"
}

# Waits up to 10 s for a command to succeed.
until_ok() {
  for _ in $(seq 100); do
    "$@" && return
    sleep 0.1
  done
  return 1
}

watch() {
  fixture orders
  node "$cli" watch >watched.txt 2>&1 &
  local watcher=$!
  expect "watch writes model.c4" until_ok cmp -s "$model" expected/model.c4
  echo 'export default { title: { "terraform.sqsQueueOrders": "Watched" } };' >tf-likec4.config.ts
  expect "and again after a change of the config file" until_ok has "$model" "'Watched'"
  expect "it goes on after that" kill -0 "$watcher"
  kill "$watcher"
  wait "$watcher" 2>/dev/null
  printf '$ tf-likec4 watch\n%s\n\n' "$(cat watched.txt)" >>"$log"
}

diff() {
  fixture orders
  run gen
  sed 's/^      icon aws:lambda$/      icon aws:ec2/; s/= queue .orders./= topic '"'orders'"'/' "$model" >old.c4
  run diff old.c4
  expect "diff exits 0" exits 0
  expect "it shows what it was" prints '- terraform.sqsQueueOrders: topic "orders"'
  expect "it shows what it is" prints '+ terraform.sqsQueueOrders: queue "orders"'
  expect "it shows nothing else" prints "Elements: 0 added, 0 removed, 1 changed. Relations: 0 added, 0 removed, 0 changed."
  run diff "$model"
  expect "a diagram does not differ from itself" prints "The diagram does not change."
}

errors() {
  wrong() {
    local what=$1
    shift
    run "$@"
    expect "$what exits 2" exits 2
    expect "$what says how to fix it" prints "Fix: "
    expect "$what prints no stack trace" lacks "    at "
  }
  wrong "no plan" gen
  printf 'PK\003\004' >tfplan
  wrong "a plan file" gen --plan tfplan
  echo '{' >broken.json
  wrong "broken JSON" gen --plan broken.json
  echo '{}' >other.json
  wrong "other JSON" gen --plan other.json
  run gen --plans other.json
  expect "an unknown option exits 2" exits 2
  expect "it shows the usage" prints "Usage: tf-likec4"
  expect "nothing is written" [ ! -e architecture ]
}

drive() {
  work=$(mktemp -d)
  log=$evidence/$1.txt
  : >"$log"
  echo "== $1"
  cd "$work" || exit 1
  "$1"
  printf '\nfiles:\n%s\n' "$(files)" >>"$log"
  cd "$repo" || exit 1
  # Only the folder that mktemp made for this run.
  rm -r -- "$work"
}

case "${1:-}" in
doctor) doctor ;;
"") echo "Usage: drive.sh doctor | all | ${features[*]}" >&2 && exit 2 ;;
*)
  doctor || exit 1
  mkdir -p "$evidence"
  [ "$1" = all ] && set -- "${features[@]}"
  for feature in "$@"; do
    case " ${features[*]} " in
    *" $feature "*) drive "$feature" ;;
    *) echo "No feature $feature; there are: ${features[*]}" >&2 && exit 2 ;;
    esac
  done
  echo "evidence: $evidence"
  if [ "$failures" -gt 0 ]; then
    echo "$failures failed" >&2
    exit 1
  fi
  ;;
esac
