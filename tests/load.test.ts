import { chmodSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { decode, loadPlan } from "../src/cli/load.js";
import type { PlanFile } from "../src/cli/load.js";
import { InputError } from "../src/core/index.js";
import { directory, planText, write } from "./cli-run.js";
import { planJson } from "./plans.js";

const QUEUE = 'resource "aws_sqs_queue" "jobs" {}\n';
const FILE: PlanFile = {
  environment: undefined,
  root: "app",
  plan: "plan.json",
  source: undefined,
};

const failure = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(InputError);
    return (error as Error).message;
  }
  throw new Error("did not fail");
};

/** The name and first line of each file, by module. */
const loaded = (dir: string, file: Partial<PlanFile> = {}) =>
  Object.fromEntries(
    [...loadPlan(dir, { ...FILE, ...file }).sources].map(([module, files]) => [
      module,
      files.map(({ name }) => name),
    ]),
  );

const callsOf = (modules: Readonly<Record<string, string>>) =>
  JSON.stringify(planJson({ modules }));
const call = (name: string, source: string) =>
  `module "${name}" {\n  source = ${JSON.stringify(source)}\n}\n`;

describe("loadPlan", () => {
  it.each([
    ["UTF-8", Buffer.from(planText(QUEUE))],
    ["UTF-8 with a mark", Buffer.from(`\uFEFF${planText(QUEUE)}`)],
    ["UTF-16 as PowerShell writes it", Buffer.from(`\uFEFF${planText(QUEUE)}`, "utf16le")],
  ])("reads a plan in %s", (_, bytes) => {
    const dir = directory({ "plan.json": bytes });
    expect(loadPlan(dir, FILE)).toEqual({
      environment: undefined,
      root: "app",
      file: "plan.json",
      plan: planJson({ modules: { "": QUEUE } }),
      sources: new Map(),
    });
  });
  it("keeps text that only starts like a mark of UTF-16", () => {
    expect(decode(Buffer.of(0xff, 0x41))).toBe("\uFFFDA");
    expect(decode(Buffer.of(0x41, 0xfe))).toBe("A\uFFFD");
    expect(decode(Buffer.from("a\uFEFF"))).toBe("a\uFEFF");
  });
  it("is an input error for a plan file instead of its JSON, and for what is not JSON", () => {
    const dir = directory({ "plan.json": "PK\u0003\u0004", "bad.json": "Terraform will" });
    expect(failure(() => loadPlan(dir, FILE))).toMatch(
      /^plan\.json is a plan file, not its JSON\.\nFix: Run `terraform plan /,
    );
    expect(failure(() => loadPlan(dir, { ...FILE, plan: "bad.json" }))).toMatch(
      /^bad\.json is not valid JSON \(a character that JSON does not allow\)\.\nFix: Run `terraform plan /,
    );
  });
  it("reads the .tf and .tf.json files next to the plan by name, not hidden ones or directories", () => {
    const dir = directory({
      "p/plan.json": planText(QUEUE),
      "p/main.tf": QUEUE,
      "p/extra.tf.json": "{}",
      "p/.hidden.tf": "x",
      "p/readme.md": "x",
      "p/main.tf.bak": "x",
      "p/dir.tf/x": "x",
    });
    expect(loaded(dir, { plan: "p/plan.json" })).toEqual({ "": ["p/extra.tf.json", "p/main.tf"] });
    const [, main] = loadPlan(join(dir, "p"), FILE).sources.get("") ?? [];
    expect(main).toEqual({ name: "main.tf", text: QUEUE });
  });
  it("reads --source, and is an input error when it has no .tf files", () => {
    const dir = directory({ "plan.json": planText(QUEUE), "src/a.tf": QUEUE, "main.tf": "x" });
    expect(loaded(dir, { source: "src" })).toEqual({ "": ["src/a.tf"] });
    mkdirSync(join(dir, "empty"));
    for (const source of ["empty", "gone", "main.tf"])
      expect(failure(() => loadPlan(dir, { ...FILE, source }))).toMatch(
        new RegExp(`^${source} has no \\.tf files\\.\nFix: `),
      );
  });
  it("is an input error for a .tf file that cannot be read", () => {
    const dir = directory({ "plan.json": planText(QUEUE) });
    symlinkSync(".", join(dir, "loop.tf"));
    expect(failure(() => loadPlan(dir, FILE))).toBe(
      "Cannot read the .tf files in . (EISDIR).\nFix: Make them readable, or pass the directory " +
        "of the root module's .tf files with --source.",
    );
  });
  it("reads the plan alone when the .tf files are links that lead nowhere", () => {
    const dir = directory({ "plan.json": planText(QUEUE) });
    symlinkSync("gone", join(dir, "main.tf"));
    expect(loaded(dir)).toEqual({});
  });
  it("follows local modules from the module that calls them, and installed ones by modules.json", () => {
    const modules = {
      "": call("a", "./modules/a") + call("reg", "ns/x/aws") + call("gone", "ns/y/aws"),
      a: call("b", "../b"),
      reg: call("inner", "./inner"),
      "a.b": "",
      gone: "",
      "reg.inner": "",
    };
    const dir = directory({
      "env/plan.json": callsOf(modules),
      "env/main.tf": modules[""],
      "env/modules/a/main.tf": modules.a,
      "env/modules/b/main.tf": "",
      "env/.terraform/modules/reg/main.tf": modules.reg,
      "env/.terraform/modules/reg/inner/main.tf": "",
      "env/.terraform/modules/modules.json": JSON.stringify({
        Modules: [
          { Key: "", Dir: "." },
          { Key: "reg", Dir: ".terraform/modules/reg" },
          { Key: 1, Dir: "x" },
          { Key: "gone" },
          null,
        ],
      }),
    });
    const expected = {
      "": ["env/main.tf"],
      a: ["env/modules/a/main.tf"],
      "a.b": ["env/modules/b/main.tf"],
      reg: ["env/.terraform/modules/reg/main.tf"],
      "reg.inner": ["env/.terraform/modules/reg/inner/main.tf"],
    };
    expect(loaded(dir, { plan: "env/plan.json" })).toEqual(expected);
    for (const manifest of ["{", "[]", '{"Modules":1}']) {
      write(dir, { "env/.terraform/modules/modules.json": manifest });
      expect(Object.keys(loaded(dir, { plan: "env/plan.json" }))).toEqual(["", "a", "a.b"]);
    }
  });
  it("leaves out a module without .tf files, and what it calls with a local source", () => {
    const modules = { "": call("a", "./a"), a: call("b", "./b"), "a.b": "" };
    const dir = directory({
      "plan.json": callsOf(modules),
      "main.tf": modules[""],
      "a/b/main.tf": "",
    });
    expect(loaded(dir)).toEqual({ "": ["main.tf"] });
  });
  it("takes a source that starts with a dot but not ./ or ../ as no path", () => {
    const modules = { "": call("a", ".a/b"), a: "" };
    const dir = directory({
      "plan.json": callsOf(modules),
      "main.tf": modules[""],
      ".a/b/main.tf": "",
    });
    expect(loaded(dir)).toEqual({ "": ["main.tf"] });
  });
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "is an input error for a directory without permission",
    () => {
      const dir = directory({ "plan.json": planText(QUEUE), "src/a.tf": QUEUE });
      chmodSync(join(dir, "src"), 0);
      try {
        expect(failure(() => loadPlan(dir, { ...FILE, source: "src" }))).toContain("(EACCES)");
      } finally {
        chmodSync(join(dir, "src"), 0o755);
      }
    },
  );
});
