import { describe, expect, it } from "vite-plus/test";
import { generate } from "./output-contract.js";
import { planOf } from "./plans.js";
import type { TestPlan } from "./plans.js";

const OUTSIDE = '"arn:aws:sqs:eu-west-1:123456789012:elsewhere"';
const TEXT = `
resource "aws_s3_bucket" "b" {}
resource "aws_s3_bucket_policy" "p" {
  bucket = "elsewhere"
}
resource "aws_iam_role" "idle" {}
resource "aws_iam_role_policy" "idle" {
  role   = aws_iam_role.idle.id
  policy = jsonencode({ Statement = [] })
}
resource "aws_iam_role" "f" {}
resource "aws_lambda_function" "f" {
  role = aws_iam_role.f.arn
}
resource "aws_iam_role_policy" "f" {
  role = aws_iam_role.f.id
  policy = jsonencode({ Statement = [
    { Action = "s3:List*", Resource = "*" },
    { NotAction = "s3:*", Resource = aws_s3_bucket.b.arn },
    { Action = "sqs:SendMessage", Resource = ${OUTSIDE} },
    { Action = "sqs:SendMessage", Resource = var.name },
  ] })
}
variable "name" {
  default = "x"
}
resource "aws_sns_topic" "t" {}
resource "aws_sns_topic_subscription" "s" {
  topic_arn = aws_sns_topic.t.arn
  endpoint  = ${OUTSIDE}
}
resource "aws_cloudwatch_log_group" "g" {}
resource "aws_cloudtrail" "a" {
  cloud_watch_logs_group_arn = aws_cloudwatch_log_group.g.arn
}
resource "aws_cloudtrail" "b" {
  cloud_watch_logs_group_arn = aws_cloudwatch_log_group.g.arn
}
resource "aws_cloudwatch_log_subscription_filter" "s" {
  log_group_name  = aws_cloudwatch_log_group.g.name
  destination_arn = aws_lambda_function.f.arn
}
`;

/** What the plan alone does not tell. */
const VAGUE = `
resource "aws_sqs_queue" "a" {}
resource "aws_sqs_queue" "b" {}
resource "aws_sns_topic" "a" {}
resource "aws_sns_topic" "b" {}
resource "aws_iam_role" "v" {}
resource "aws_lambda_function" "v" {
  role = aws_iam_role.v.arn
}
resource "aws_iam_role_policy" "v" {
  role   = aws_iam_role.v.id
  policy = jsonencode({ Statement = [{ Action = "sqs:SendMessage", Resource = aws_sqs_queue.a.arn }] })
}
locals {
  topic = aws_sns_topic.a.arn
  also  = aws_sns_topic.b.arn
}
resource "aws_sns_topic_subscription" "local" {
  topic_arn = coalesce(local.topic, local.also)
  endpoint  = aws_sqs_queue.a.arn
}
resource "aws_sns_topic_subscription" "any" {
  for_each  = { a = [aws_sns_topic.a.arn, aws_sqs_queue.a.arn], b = [aws_sns_topic.b.arn, aws_sqs_queue.b.arn] }
  topic_arn = each.value[0]
  endpoint  = each.value[1]
}
`;

const told = (plans: readonly TestPlan[]) => {
  const { warnings, unlisted } = generate(plans.map(planOf));
  return [...warnings.filter((each) => !each.includes("--verbose")), ...unlisted];
};

describe("the resource that a warning names", () => {
  it.each([
    ["with the .tf files", { modules: { "": TEXT } }, 8],
    ["from the plan alone", { modules: { "": VAGUE }, planOnly: true }, 4],
  ])("has the name of its root module when there are several, %s", (_, plan, count) => {
    const alone = told([{ ...plan, root: "app" }]);
    expect(alone).toHaveLength(count);
    for (const each of alone) expect(each).toMatch(/^aws_/);
    // In both roots, and with any other block that it names too.
    const named = (root: string) =>
      alone.map((each) => each.replaceAll(/\baws_\w+\.\w+/g, `${root}/$&`));
    expect(
      told([
        { ...plan, root: "app" },
        { ...plan, root: "net" },
      ]).sort(),
    ).toEqual([...named("app"), ...named("net")].sort());
    // Two environments of one root module say the same of it.
    expect(
      told([
        { ...plan, root: "app", environment: "dev" },
        { ...plan, root: "app", environment: "prod" },
      ]),
    ).toEqual(alone);
  });

  it("is told with the locals that the plan does not describe", () => {
    expect(told([{ modules: { "": VAGUE }, planOnly: true, root: "app" }])).toContainEqual(
      expect.stringMatching(
        /^aws_sns_topic_subscription\.local: topic_arn refers to local\.also, local\.topic, which /,
      ),
    );
  });

  it("has it for .tf files that do not match the plan, and a file has none", () => {
    const stale = (root: string, text: string) => ({
      ...planOf({ modules: { "": 'resource "aws_sqs_queue" "q" {}' }, root }),
      sources: new Map([["", [{ name: `${root}.tf`, text }]]]),
    });
    const { warnings } = generate([stale("app", ""), stale("net", "resource {")]);
    expect(warnings).toEqual([
      expect.stringMatching(/^app\/aws_sqs_queue\.q: the \.tf files do not match the plan/),
      expect.stringMatching(/^net\.tf:1: expected a name/),
    ]);
  });
});
