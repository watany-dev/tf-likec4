import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A passing checker is meaningful only if it rejects a workflow or a generator with a mistake.
const CONTROLS = [
  {
    name: "gen shows what only an apply tells",
    find: "const generated = () => planOf;",
    replace: "const generated = () => (planAfterApply ? planOf + 10 : planOf);",
    violated: "ApplyKeepsMainCurrent",
  },
  {
    name: "check reads a plan of earlier files",
    find: "if (checked || planOf !== config) return;",
    replace: "if (checked) return;",
    violated: "CheckedMeansCurrent",
  },
  {
    name: "check does not compare the diagram",
    find: "if (edited || diagram !== generated()) return;",
    replace: "if (edited) return;",
    violated: "CheckedMeansCurrent",
  },
  {
    name: "a branch merges without a check",
    find: "if (!checked) return;",
    replace: "",
    violated: "MainDiagramIsOfMainConfig",
  },
] as const;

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

const original = readFileSync("src/deployment.ts", "utf8");
const dir = mkdtempSync(".negative-");
try {
  await Promise.all(
    CONTROLS.map(async ({ name, find, replace, violated }, index) => {
      if (original.split(find).length !== 2)
        throw new Error(`Negative control "${name}" does not match src/deployment.ts once`);
      const file = join(dir, `broken${index}.ts`);
      writeFileSync(file, original.replace(find, replace));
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
