import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { afterAll } from "vite-plus/test";
import { main } from "../src/cli/main.js";
import { planJson } from "./plans.js";

/** A path as the CLI prints it, with `/` on every OS. */
export const slashed = (path: string) => path.replaceAll(sep, "/");

const parent = mkdtempSync(join(tmpdir(), "tf-likec4-test-"));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

/** The text of the plan.json of a root module's configuration. */
export const planText = (configuration: string) =>
  JSON.stringify(planJson({ modules: { "": configuration } }));

/** A new directory with the files, removed after the tests of the file. */
export function directory(files: Readonly<Record<string, string | Buffer>> = {}): string {
  const dir = mkdtempSync(join(parent, "case-"));
  write(dir, files);
  return dir;
}

export function write(dir: string, files: Readonly<Record<string, string | Buffer>>): void {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
}

/** Runs the CLI in `cwd`. */
export async function cli(cwd: string, ...args: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io = { stdout: (line: string) => out.push(line), stderr: (line: string) => err.push(line) };
  return { code: await main(args, io, cwd), out, err };
}

/** The words that POSIX sh splits a command of plain and single-quoted text into. */
function shellWords(command: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  for (const [, quoted, escaped, plain, space] of command.matchAll(
    /'([^']*)'|\\(.)|([^\s'\\]+)|(\s+)/gs,
  ))
    if (space === undefined) word = (word ?? "") + (quoted ?? escaped ?? plain ?? "");
    else if (word !== undefined) {
      words.push(word);
      word = undefined;
    }
  return word === undefined ? words : [...words, word];
}

/** The arguments of the `tf-likec4` command that the Fix line of a stale model.c4 says to run. */
export function fixCommand(stderr: readonly string[]): string[] {
  const command = /\nFix: Run `(.*)` and commit the result\.$/s.exec(stderr.join("\n"))?.[1];
  if (command === undefined) throw new Error(`no Fix: Run line in ${JSON.stringify(stderr)}`);
  const [bin, ...args] = shellWords(command);
  if (bin !== "tf-likec4") throw new Error(`the fix runs ${bin}`);
  return args;
}
