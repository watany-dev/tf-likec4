import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A passing checker is meaningful only if it rejects a workflow or a generator with a mistake.
interface Control {
  readonly name: string;
  readonly spec: "deployment" | "watch" | "merge";
  /** Each `find` is in the specification once. */
  readonly edits: readonly { readonly find: string; readonly replace: string }[];
  readonly violated: string;
}
const CONTROLS: readonly Control[] = [
  {
    name: "gen shows what only an apply tells",
    spec: "deployment",
    edits: [
      {
        find: "const generated = () => planOf;",
        replace: "const generated = () => (planAfterApply ? planOf + 10 : planOf);",
      },
    ],
    violated: "ApplyKeepsMainCurrent",
  },
  {
    name: "check reads a plan of earlier files",
    spec: "deployment",
    edits: [
      {
        find: "if (checked || planOf !== config) return;",
        replace: "if (checked) return;",
      },
    ],
    violated: "CheckedMeansCurrent",
  },
  {
    name: "check does not compare the diagram",
    spec: "deployment",
    edits: [
      {
        find: "if (edited || diagram !== generated()) return;",
        replace: "if (edited) return;",
      },
    ],
    violated: "CheckedMeansCurrent",
  },
  {
    name: "a branch merges without a check",
    spec: "deployment",
    edits: [
      {
        find: "if (!checked) return;",
        replace: "",
      },
    ],
    violated: "MainDiagramIsOfMainConfig",
  },
  {
    // What watch did before it stamped each file ahead of reading it: `mv` keeps the date of a file.
    name: "watch stamps after the run, and tells what came in it by the dates",
    spec: "watch",
    edits: [
      {
        find: "export const changePlan = () => {\n  if (plan < LAST) plan += 1;\n};",
        replace:
          "let isDatedInRun = false;\n" +
          "export const changePlan = () => {\n  if (plan >= LAST) return;\n  plan += 1;\n  isDatedInRun = true;\n};\n" +
          "export const movePlanInPlace = () => {\n  if (plan < LAST) plan += 1;\n};",
      },
      { find: "  planStamp = plan;\n", replace: "  isDatedInRun = false;\n" },
      { find: "  filesStamp = files;\n", replace: "" },
      {
        find: '  planPolled = planStamp;\n  filesPolled = filesStamp;\n  phase = "wait";',
        replace:
          "  planStamp = plan;\n  filesStamp = files;\n  planPolled = plan;\n  filesPolled = files;\n" +
          '  phase = isDatedInRun ? "start" : "wait";',
      },
    ],
    violated: "WaitSeesEveryChange",
  },
  {
    name: "watch reads a file before it stamps it",
    spec: "watch",
    edits: [
      { find: "  planStamp = plan;\n", replace: "  planRead = plan;\n" },
      { find: "  planRead = plan;\n", replace: "  planStamp = plan;\n" },
    ],
    violated: "WaitSeesEveryChange",
  },
  {
    name: "a poll of watch forgets what the run read",
    spec: "watch",
    edits: [
      { find: "  planPolled = plan;\n", replace: "  planPolled = plan;\n  planStamp = plan;\n" },
    ],
    violated: "WaitSeesEveryChange",
  },
  {
    name: "a pull request merges on a check of an earlier main",
    spec: "merge",
    edits: [
      {
        find: "if (isMerged(B) || checkedB !== main) return;",
        replace: "if (isMerged(B) || checkedB === NEVER) return;",
      },
    ],
    violated: "MainDiagramIsOfMainConfig",
  },
  {
    name: "check sees a branch without what main has since",
    spec: "merge",
    edits: [
      {
        find: "if (merged(baseB, diagramB) !== main + B) return;",
        replace: "if (diagramB !== baseB + B) return;",
      },
    ],
    violated: "MainDiagramIsOfMainConfig",
  },
];

const run = (file: string) =>
  new Promise<{ status: number; output: string }>((resolve) => {
    execFile(
      process.execPath,
      ["node_modules/tla-ts/dist/cli.js", file],
      { encoding: "utf8" },
      (error, stdout, stderr) =>
        resolve({ status: error === null ? 0 : 1, output: `${stdout}${stderr}` }),
    );
  });

const dir = mkdtempSync(".negative-");
try {
  await Promise.all(
    CONTROLS.map(async ({ name, spec, edits, violated }, index) => {
      const original = readFileSync(`src/${spec}.ts`, "utf8");
      // The edits are of the original, so that two of them can swap lines.
      const places = edits.map(({ find, replace }) => {
        if (original.split(find).length !== 2)
          throw new Error(`Negative control "${name}" does not match src/${spec}.ts once`);
        return { at: original.indexOf(find), find, replace };
      });
      let broken = original;
      for (const { at, find, replace } of places.sort((one, other) => other.at - one.at))
        broken = broken.slice(0, at) + replace + broken.slice(at + find.length);
      const file = join(dir, `broken${index}.ts`);
      writeFileSync(file, broken);
      const { status, output } = await run(file);
      if (status === 0 || !output.includes(`Invariant ${violated} is violated`))
        throw new Error(
          `Negative control "${name}" must violate ${violated}, got status ${status}:\n${output}`,
        );
      console.log(`Negative control passed: ${name}, which violates ${violated}.`);
    }),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
