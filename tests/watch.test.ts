import { existsSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { describe, expect, it } from "vite-plus/test";
import { main } from "../src/cli/main.js";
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
    // The first run may come twice, when a file is as new as it.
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

/** Dates files before the start, so that no first run comes twice. */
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

  it("ends at once when it is over before it starts", async () => {
    const lines: string[] = [];
    const io = { stdout: (line: string) => lines.push(line), stderr: () => {} };
    expect(await main(["watch"], io, directory(), AbortSignal.abort())).toBe(0);
    expect(lines).toEqual([]);
  });
});
