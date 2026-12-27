import {
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { FIXTURE_NAMES, fixtureDir } from "../fixtures/fixtures.js";
import { compare } from "../src/core/compare.js";
import { cli, directory, fixCommand, planText, slashed, write } from "./cli-run.js";

const MODEL = "architecture/generated/model.c4";
// LikeC4 takes about 100 ms to read a workspace, so the properties that need it run less often.
const fewer = () => ({ numRuns: Math.ceil((fc.readConfigureGlobal().numRuns ?? 100) / 10) });

const golden = (name: string) => readFileSync(join(fixtureDir(name), "expected/model.c4"), "utf8");
const fixtureArb = fc.constantFrom(...FIXTURE_NAMES);

const editArb = (text: string) =>
  fc
    .record({
      at: fc.oneof(fc.nat({ max: text.length }), fc.constantFrom(0, text.length)),
      remove: fc.nat({ max: 3 }),
      insert: fc.oneof(
        fc.string({ maxLength: 3 }),
        fc.string({ unit: fc.constantFrom("\n", "\r", "\uFEFF", " "), maxLength: 3 }),
      ),
    })
    .map(({ at, remove, insert }) => text.slice(0, at) + insert + text.slice(at + remove))
    .filter((edited) => !Buffer.from(edited).equals(Buffer.from(text)));

/** The first line, with its end, that two files do not share; 1-based. */
function firstChangedLine(committed: Buffer, generated: Buffer): number {
  const linesOf = (bytes: Buffer) => bytes.toString("latin1").match(/[^\n]*\n|[^\n]+/g) ?? [];
  const left = linesOf(committed);
  const right = linesOf(generated);
  let line = 0;
  while (left[line] === right[line]) line++;
  return line + 1;
}

/** Every module's id, and every element's as `<module>.<id>`. */
function idsOf(model: string): string[] {
  const ids: string[] = [];
  let module = "";
  for (const line of model.slice(0, model.indexOf("\ndeployment {")).split("\n")) {
    const opened = /^ {2}(\w+) = module '/.exec(line)?.[1];
    if (opened !== undefined) ids.push((module = opened));
    const element = /^ {4}(\w+) = \w+ '/.exec(line)?.[1];
    if (element !== undefined) ids.push(`${module}.${element}`);
  }
  if (ids.length < 2) throw new Error("model.c4 has no module or element");
  return ids;
}

const viewOf = (...ids: string[]) => `views {\n  view v {\n    include ${ids.join(", ")}\n  }\n}\n`;

describe("tf-likec4 check invariants", () => {
  it("INV-22: check exits 1 after any edit to model.c4, names the first changed line, and never writes", async () => {
    const dirs = new Map(
      FIXTURE_NAMES.map((name) => {
        const dir = directory();
        cpSync(fixtureDir(name), dir, { recursive: true });
        return [name, dir];
      }),
    );
    await fc.assert(
      fc.asyncProperty(
        fixtureArb.chain((name) => fc.tuple(fc.constant(name), editArb(golden(name)))),
        async ([name, edited]) => {
          const dir = dirs.get(name) as string;
          writeFileSync(join(dir, "expected/model.c4"), edited);
          const { code, out, err } = await cli(dir, "check", "--out", "expected");
          expect({ code, out }).toEqual({ code: 1, out: [] });
          const line = firstChangedLine(Buffer.from(edited), Buffer.from(golden(name)));
          expect(err.at(-1)).toContain(`(first difference at line ${line}).`);
          expect(readFileSync(join(dir, "expected/model.c4"), "utf8")).toBe(edited);
          expect(readdirSync(join(dir, "expected"))).toEqual(["model.c4"]);
        },
      ),
    );
  });

  it("INV-23: check exits 0 when a hand-written view has a generated id, and 1 with file:line when it has another", async () => {
    await fc.assert(
      fc.asyncProperty(
        fixtureArb.chain((name) => {
          const ids = idsOf(golden(name));
          return fc
            .tuple(
              fc.constant(name),
              fc.constantFrom(...ids),
              fc.stringMatching(/^[A-Za-z0-9]{1,4}$/),
            )
            .filter(([, id, suffix]) => !ids.includes(id + suffix));
        }),
        async ([name, id, suffix]) => {
          const dir = directory({ "views.c4": viewOf(id) });
          const args = ["check", "--out", join(dir, "generated")];
          write(dir, { "generated/model.c4": golden(name) });
          expect((await cli(fixtureDir(name), ...args)).code).toBe(0);
          write(dir, { "views.c4": viewOf(id + suffix) });
          const { code, err } = await cli(fixtureDir(name), ...args);
          expect(code).toBe(1);
          expect(err.join("\n")).toContain(`tf-likec4: ${slashed(join(dir, "views.c4"))}:3: `);
          expect(readdirSync(dir).sort()).toEqual(["generated", "views.c4"]);
        },
      ),
      fewer(),
    );
  });

  it("INV-23: the errors that check prints are in order and each once, as printed with account IDs masked", async () => {
    const dir = directory({ "plan.json": planText('resource "aws_sqs_queue" "q" {}') });
    await cli(dir, "gen");
    const suffix = fc.oneof(fc.stringMatching(/^[0-9]{12}$/), fc.stringMatching(/^[0-9]$/));
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(suffix, { minLength: 2, maxLength: 4 }), async (suffixes) => {
        write(dir, { "architecture/views.c4": viewOf(...suffixes.map((each) => `gone${each}`)) });
        const { code, err } = await cli(dir, "check");
        expect(code).toBe(1);
        const errors = err.join("\n").split("\n").slice(0, -1);
        expect(errors.length).toBeGreaterThan(0);
        for (const error of errors) expect(error).toMatch(/^tf-likec4: \S+views\.c4:3: /);
        expect(errors).toEqual([...new Set(errors)].sort(compare));
      }),
      fewer(),
    );
  });

  it("INV-28: the Fix line of check is a gen command that sh runs on the same paths, whatever characters they hold, or says that they have an account ID", async () => {
    // Characters that sh treats specially and a leading dash. Without `.` and a leading `/`, --out
    // stays inside the working directory.
    // Windows allows only some of them in a name.
    const unusable = process.platform === "win32" ? /[\s"\\*?|<>]/ : /^$/;
    const unit = fc.constantFrom(
      ...Array.from(" \t'\"\\$`*?~#;&|()<>!=-aé").filter((char) => !unusable.test(char)),
    );
    const part = fc.oneof(
      { weight: 9, arbitrary: unit },
      { weight: 1, arbitrary: fc.constant("123456789012") },
    );
    const nameArb = fc.string({ unit: part, minLength: 1, maxLength: 8 });
    const outArb = fc
      .array(fc.string({ unit: part, maxLength: 4 }), { maxLength: 3 })
      .map((segments) => segments.join("/"))
      .filter((path) => !path.startsWith("/"));
    await fc.assert(
      fc.asyncProperty(nameArb, nameArb, outArb, async (plan, source, out) => {
        const cwd = directory({
          [`p/plan${plan}`]: planText('resource "aws_sqs_queue" "q" {}'),
          [`p/source${source}/main.tf`]: 'resource "aws_sqs_queue" "q" {}',
        });
        const dir = join(cwd, "p");
        // `a=b` would be the plan b of the root module a; `./` makes it a path.
        const args = [`--plan=./plan${plan}`, `--source=./source${source}`];
        const { code, err } = await cli(dir, "check", ...args, `--out=${out}`);
        expect(code).toBe(1);
        const hasAccount = [plan, source, out].some((path) => /\d{12}/.test(path));
        if (hasAccount) {
          expect(err.join("\n")).not.toMatch(/\d{12}/);
          expect(err.join("\n")).toContain(
            "\nFix: Run `tf-likec4 gen` with the options of this check, whose paths have an account ID, and",
          );
        }
        const fix = hasAccount ? ["gen", ...args, `--out=${out}`] : fixCommand(err);
        expect((await cli(dir, ...fix)).code).toBe(0);
        expect(existsSync(resolve(dir, out, "model.c4"))).toBe(true);
        rmSync(cwd, { recursive: true });
      }),
    );
  });
});

describe("tf-likec4 --root invariants", () => {
  // "a-b" sorts before "a/x" in byte order, though a walk in name order reaches "a" first.
  const pathArb = fc
    .array(fc.constantFrom("a", "a-b", "x"), { maxLength: 3 })
    .map((path) => ["root", ...path].join("/"));
  const isUnder = (path: string, above: string) => `${path}/`.startsWith(`${above}/`);
  /** Fixtures in folders of which none is in another. */
  const appsArb = fc
    .array(fc.record({ path: pathArb, fixture: fixtureArb }), { minLength: 1, maxLength: 3 })
    .map((apps) =>
      apps.filter(
        ({ path }, i) =>
          !apps.some(
            (other, j) => i !== j && isUnder(path, other.path) && (path !== other.path || j < i),
          ),
      ),
    );
  const linked = directory({ "plan.json": planText('resource "aws_sqs_queue" "q" {}') });
  /** What --root must not count, each in a folder of its own. */
  const DECOYS = {
    "other tool's plan": (at: string) => write(at, { "plan.json": '{"steps":[]}' }),
    node_modules: (at: string) => write(at, { "node_modules/m/plan.json": planText("") }),
    "provider cache": (at: string) => write(at, { ".terraform/modules/m/plan.json": planText("") }),
    link: (at: string) => {
      write(at, { "x.txt": "" });
      symlinkSync(linked, join(at, "linked"), "dir");
    },
  };
  const kinds = Object.keys(DECOYS) as (keyof typeof DECOYS)[];
  const decoysArb = fc.array(fc.record({ path: pathArb, kind: fc.constantFrom(...kinds) }), {
    maxLength: 3,
  });

  it("INV-26: gen --root writes, for each app and nothing else, the model.c4 that gen writes in its folder, and prints the same lines", async () => {
    await fc.assert(
      fc.asyncProperty(appsArb, decoysArb, async (apps, decoys) => {
        const cwd = directory();
        for (const { path, fixture } of apps)
          cpSync(fixtureDir(fixture), join(cwd, path), { recursive: true });
        // A decoy in the folder of an app would not be one.
        for (const [i, { path, kind }] of decoys.entries())
          DECOYS[kind](join(cwd, path, `decoy${i}`));
        const expected = { code: 0, out: [] as string[], err: [] as string[] };
        const prefixOf = (path: string) =>
          path === "root" ? "" : `${path.slice("root/".length)}: `;
        for (const { path, fixture } of [...apps].sort((a, b) => compare(a.path, b.path))) {
          const alone = await cli(fixtureDir(fixture), "check", "--out", "expected");
          expect(alone.code).toBe(0);
          expected.out.push(`${prefixOf(path)}Wrote ${MODEL}`);
          expected.err.push(...alone.err.map((line) => `${prefixOf(path)}${line}`));
        }
        const { err, ...run } = await cli(cwd, "gen", "--root", "root");
        const [searched, own] = [true, false].map((search) =>
          err.filter((line) => line.includes("is a symbolic link, which the search") === search),
        );
        expect({ ...run, err: own }).toEqual(expected);
        expect(searched).toHaveLength(decoys.filter(({ kind }) => kind === "link").length);
        const written = readdirSync(cwd, { recursive: true, encoding: "utf8" })
          .map(slashed)
          .filter((file) => file.endsWith(MODEL))
          .sort(compare);
        expect(written).toEqual(apps.map(({ path }) => `${path}/${MODEL}`).sort(compare));
        for (const { path, fixture } of apps)
          expect(readFileSync(join(cwd, path, MODEL), "utf8")).toBe(golden(fixture));
        rmSync(cwd, { recursive: true });
      }),
      fewer(),
    );
  });
});
