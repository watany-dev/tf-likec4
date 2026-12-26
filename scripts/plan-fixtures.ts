import { execFile } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { FIXTURE_NAMES, fixtureDir, plansOf } from "../fixtures/fixtures.js";

// Plans every fixture with the real Terraform, without credentials, and writes the JSON of the plan that
// the tests read; --check compares it with the committed one instead. The AWS provider is the only download.
const args = process.argv.slice(2);
const isCheck = args.includes("--check");
const only = args.filter((arg) => !arg.startsWith("--"));

/** What differs between two runs, or says again what `configuration` and `planned_values` say. */
const DROPPED = new Set([
  "timestamp",
  "resource_changes",
  "relevant_attributes",
  "prior_state",
  "output_changes",
]);

const LOCK = ".terraform.lock.hcl";
/** The lock file of the first init. Without one, every init installs the provider again over the cached one. */
let lock: string | undefined;

const run = promisify(execFile);
const dir = mkdtempSync(join(tmpdir(), "tf-likec4-plans-"));
const stale: string[] = [];

/** Runs Terraform in `cwd` and gives back what it prints. */
async function terraform(cwd: string, ...command: string[]): Promise<string> {
  const { stdout } = await run("terraform", command, {
    cwd,
    maxBuffer: 1 << 28,
    env: { ...process.env, TF_IN_AUTOMATION: "1", AWS_EC2_METADATA_DISABLED: "true" },
  });
  return stdout;
}

async function planFixture(name: string): Promise<void> {
  const work = join(dir, name);
  cpSync(fixtureDir(name), work, {
    recursive: true,
    filter: (path) => ![".terraform", LOCK, "expected"].includes(basename(path)),
  });
  const initialized = new Set<string>();
  for (const { dir: root, plan, variables } of plansOf(name)) {
    const cwd = join(work, root);
    if (!initialized.has(root)) {
      if (lock !== undefined) writeFileSync(join(cwd, LOCK), lock);
      await terraform(cwd, "init", "-input=false", "-no-color");
      lock ??= readFileSync(join(cwd, LOCK), "utf8");
    }
    initialized.add(root);
    const vars = Object.entries(variables).map(([key, value]) => `-var=${key}=${value}`);
    await terraform(
      cwd,
      "plan",
      "-input=false",
      "-no-color",
      "-lock=false",
      "-out=fixture.tfplan",
      ...vars,
    );
    const text = await terraform(cwd, "show", "-json", "fixture.tfplan");
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plan format is an object
    const json = JSON.parse(text) as Record<string, unknown>;
    const kept = Object.fromEntries(Object.entries(json).filter(([key]) => !DROPPED.has(key)));
    const written = `${JSON.stringify(kept, null, 1)}\n`;
    const file = join(fixtureDir(name), plan);
    if (!isCheck) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, written);
    } else if (readFileSync(file, "utf8") !== written) stale.push(file);
    console.log(`${isCheck ? "checked" : "wrote"} ${file}`);
  }
}

try {
  const names = FIXTURE_NAMES.filter((each) => only.length === 0 || only.includes(each));
  // The first fills the plugin cache, which several inits at once cannot, and leaves its lock file.
  const [first, ...rest] = names;
  if (first !== undefined) await planFixture(first);
  const queue = rest.values();
  await Promise.all(
    Array.from({ length: Math.min(3, availableParallelism()) }, async () => {
      for (const name of queue) await planFixture(name);
    }),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
if (stale.length > 0) {
  console.error(
    `Not what Terraform plans now: ${stale.sort().join(", ")}\nFix: run \`npm run plan:update\` and review the difference.`,
  );
  process.exitCode = 1;
}
