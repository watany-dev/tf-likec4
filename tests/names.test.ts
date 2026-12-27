import { describe, expect, it } from "vite-plus/test";
import { arrows, planOf } from "./plans.js";
import type { TestPlan } from "./plans.js";
import { generate } from "./output-contract.js";
import { tell } from "./relate.js";

/** The relations of a function that may do `action` on `resource`, given as its configuration has it. */
const granted = (
  blocks: string,
  action: string,
  resource: string,
  more: Partial<TestPlan> = {},
): readonly string[] =>
  arrows(
    generate([
      planOf({
        modules: {
          "": `${blocks}
resource "aws_iam_role" "f" {}
resource "aws_lambda_function" "f" {
  role = aws_iam_role.f.arn
}
resource "aws_iam_role_policy" "f" {
  role = aws_iam_role.f.id
  policy = jsonencode({ Statement = [{ Effect = "Allow", Action = "${action}", Resource = ${resource} }] })
}
`,
        },
        ...more,
      }),
    ]).model,
  ).map((arrow) => arrow.replace("lambdaFunctionF ", ""));

const TABLE = 'resource "aws_dynamodb_table" "t" {\n  name = "orders"\n}\n';

describe("what an ARN written in the configuration names", () => {
  it.each([
    ["aws_cloudwatch_event_bus", 'name = "x-1"', "events:PutEvents", "events:R:A:event-bus/x-1"],
    ["aws_dynamodb_table", 'name = "x-1"', "dynamodb:PutItem", "dynamodb:R:A:table/x-1"],
    [
      "aws_codedeploy_app",
      'name = "x-1"',
      "codedeploy:CreateDeployment",
      "codedeploy:R:A:application:x-1",
    ],
    ["aws_eks_cluster", 'name = "x-1"', "eks:DescribeCluster", "eks:R:A:cluster/x-1"],
    ["aws_kinesis_stream", 'name = "x-1"', "kinesis:PutRecord", "kinesis:R:A:stream/x-1"],
    [
      "aws_kinesis_firehose_delivery_stream",
      'name = "x-1"',
      "firehose:PutRecord",
      "firehose:R:A:deliverystream/x-1",
    ],
    [
      "aws_lambda_function",
      'function_name = "x-1"',
      "lambda:InvokeFunction",
      "lambda:R:A:function:x-1",
    ],
    ["aws_s3_bucket", 'bucket = "x-1"', "s3:PutObject", "s3:::x-1/*"],
    [
      "aws_secretsmanager_secret",
      'name = "x-1"',
      "secretsmanager:GetSecretValue",
      "secretsmanager:R:A:secret:x-1-??????",
    ],
    [
      "aws_sfn_state_machine",
      'name = "x-1"',
      "states:StartExecution",
      "states:R:A:stateMachine:x-1",
    ],
    ["aws_sns_topic", 'name = "x-1"', "sns:Publish", "sns:R:A:x-1"],
    ["aws_sqs_queue", 'name = "x-1"', "sqs:SendMessage", "sqs:R:A:x-1"],
    ["aws_ssm_parameter", 'name = "/x/1"', "ssm:GetParameter", "ssm:R:A:parameter/x/1"],
    ["aws_ssm_parameter", 'name = "x-1"', "ssm:GetParameter", "ssm:R:A:parameter/x-1"],
  ])("is the %s with %s for %s on arn:aws:%s", (type, name, action, arn) => {
    const text = arn.replace(":R:", ":ap-northeast-1:").replace(":A:", ":123456789012:");
    const blocks = `resource "${type}" "named" {\n  ${name}\n}\n`;
    expect(granted(blocks, action, `"arn:aws:${text}"`)).toHaveLength(1);
    // Another name, another service.
    expect(granted(blocks.replace(/x([-/])1/, "x$12"), action, `"arn:aws:${text}"`)).toEqual([]);
    expect(granted(blocks, action, `"arn:aws:other${text}"`)).toEqual([]);
  });

  it("is a resource for what is below its name, the longest name that one has", () => {
    const arn = "arn:aws:dynamodb:ap-northeast-1:123456789012:table/orders";
    for (const below of ["", "/index/*", "/*", ":x"])
      expect(granted(TABLE, "dynamodb:GetItem", `"${arn}${below}"`)).toEqual([
        "read dynamodbTableT",
      ]);
    expect(granted(TABLE, "dynamodb:GetItem", `"${arn}-2"`)).toEqual([]);
    const buckets = ["a", "b"].map(
      (name) => `resource "aws_s3_bucket" "${name}" {\n  bucket = "x"\n}\n`,
    );
    expect(granted(buckets[0] as string, "s3:GetObject", '"arn:aws:s3:::x/y/*"')).toEqual([
      "read s3BucketA",
    ]);
    // Two blocks have the name, so it says nothing.
    expect(granted(buckets.join(""), "s3:GetObject", '"arn:aws:s3:::x/y/*"')).toEqual([]);
  });

  it("is found when only the account, the region or the partition is not known", () => {
    const data =
      'data "aws_caller_identity" "me" {}\ndata "aws_region" "here" {}\ndata "aws_partition" "p" {}\n';
    const arn =
      "arn:${data.aws_partition.p.partition}:dynamodb:${data.aws_region.here.name}:" +
      "${data.aws_caller_identity.me.account_id}:table/orders";
    expect(granted(data + TABLE, "dynamodb:GetItem", `"${arn}"`)).toEqual(["read dynamodbTableT"]);
  });

  it("is a resource of the same region alone", () => {
    const provider = (region: string) => `provider "aws" {\n  region = "${region}"\n}\n`;
    const arn = '"arn:aws:dynamodb:us-east-1:123456789012:table/orders"';
    expect(granted(provider("us-east-1") + TABLE, "dynamodb:GetItem", arn)).toHaveLength(1);
    expect(granted(provider("eu-west-1") + TABLE, "dynamodb:GetItem", arn)).toEqual([]);
    // An ARN without a region, and one whose region only AWS knows, name one of any.
    const bucket = 'resource "aws_s3_bucket" "b" {\n  bucket = "x"\n}\n';
    expect(granted(provider("eu-west-1") + bucket, "s3:GetObject", '"arn:aws:s3:::x/*"')).toEqual([
      "read s3BucketB",
    ]);
    const here = arn.replace("us-east-1", "${data.aws_region.here.name}");
    const blocks = `${provider("eu-west-1")}data "aws_region" "here" {}\n${TABLE}`;
    expect(granted(blocks, "dynamodb:GetItem", here)).toEqual(["read dynamodbTableT"]);
  });

  it("is what a data source reads by the name of a resource", () => {
    const data = 'data "aws_dynamodb_table" "d" {\n  name = "orders"\n}\n';
    const of = "data.aws_dynamodb_table.d.arn";
    expect(granted(data + TABLE, "dynamodb:GetItem", of)).toEqual(["read dynamodbTableT"]);
    expect(granted(data + TABLE.replace("orders", "o"), "dynamodb:GetItem", of)).toEqual([]);
    expect(granted(data + TABLE.replace(/ {2}name.*\n/, ""), "dynamodb:GetItem", of)).toEqual([]);
  });

  it("is less sure by a name than by a reference", () => {
    const queue = (argument: string) => `
resource "aws_sqs_queue" "q" {
  name = "jobs"
}
data "aws_sqs_queue" "d" {
  ${argument}
}
resource "aws_sns_topic" "t" {}
resource "aws_sns_topic_subscription" "s" {
  topic_arn = aws_sns_topic.t.arn
  endpoint  = data.aws_sqs_queue.d.arn
}
`;
    const by = (argument: string) => tell(queue(argument)).relations;
    expect(by('name = "jobs"')).toEqual(["snsTopicT trigger sqsQueueQ (event-source, medium)"]);
    expect(by("arn = aws_sqs_queue.q.arn")).toEqual([
      "snsTopicT trigger sqsQueueQ (event-source, high)",
    ]);
  });

  it.each([
    ["its name", "aws_dynamodb_table", "name = aws_dynamodb_table.t.name", 1],
    ["the name of another type", "aws_kinesis_stream", "name = aws_dynamodb_table.t.name", 0],
    ["an id", "aws_vpc_endpoint", "id = aws_dynamodb_table.t.vpc_endpoint_id", 1],
    ["an ARN", "aws_arn", "arn = aws_dynamodb_table.t.arn", 1],
    ["an ARN that is written", "aws_arn", 'arn = "arn:aws:dynamodb:::table/orders"', 1],
    ["what else it asks for", "aws_dynamodb_table", "tags = aws_dynamodb_table.t.tags", 0],
  ])("is what a data source refers to by %s", (_, type, argument, count) => {
    const data = `data "${type}" "d" {\n  ${argument}\n}\n`;
    expect(granted(data + TABLE, "dynamodb:GetItem", `data.${type}.d.arn`)).toHaveLength(count);
  });

  it("is no table by a name that only starts with that of one", () => {
    const data = 'data "aws_dynamodb_table" "d" {\n  name = "${aws_dynamodb_table.t.id}-2"\n}\n';
    const unnamed = TABLE.replace(/ {2}name.*\n/, "");
    expect(granted(data + unnamed, "dynamodb:GetItem", "data.aws_dynamodb_table.d.arn")).toEqual(
      [],
    );
  });
});
