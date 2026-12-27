import { existsSync, readFileSync, renameSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { describe, expect, it } from "vite-plus/test";
import { main } from "../src/cli/main.js";
import { watch } from "../src/cli/watch.js";
import { directory, planText, write } from "./cli-run.js";
import { planJson } from "./plans.js";

const queue = (name: string) => `resource "aws_sqs_queue" "${name}" {}\n`;

/** Runs watch in `dir` while `use` does, which gets a wait for the next lines that watch prints. */
async function watching(
  dir: string,
  args: readonly string[],
  use: (next: () => Promise<string>, lines: readonly string[]) => Promise<void>,
): Promise<void> {
  const lines: string[] = [];
  const io = {
    stdout: (line: string) => lines.push(line),
    stderr: (line: string) => lines.push(line),
  };
  const abort = new AbortController();
  const run = main(["watch", ...args], io, dir, abort.signal);
  let read = 0;
  const next = async () => {
    for (let i = 0; lines.length === read; i++) {
      if (i > 500) throw new Error(`nothing after ${JSON.stringify(lines)}`);
      await setTimeout(20);
    }
    // A run can print several lines.
    await setTimeout(60);
    const text = lines.slice(read).join("\n");
    read = lines.length;
    return text;
  };
  try {
    await use(next, lines);
  } finally {
    abort.abort();
  }
  expect(await run).toBe(0);
}

/** Dates files before the start, as those that were there before. */
function aged(dir: string, ...files: readonly string[]): void {
  const past = new Date(Date.now() - 60_000);
  for (const file of files) utimesSync(join(dir, file), past, past);
}

const model = (dir: string, out = "architecture/generated") =>
  readFileSync(join(dir, out, "model.c4"), "utf8");

describe("tf-likec4 watch", () => {
  it("writes model.c4 at once and after a change to the plan, a .tf file, a new one or the config file", async () => {
    const dir = directory({ "plan.json": planText(queue("a")), "main.tf": queue("a") });
    aged(dir, "plan.json", "main.tf");
    await watching(dir, [], async (next, lines) => {
      expect(await next()).toBe("Wrote architecture/generated/model.c4");
      expect(model(dir)).toContain("sqsQueueA = queue 'a'");
      write(dir, { "plan.json": planText(queue("a") + queue("b")) });
      expect(await next()).toContain("the .tf files do not match the plan");
      expect(model(dir)).toContain("sqsQueueB");
      write(dir, { "more.tf": queue("b") });
      expect(await next()).toBe("Wrote architecture/generated/model.c4");
      write(dir, {
        "tf-likec4.config.ts": 'export default { title: { "terraform.sqsQueueB": "B1" } };',
      });
      await next();
      expect(model(dir)).toContain("sqsQueueB = queue 'B1'");
      write(dir, {
        "tf-likec4.config.ts": 'export default { title: { "terraform.sqsQueueB": "Two" } };',
      });
      await next();
      expect(model(dir)).toContain("sqsQueueB = queue 'Two'");
      // Nothing else in the folder is read.
      const count = lines.length;
      write(dir, { "notes.txt": "x", "architecture/views.c4": "" });
      await setTimeout(1000);
      expect(lines).toHaveLength(count);
    });
  });

  it("reports an error and goes on, also for a plan that comes later or is only half written", async () => {
    const dir = directory();
    await watching(dir, ["--plan", "p.json", "--out", "o"], async (next) => {
      expect(await next()).toContain("Cannot read the plan p.json (ENOENT)");
      const text = planText(queue("a"));
      write(dir, { "p.json": text.slice(0, 20) });
      expect(await next()).toContain("p.json is not valid JSON");
      expect(existsSync(join(dir, "o"))).toBe(false);
      write(dir, { "p.json": text });
      expect(await next()).toBe("Wrote o/model.c4");
      rmSync(join(dir, "p.json"));
      expect(await next()).toContain("(ENOENT)");
    });
  });

  it("reads the .tf files of modules and of --source", async () => {
    const main = `module "child" {\n  source = "./child"\n}\n`;
    const plan = JSON.stringify(planJson({ modules: { "": main, child: queue("c") } }));
    const dir = directory({
      "plan.json": plan,
      "infra/main.tf": main,
      "infra/child/main.tf": queue("c"),
    });
    aged(dir, "plan.json", "infra/main.tf", "infra/child/main.tf");
    await watching(dir, ["--source", "infra"], async (next) => {
      expect(await next()).toBe("Wrote architecture/generated/model.c4");
      write(dir, { "infra/child/main.tf": queue("other") });
      expect(await next()).toContain("module.child.aws_sqs_queue.c: the .tf files do not match");
      write(dir, { "infra/main.tf": `${main}${queue("more")}` });
      expect(await next()).toContain("aws_sqs_queue.more: the .tf files do not match");
    });
  });

  it.each([
    ["written in place", false, false],
    ["put in place by mv, as old as before", true, false],
    ["written while another file is dated in the future", false, true],
  ])("sees a plan that comes too late for a run: %s", async (_, isMoved, isFuture) => {
    const later = planText(queue("a") + queue("b"));
    const dir = directory({
      "plan.json": planText(queue("a")),
      "next.json": later,
      "tf-likec4.config.ts": "export default {};",
    });
    aged(dir, "plan.json", "next.json");
    const future = new Date(Date.now() + 3_600_000);
    if (isFuture) utimesSync(join(dir, "tf-likec4.config.ts"), future, future);
    const abort = new AbortController();
    const lines: string[] = [];
    const io = {
      stdout: (line: string) => {
        // The run has read the plan, and waits for no change yet.
        if (lines.push(line) > 1) return;
        if (isMoved) renameSync(join(dir, "next.json"), join(dir, "plan.json"));
        else write(dir, { "plan.json": later });
      },
      stderr: () => {},
    };
    const run = main(["watch"], io, dir, abort.signal);
    for (let i = 0; lines.length < 2 && i < 100; i++) await setTimeout(50);
    abort.abort();
    await run;
    expect(lines).toHaveLength(2);
    expect(model(dir)).toContain("sqsQueueB");
  });

  it("ends at once when it is over before it starts", async () => {
    const lines: string[] = [];
    const io = { stdout: (line: string) => lines.push(line), stderr: () => {} };
    expect(await main(["watch"], io, directory(), AbortSignal.abort())).toBe(0);
    expect(lines).toEqual([]);
  });
});

describe("watch", () => {
  /** Runs `watch` for `ms` over `paths`, with what `during` does in each run. */
  async function times(
    paths: readonly string[],
    ms: number,
    during: (time: number) => void = () => {},
  ): Promise<readonly number[]> {
    const abort = new AbortController();
    const seen: number[] = [];
    const running = watch((time, onRead) => {
      for (const path of paths) onRead(path);
      seen.push(time);
      during(time);
      return Promise.resolve();
    }, abort.signal);
    await setTimeout(ms);
    abort.abort();
    await running;
    return seen;
  }

  it("runs again for a change while it runs, which may have come too late for it", async () => {
    const dir = directory({ "a.tf": "", "b.tf": "" });
    aged(dir, "a.tf", "b.tf");
    const change = (time: number) => {
      if (time < 2) write(dir, { "a.tf": String(time) });
    };
    const paths = [join(dir, "a.tf"), join(dir, "b.tf")];
    expect(await times(paths, 2600, change)).toEqual([0, 1, 2]);
  });

  it("runs again for a change between two reads of the same file", async () => {
    const dir = directory({ "a.tf": "" });
    const path = join(dir, "a.tf");
    aged(dir, "a.tf");
    const abort = new AbortController();
    const seen: number[] = [];
    const running = watch((time, onRead) => {
      seen.push(time);
      onRead(path);
      if (time === 0) write(dir, { "a.tf": "later" });
      onRead(path);
      return Promise.resolve();
    }, abort.signal);
    for (let i = 0; seen.length < 2 && i < 100; i++) await setTimeout(50);
    abort.abort();
    await running;
    expect(seen).toEqual([0, 1]);
  });

  it("runs once for a file with a date in the future, and for one that is not there", async () => {
    const dir = directory({ "a.tf": "" });
    const future = new Date(Date.now() + 3_600_000);
    utimesSync(join(dir, "a.tf"), future, future);
    expect(await times([dir, join(dir, "a.tf"), join(dir, "gone.json")], 900)).toEqual([0]);
  });

  it("does not run for a file of another name in a directory of .tf files", async () => {
    const dir = directory({ "a.tf": "", "a.tf.bak": "" });
    aged(dir, "a.tf", "a.tf.bak");
    const running = times([dir], 1000);
    await setTimeout(100);
    write(dir, { "a.tf.bak": "x", "notes.md": "x" });
    expect(await running).toEqual([0]);
  });

  it("waits until a file that is being written is no longer", async () => {
    const dir = directory({ "plan.json": "" });
    aged(dir, "plan.json");
    const running = times([join(dir, "plan.json")], 2600);
    for (let i = 1; i <= 8; i++) {
      await setTimeout(150);
      write(dir, { "plan.json": "x".repeat(i) });
    }
    expect(await running).toEqual([0, 1]);
  });
});
