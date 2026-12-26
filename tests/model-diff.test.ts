import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { diffModels } from "../src/core/index.js";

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
- app.lambdaFunctionApp -> network.snsTopicAlerts: publish (iam, high)
+ app.lambdaFunctionApp -> network.snsTopicAlerts: write (iam, high)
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
    const rest = "The elements and relations stay the same; evidence, frames or views change.";
    expect(diffModels(golden, golden.replace("autoLayout TopBottom", "autoLayout LeftRight"))).toBe(
      rest,
    );
    expect(diffModels(golden, golden.replaceAll("\n", "\r\n"))).toBe(rest);
    expect(diffModels("", "views {\n}\n")).toBe(rest);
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
