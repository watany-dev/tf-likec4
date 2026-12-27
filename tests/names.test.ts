import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { jsonOf } from "../src/core/index.js";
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

  it("is a resource for what is below its name", () => {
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

  it("is a resource of any region when it is a name and no ARN", () => {
    const blocks = `provider "aws" {
  region = "eu-west-1"
}
resource "aws_lambda_function" "f" {
  function_name = "worker"
}
resource "aws_sqs_queue" "jobs" {}
resource "aws_lambda_event_source_mapping" "jobs" {
  event_source_arn = aws_sqs_queue.jobs.arn
  function_name    = "worker"
}
`;
    const { model } = generate([planOf({ modules: { "": blocks } })]);
    expect(arrows(model)).toEqual(["sqsQueueJobs trigger lambdaFunctionF"]);
  });

  it("is a resource of a region that a wildcard stands for", () => {
    const at = (region: string, written: string) =>
      granted(
        `provider "aws" {\n  region = "${region}"\n}\n${TABLE}`,
        "dynamodb:GetItem",
        `"arn:aws:dynamodb:${written}:*:table/orders"`,
      );
    for (const written of ["*", "us-*", "us-east-?", "*-1"])
      expect(at("us-east-1", written)).toEqual(["read dynamodbTableT"]);
    for (const written of ["eu-*", "us-east-??", "us-*-2"])
      expect(at("us-east-1", written)).toEqual([]);
    // One of which a part is not known can be any that has the rest.
    const partly = "${terraform_data.x.id}-1";
    expect(at("us-east-1", partly)).toEqual(["read dynamodbTableT"]);
    expect(at("us-east-2", partly)).toEqual([]);
  });

  it("is no resource when the name has a wildcard, and one when only what is after it has", () => {
    const tables = ["orders", "orders-dev"]
      .map((name, at) => `resource "aws_dynamodb_table" "t${at}" {\n  name = "${name}"\n}\n`)
      .join("");
    const read = (resource: string) =>
      granted(tables, "dynamodb:GetItem", `"arn:aws:dynamodb:*:*:${resource}"`);
    for (const name of ["orders-*", "*-dev", "orders-de?", "order*", "*", "orders*/index/*"])
      expect(read(`table/${name}`)).toEqual([]);
    for (const after of ["", "/*", "/index/*", "/index/by-?"])
      expect(read(`table/orders-dev${after}`)).toEqual(["read dynamodbTableT1"]);
  });

  const NESTED = [
    ["aws_ecr_repository", "ecr:PutImage", "ecr:us-east-1:1:repository/", ""],
    ["aws_ssm_parameter", "ssm:GetParameter", "ssm:us-east-1:1:parameter/", ""],
    ["aws_ssm_parameter", "ssm:GetParameter", "ssm:us-east-1:1:parameter", "/"],
    [
      "aws_secretsmanager_secret",
      "secretsmanager:GetSecretValue",
      "secretsmanager:us-east-1:1:secret:",
      "",
    ],
    ["aws_cloudwatch_event_bus", "events:PutEvents", "events:us-east-1:1:event-bus/", ""],
  ] as const;
  it("INV-9: is no resource whose name is the start of another one with a slash", () => {
    const word = fc.stringMatching(/^[a-z][a-z0-9]{0,3}$/);
    const nameArb = fc.array(word, { minLength: 1, maxLength: 3 }).map((words) => words.join("/"));
    fc.assert(
      fc.property(
        fc.constantFrom(...NESTED),
        fc.uniqueArray(nameArb, { minLength: 1, maxLength: 3 }),
        nameArb,
        ([type, action, arn, start], names, named) => {
          const blocks = names.map(
            (name, at) => `resource "${type}" "r${at}" {\n  name = "${start}${name}"\n}\n`,
          );
          const found = granted(blocks.join(""), action, `"arn:aws:${arn}${start}${named}"`);
          expect(found.map((each) => each.at(-1))).toEqual(
            names.includes(named) ? [`${names.indexOf(named)}`] : [],
          );
        },
      ),
    );
  });

  it("is a secret for its name with the six letters that AWS adds, or what stands for them", () => {
    const secret = (key: string, name: string) =>
      `resource "aws_secretsmanager_secret" "${key}" {\n  name = "${name}"\n}\n`;
    const read = (blocks: string, name: string) =>
      granted(
        blocks,
        "secretsmanager:GetSecretValue",
        `"arn:aws:secretsmanager:us-east-1:111122223333:secret:${name}"`,
      );
    const one = secret("db", "app/db");
    for (const end of ["", "-a1B2c3", "-??????", "-*", "-a1B2c3:user::", ":user::"])
      expect(read(one, `app/db${end}`)).toEqual(["read secretsmanagerSecretDb"]);
    for (const end of ["-a1B2c", "-a1B2c3d", "-a1B2c3/x", "a1B2c3", "/other-*", "*", "-**"])
      expect(read(one, `app/db${end}`)).toEqual([]);
    // The one with the whole name comes first.
    expect(read(one + secret("other", "app/db-abcdef"), "app/db-abcdef")).toEqual([
      "read secretsmanagerSecretOther",
    ]);
  });

  it("is a role or a policy by its path and name", () => {
    const allowed = (path: string, arn: string) =>
      arrows(
        generate([
          planOf({
            modules: {
              "": `resource "aws_sqs_queue" "q" {}
resource "aws_iam_role" "r" {
  name = "deployer"
  ${path}
}
resource "aws_iam_policy" "p" {
  name   = "send"
  ${path}
  policy = jsonencode({ Statement = [{ Effect = "Allow", Action = "sqs:SendMessage", Resource = aws_sqs_queue.q.arn }] })
}
resource "aws_iam_role_policy_attachment" "a" {
  role       = "deployer"
  policy_arn = "arn:aws:iam::111122223333:policy/${arn}send"
}
resource "aws_lambda_function" "f" {
  role = "arn:aws:iam::111122223333:role/${arn}deployer"
}`,
            },
          }),
        ]).model,
      );
    const drawn = ["lambdaFunctionF write sqsQueueQ"];
    expect(allowed('path = "/app/"', "app/")).toEqual(drawn);
    expect(allowed("", "")).toEqual(drawn);
    expect(allowed('path = "/"', "")).toEqual(drawn);
    expect(allowed("path = null", "")).toEqual(drawn);
    expect(allowed('path = "/app/"', "")).toEqual([]);
    expect(allowed('path = "/app/"', "other/")).toEqual([]);
    expect(allowed("", "app/")).toEqual([]);
    expect(allowed("path = terraform_data.x.id", "")).toEqual([]);
  });

  it("has the name that the plan tells beside what that refers to", () => {
    const { plan, ...input } = planOf({
      modules: {
        "": `${TABLE}
resource "aws_lambda_function" "f" {
  environment {
    variables = { TABLE = "arn:aws:dynamodb:us-east-1:111122223333:table/orders" }
  }
}`,
      },
      planOnly: true,
    });
    const both = JSON.stringify(plan).replace(
      '"name":{"constant_value":"orders"}',
      '"name":{"constant_value":"orders","references":["var.none"]}',
    );
    expect(both).toContain("var.none");
    const { model } = generate([{ ...input, plan: jsonOf(both) }]);
    expect(arrows(model)).toEqual(["lambdaFunctionF uses dynamodbTableT"]);
  });

  it("is what a data source reads by the name of a resource", () => {
    const data = 'data "aws_dynamodb_table" "d" {\n  name = "orders"\n}\n';
    const of = "data.aws_dynamodb_table.d.arn";
    expect(granted(data + TABLE, "dynamodb:GetItem", of)).toEqual(["read dynamodbTableT"]);
    expect(granted(data + TABLE.replace("orders", "o"), "dynamodb:GetItem", of)).toEqual([]);
    expect(granted(data + TABLE.replace(/ {2}name.*\n/, ""), "dynamodb:GetItem", of)).toEqual([]);
  });

  it("is the secret of a version that has the name of it for its id", () => {
    const { relations, unlisted } = tell(`
resource "aws_secretsmanager_secret" "s" {
  name = "db"
}
resource "aws_secretsmanager_secret_version" "v" {
  secret_id = "db"
}
resource "aws_db_proxy" "p" {
  auth {
    secret_arn = aws_secretsmanager_secret_version.v.arn
  }
}
`);
    expect(relations).toEqual(["dbProxyP uses secretsmanagerSecretS (ref, high)"]);
    expect(unlisted).toEqual([]);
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
