import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { must } from "../src/core/must.js";
import { diffModels, generate, parseConfig } from "../src/core/index.js";
import { planOf } from "./plans.js";

const golden = readFileSync("fixtures/multi-root/expected/model.c4", "utf8");

describe("diffModels", () => {
  it("shows what an edit changes, with counts and what it was", () => {
    const after = golden
      .replace("lambdaFunctionApp -[publish]->", "lambdaFunctionApp -[write]->")
      .replace("= alarm '", "= queue '")
      .replaceAll("vpcMain", "vpcOther");
    expect(diffModels(golden, after)).toBe(
      `Elements: 1 added, 1 removed, 1 changed. Relations: 0 added, 0 removed, 1 changed.

### Elements

\`\`\`diff
- app.cloudwatchMetricAlarmErrors: alarm "errors", aws_cloudwatch_metric_alarm.errors
+ app.cloudwatchMetricAlarmErrors: queue "errors", aws_cloudwatch_metric_alarm.errors
- network.vpcMain: network "vpc", aws_vpc.main
+ network.vpcOther: network "vpc", aws_vpc.main
\`\`\`

### Relations

\`\`\`diff
- app.lambdaFunctionApp -> network.snsTopicAlerts: publish, iam, high
+ app.lambdaFunctionApp -> network.snsTopicAlerts: write, iam, high
\`\`\``,
    );
  });

  it("has a section only for what changes", () => {
    const after = golden.replace("lambdaFunctionApp -[publish]->", "lambdaFunctionApp -[write]->");
    expect(diffModels(golden, after)).not.toContain("### Elements");
    expect(diffModels(golden, after)).toContain("### Relations");
  });

  it("tells a change of the rest from none, and reads lines that end in CRLF", () => {
    expect(diffModels(golden, golden)).toBe("The diagram does not change.");
    const rest =
      "The elements and relations stay the same; modules, types, icons, evidence, frames or views change.";
    expect(diffModels(golden, golden.replace("autoLayout TopBottom", "autoLayout LeftRight"))).toBe(
      rest,
    );
    expect(diffModels(golden, golden.replaceAll("\n", "\r\n"))).toBe(rest);
    expect(diffModels("", "views {\n}\n")).toBe(rest);
  });

  it("shows a new diagram and one that is gone, in the order of the ids", () => {
    const added = diffModels("", golden).split("\n");
    expect(added[0]).toMatch(
      /^Elements: \d+ added, 0 removed, 0 changed\. Relations: \d+ added, 0 rem/,
    );
    const lines = added.filter((line) => line.startsWith("+ "));
    const names = lines.map((line) => must(line.split(": ")[0]).slice(2));
    const isRelation = (name: string) => name.includes(" -> ");
    for (const part of [names.filter(isRelation), names.filter((name) => !isRelation(name))]) {
      expect(part.length).toBeGreaterThan(1);
      expect(part).toEqual(part.toSorted((a, b) => (a < b ? -1 : 1)));
    }
    // Everything has a module, and nothing is read of the deployment.
    for (const name of names.flatMap((each) => each.split(" -> ")))
      expect(name).toMatch(/^(?:app|network)\.\w+$/);
    expect(
      diffModels(golden, "")
        .split("\n")
        .filter((line) => line.startsWith("- ")),
    ).toEqual(lines.map((line) => line.replace("+", "-")));
    // Added before the others, by the order alone.
    expect(
      diffModels(golden.replaceAll("vpcMain", "zz"), golden.replaceAll("vpcMain", "aa")),
    ).toMatch(/\+ network\.aa: .*\n- network\.zz: /);
  });

  it("shows a description that `describe` gives, and not that a new element has the address as its own", () => {
    const own = "description 'aws_vpc.main'";
    expect(golden).toContain(own);
    const line = 'network.vpcMain: network "vpc", aws_vpc.main';
    expect(diffModels(golden, golden.replace(own, "description 'It\\'s \\\\ here'"))).toBe(
      `Elements: 0 added, 0 removed, 1 changed. Relations: 0 added, 0 removed, 0 changed.

### Elements

\`\`\`diff
- ${line}
+ ${line}, "It's \\\\ here"
\`\`\``,
    );
    expect(diffModels("", golden)).toContain(`+ ${line}\n`);
  });

  it("shows a description in the box of a module call too, and the default of none", () => {
    const queues = 'resource "aws_sqs_queue" "a" {}\nresource "aws_sqs_queue" "b" {}\n';
    const call = (name: string) => `module "${name}" {\n  source = "./${name}"\n}\n`;
    const input = planOf({ modules: { "": call("m") + call("n"), m: queues, n: queues } });
    const modelOf = (describe: Readonly<Record<string, string>>) =>
      generate([input], parseConfig({ foldModules: true, describe }, "c.ts")).model;
    const before = modelOf({});
    expect(before).toContain("module-m = module");
    const line = 'terraform.mSqsQueueA: queue "a", module.m.aws_sqs_queue.a';
    expect(diffModels("", before)).toContain(`+ ${line}\n`);
    expect(diffModels(before, modelOf({ "terraform.mSqsQueueA": "Jobs" }))).toContain(
      `- ${line}\n+ ${line}, "Jobs"\n`,
    );
  });

  it("shows a quote as it is, and lets no title end the block", () => {
    const after = golden.replace("function 'App'", "function 'it\\'s ``` <b>'");
    const diff = diffModels(golden, after);
    expect(diff).toContain(
      `+ app.lambdaFunctionApp: function "it's ''' <b>", aws_lambda_function.app`,
    );
    expect(diff.match(/```/g)).toHaveLength(2);
  });
});
