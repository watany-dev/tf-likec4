import { readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { cli, directory, fixCommand, planText, write } from "./cli-run.js";

const QUEUE = planText('resource "aws_sqs_queue" "jobs" {}\n');
const TOPIC = planText('resource "aws_sns_topic" "news" {}\n');
const MODEL = "architecture/generated/model.c4";
const model = (dir: string, app: string, file = MODEL) =>
  readFileSync(join(dir, app, file), "utf8");

describe("tf-likec4 gen and check --root", () => {
  it("writes each app's model.c4 beside it, byte for byte what gen writes run in the app", async () => {
    const dir = directory({ "infra/b/plan.json": TOPIC, "infra/a/plan.json": QUEUE });
    expect(await cli(dir, "gen", "--root", "infra")).toEqual({
      code: 0,
      out: [`a: Wrote ${MODEL}`, `b: Wrote ${MODEL}`],
      err: [],
    });
    for (const app of ["a", "b"]) {
      await cli(join(dir, "infra", app), "gen", "--out", "alone");
      expect(model(dir, `infra/${app}`, "alone/model.c4")).toBe(model(dir, `infra/${app}`));
    }
  });
  it("takes -r for --root, and --out relative to each app; the root itself has no prefix", async () => {
    const dir = directory({ "plan.json": QUEUE });
    expect(await cli(dir, "gen", "-r", ".", "--out", "o")).toEqual({
      code: 0,
      out: ["Wrote o/model.c4"],
      err: [],
    });
  });
  it("runs a folder with a config that names plans once, for all of them", async () => {
    const dir = directory({
      "app/tf-likec4.config.ts":
        'export default { plans: { net: "net/plan.json", web: "web/plan.json" } };\n',
      "app/net/plan.json": TOPIC,
      "app/web/plan.json": QUEUE,
    });
    expect((await cli(dir, "gen", "--root", ".")).out).toEqual([`app: Wrote ${MODEL}`]);
    expect(model(dir, "app")).toContain("web = module 'web' {");
  });
  it("runs a config above one plan with it, and asks to name several", async () => {
    const dir = directory({
      "app/tf-likec4.config.ts": 'export default { title: { terraform: "All" } };\n',
      "app/net/plan.json": TOPIC,
    });
    expect((await cli(dir, "gen", "--root", ".")).code).toBe(0);
    expect(model(dir, "app")).toContain("terraform = module 'All' {");
    write(dir, { "app/web/plan.json": QUEUE });
    expect(await cli(dir, "gen", "--root", ".")).toEqual({
      code: 2,
      out: [],
      err: [
        "app: tf-likec4: error: app has 2 plans: net/plan.json, web/plan.json.\n" +
          "app: Fix: Name each in plans in tf-likec4.config.ts, or give the folder of each a tf-likec4.config.ts.",
      ],
    });
  });
  it("fails for a config with no plan as gen does in its folder", async () => {
    const dir = directory({ "app/tf-likec4.config.ts": "export default {};\n" });
    const { code, err } = await cli(dir, "gen", "--root", ".");
    expect(code).toBe(2);
    expect(err[0]).toMatch(/^app: tf-likec4: error: Cannot read the plan plan\.json \(ENOENT\)\./);
  });
  it("masks an account id in the app's folder at the head of each line", async () => {
    const dir = directory({ "111122223333/plan.json": QUEUE });
    expect((await cli(dir, "gen", "--root", ".")).out).toEqual([`************: Wrote ${MODEL}`]);
  });
  it("goes on past a broken app, exits 2 and prefixes each line of the error", async () => {
    const dir = directory({
      "a/plan.json": QUEUE,
      "a/tf-likec4.config.ts": "export default { fold: 1 };\n",
      "b/plan.json": TOPIC,
    });
    const { code, out, err } = await cli(dir, "gen", "--root", ".");
    expect({ code, out }).toEqual({ code: 2, out: [`b: Wrote ${MODEL}`] });
    expect(err).toHaveLength(1);
    for (const line of (err[0] as string).split("\n")) expect(line).toMatch(/^a: /);
  });
  it("exits 1 for the stale app, still reports the other, and names gen --root in a fix that works", async () => {
    const dir = directory({ "in f/a/plan.json": QUEUE, "in f/b/plan.json": TOPIC });
    const args = ["--root", "in f", "--out", "o"];
    await cli(dir, "gen", ...args);
    write(dir, { "in f/a/plan.json": TOPIC });
    const { code, out, err } = await cli(dir, "check", ...args);
    expect({ code, out }).toEqual({ code: 1, out: ["b: o/model.c4 is up to date"] });
    const fix = fixCommand([(err[0] as string).replaceAll(/^a: /gm, "")]);
    expect(fix).toEqual(["gen", ...args]);
    expect((await cli(dir, ...fix)).code).toBe(0);
    expect((await cli(dir, "check", ...args)).code).toBe(0);
  });
  it("exits 2 and writes nothing when an absolute --out has every app write one model.c4", async () => {
    const dir = directory({ "a/plan.json": QUEUE, "b/plan.json": TOPIC });
    const { code, out, err } = await cli(dir, "gen", "--root", ".", "--out", "/tmp/shared");
    expect({ code, out }).toEqual({ code: 2, out: [] });
    expect(err[0]).toMatch(
      /^tf-likec4: error: The 2 apps under \. would all write \/tmp\/shared\/model\.c4\.\nFix: Pass a relative /,
    );
    const one = directory({ "a/plan.json": QUEUE });
    const to = join(one, "o");
    expect((await cli(one, "gen", "--root", ".", "--out", to)).code).toBe(0);
  });
  it("exits 2 and asks for plans when the root holds none, or cannot be read", async () => {
    const dir = directory({ "x/other.json": "{}" });
    expect((await cli(dir, "gen", "--root", "x")).err).toEqual([
      "tf-likec4: error: Found no plan.json of a Terraform plan and no tf-likec4.config.ts under x.\n" +
        "Fix: Run `terraform show -json <plan file> > plan.json` in each root module under it " +
        "first, or pass with --root the folder that holds them.",
    ]);
    const { code, err } = await cli(dir, "check", "--root", "gone");
    expect(code).toBe(2);
    expect(err[0]).toMatch(
      /^tf-likec4: error: Cannot read gone \(ENOENT\)\.\nFix: Pass with --root a directory /,
    );
  });
  it("warns of a linked folder with a plan.json and still runs the others", async () => {
    const dir = directory({ "real/plan.json": QUEUE, "root/a/plan.json": TOPIC, "other/x": "" });
    symlinkSync(join(dir, "real"), join(dir, "root/linked"));
    symlinkSync(join(dir, "other"), join(dir, "root/else"));
    expect(await cli(dir, "gen", "--root", "root")).toEqual({
      code: 0,
      out: [`a: Wrote ${MODEL}`],
      err: [
        "tf-likec4: warning: root/linked is a symbolic link, which the search for plans does not " +
          "follow; pass the plan in it with --plan.",
      ],
    });
  });
});

describe("tf-likec4 explain --root", () => {
  it("prints what explain prints for the one app under the root, with its config and no prefix", async () => {
    const dir = directory({
      "x/a/plan.json": QUEUE,
      "x/a/tf-likec4.config.ts": 'export default { title: { "terraform.sqsQueueJobs": "J" } };\n',
    });
    const alone = await cli(join(dir, "x/a"), "explain", "sqsQueueJobs");
    expect(alone.out).toContain("  title: J");
    expect(await cli(dir, "explain", "sqsQueueJobs", "--root", "x")).toEqual(alone);
    expect((await cli(dir, "explain", "zzz", "--root", "x")).code).toBe(2);
  });
  it("exits 2 and names each app when the root holds several, or none", async () => {
    const dir = directory({ "x/a/plan.json": QUEUE, "x/b/plan.json": TOPIC });
    expect((await cli(dir, "explain", "sqsQueueJobs", "--root", "x")).err).toEqual([
      "tf-likec4: error: explain reads one app, but found 2 under x: x/a, x/b.\n" +
        "Fix: Pass one of those folders with --root, or the plan with --plan.",
    ]);
    const { code, err } = await cli(directory(), "explain", "q", "--root", ".");
    expect(code).toBe(2);
    expect(err[0]).toContain("Found no plan.json");
  });
});
