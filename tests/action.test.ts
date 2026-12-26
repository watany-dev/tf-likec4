import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { directory, planText, write } from "./cli-run.js";

const MODEL = "architecture/generated/model.c4";
const queue = (name: string) => `resource "aws_sqs_queue" "${name}" {}\n`;
const CLI = [
  process.execPath,
  resolve("node_modules/tsx/dist/cli.mjs"),
  resolve("bin/tf-likec4.ts"),
];

const git = (cwd: string, ...args: readonly string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

const run = (cwd: string, ...args: readonly string[]) =>
  spawnSync(CLI[0] as string, [...CLI.slice(1), ...args], { cwd, encoding: "utf8" });

/** Stands in for gh: gives back the ids in the file `known`, and keeps each request with its body. */
const GH = `#!/usr/bin/env bash
body=
for arg in "$@"; do case $arg in body=@*) body=\${arg#body=@} ;; esac; done
if [ -n "$GH_FAILS" ]; then echo "HTTP 403" >&2; exit 1; fi
if [ -z "$body" ]; then cat "$GH_DIR/known"; exit 0; fi
echo "$*" | sed 's/ -F body=.*//' >>"$GH_DIR/requests"
cp "$body" "$GH_DIR/body"
`;

/** A pull request that changes the diagram in `infra` from `before` to `after`, and the action's run on it. */
function pullRequest(before: string | undefined, after: string, env: NodeJS.ProcessEnv = {}) {
  const dir = directory({ "bin/gh": GH, "bin/known": "", "repo/infra/keep": "" });
  chmodSync(join(dir, "bin/gh"), 0o755);
  const repo = join(dir, "repo");
  const infra = join(repo, "infra");
  const commit = (text: string | undefined) => {
    if (text !== undefined) {
      write(infra, { "plan.json": planText(text) });
      expect(run(infra, "gen").status).toBe(0);
    }
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "--allow-empty", "-m", "x");
    return git(repo, "rev-parse", "HEAD");
  };
  git(repo, "init", "-q");
  const base = commit(before);
  commit(after);
  const summary = join(dir, "summary.md");
  write(dir, { "summary.md": "", "bin/known": env.KNOWN ?? "" });
  const action = () =>
    spawnSync("bash", [resolve("action/run.sh")], {
      cwd: infra,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(dir, "bin")}${delimiter}${process.env.PATH}`,
        GH_DIR: join(dir, "bin"),
        ARGS: "",
        MODEL,
        COMMAND: CLI.join(" "),
        COMMENT: "false",
        BASE_SHA: base,
        PR_NUMBER: "7",
        DIRECTORY: "infra",
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_REPOSITORY: "o/r",
        ...env,
      },
    });
  return {
    infra,
    action,
    summary: () => readFileSync(summary, "utf8"),
    sent: () =>
      existsSync(join(dir, "bin/requests"))
        ? {
            requests: readFileSync(join(dir, "bin/requests"), "utf8"),
            body: readFileSync(join(dir, "bin/body"), "utf8"),
          }
        : undefined,
  };
}

// The action runs on Linux and macOS runners, and on Windows ones in Git's bash; this drives it with sh tools.
describe.skipIf(process.platform === "win32")("the GitHub Action", () => {
  it("passes when check does, and shows what the pull request changes", () => {
    const { action, summary, sent } = pullRequest(queue("a"), queue("a") + queue("b"));
    const { status, stdout } = action();
    expect(status).toBe(0);
    expect(stdout).toContain("is up to date");
    expect(summary()).toContain(`<!-- tf-likec4: infra/${MODEL} -->\n## Diagram: \`${MODEL}\`\n`);
    expect(summary()).toContain('+ terraform.sqsQueueB: queue "b", aws_sqs_queue.b\n');
    expect(summary()).not.toContain("sqsQueueA");
    expect(sent()).toBeUndefined();
  });

  it("fails as check does, and still shows the change", () => {
    const { infra, action, summary } = pullRequest(undefined, queue("a"));
    write(infra, { "plan.json": planText(queue("other")) });
    const { status, stderr } = action();
    expect(status).toBe(1);
    expect(stderr).toContain("Fix: Run `tf-likec4 gen`");
    expect(summary()).toContain("check failed, so this may not be the diagram of the plan.");
    expect(summary()).toContain("1 added, 0 removed");
  });

  it("passes args on, and only checks outside of a pull request", () => {
    const { infra, action, summary } = pullRequest(undefined, queue("a"), {
      ARGS: "--plan  moved.json",
      BASE_SHA: "",
    });
    expect(action().stderr).toContain("Cannot read the plan moved.json");
    write(infra, { "moved.json": planText(queue("a")) });
    expect(action().status).toBe(0);
    expect(summary()).toBe("");
  });

  it("writes one comment, and updates it after that", () => {
    const first = pullRequest(undefined, queue("a"), { COMMENT: "true" });
    expect(first.action().status).toBe(0);
    expect(first.sent()).toEqual({
      requests: "api repos/o/r/issues/7/comments\n",
      body: first.summary(),
    });
    const next = pullRequest(undefined, queue("a"), { COMMENT: "true", KNOWN: "42\n43\n" });
    expect(next.action().status).toBe(0);
    expect(next.sent()?.requests).toBe("api -X PATCH repos/o/r/issues/comments/42\n");
  });

  it("passes when the token may not write a comment", () => {
    const { action, summary } = pullRequest(undefined, queue("a"), {
      COMMENT: "true",
      GH_FAILS: "1",
    });
    const { status, stdout } = action();
    expect(status).toBe(0);
    expect(stdout).toContain("::warning::tf-likec4 could not write its comment");
    expect(summary()).toContain("sqsQueueA");
  });

  it("cuts a comment that GitHub would not take, at the end of a line and with its block closed", () => {
    const many = Array.from({ length: 700 }, (_, i) => queue(`a_long_name_of_a_queue_number_${i}`));
    const { action, summary } = pullRequest(undefined, many.join(""));
    expect(action().status).toBe(0);
    expect(summary().length).toBeLessThan(60000);
    expect(summary()).toMatch(/aws_sqs_queue\.\w+_\d+\n```\n\nThe rest is too long to show\.\n$/);
    expect(summary().match(/```/g)).toHaveLength(2);
  });
});
