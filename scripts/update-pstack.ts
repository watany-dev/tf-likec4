import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";

// Copies pstack's Claude Code tree from cursor/plugins into .claude/pstack, unmodified, and records the commit.
// With no argument it takes the newest main; with a commit it takes that one, so a copy can be reproduced.
const UPSTREAM = "https://github.com/cursor/plugins";
const TREE = "harness/pstack/claude-code";
const target = join(import.meta.dirname, "../.claude/pstack");

/** Only pstack's own development and its illustrated guide use these; they are most of the tree. */
const LEFT_OUT = ["skills/statechart/scripts/test", "docs/guide/images"];

const clone = mkdtempSync(join(tmpdir(), "tf-likec4-pstack-"));
const git = (...args: string[]) =>
  execFileSync("git", ["-C", clone, ...args], { encoding: "utf8" }).trim();

try {
  git("init", "--quiet");
  git("fetch", "--quiet", "--depth=1", UPSTREAM, process.argv[2] ?? "main");
  git("checkout", "--quiet", "FETCH_HEAD");
  const source = join(clone, TREE);
  // Read before the old copy goes, so that a moved upstream tree fails here and leaves it alone.
  const { version } = JSON.parse(readFileSync(join(source, "plugin.json"), "utf8")) as {
    version: string;
  };
  rmSync(target, { recursive: true, force: true });
  cpSync(source, target, {
    recursive: true,
    filter: (path) => !LEFT_OUT.includes(relative(source, path).split(sep).join("/")),
  });
  const commit = git("rev-parse", "HEAD");
  writeFileSync(join(target, "UPSTREAM"), `${UPSTREAM}/tree/${commit}/${TREE}\n`);
  console.log(`pstack ${version} (${commit})`);
} finally {
  rmSync(clone, { recursive: true, force: true });
}
