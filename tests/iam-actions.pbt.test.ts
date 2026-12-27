import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { classify, isPolling, kindFor } from "../src/core/iam-actions.js";
import { matches } from "../src/core/wildcard.js";

const DATA = [
  "dynamodb:BatchGetItem",
  "dynamodb:BatchWriteItem",
  "dynamodb:ConditionCheckItem",
  "dynamodb:DeleteItem",
  "dynamodb:GetItem",
  "dynamodb:PutItem",
  "dynamodb:Query",
  "dynamodb:Scan",
  "dynamodb:UpdateItem",
  "ecr:BatchGetImage",
  "ecr:PutImage",
  "es:ESHttpDelete",
  "es:ESHttpGet",
  "es:ESHttpHead",
  "es:ESHttpPatch",
  "es:ESHttpPost",
  "es:ESHttpPut",
  "events:PutEvents",
  "execute-api:Invoke",
  "firehose:PutRecord",
  "firehose:PutRecordBatch",
  "kinesis:PutRecord",
  "kinesis:PutRecords",
  "lambda:InvokeFunction",
  "lambda:InvokeFunctionUrl",
  "logs:GetLogEvents",
  "logs:PutLogEvents",
  "s3:DeleteObject",
  "s3:GetObject",
  "s3:ListBucket",
  "s3:PutObject",
  "secretsmanager:GetSecretValue",
  "secretsmanager:PutSecretValue",
  "secretsmanager:UpdateSecret",
  "sns:Publish",
  "sqs:SendMessage",
  "ssm:GetParameter",
  "ssm:GetParameterHistory",
  "ssm:GetParameters",
  "ssm:GetParametersByPath",
  "ssm:PutParameter",
  "states:StartExecution",
  "states:StartSyncExecution",
];
const POLLING = [
  "sqs:ChangeMessageVisibility",
  "sqs:DeleteMessage",
  "sqs:GetQueueAttributes",
  "sqs:GetQueueUrl",
  "sqs:ReceiveMessage",
  "dynamodb:DescribeStream",
  "dynamodb:GetRecords",
  "dynamodb:GetShardIterator",
  "dynamodb:ListStreams",
  "kinesis:DescribeStream",
  "kinesis:DescribeStreamConsumer",
  "kinesis:DescribeStreamSummary",
  "kinesis:GetRecords",
  "kinesis:GetShardIterator",
  "kinesis:ListShards",
  "kinesis:ListStreams",
  "kinesis:SubscribeToShard",
];

/** An action with parts of its name after the service written as `*`, and letters as `?`. */
const wildcardOf = (actions: readonly string[]) =>
  fc
    .tuple(fc.constantFrom(...actions), fc.array(fc.tuple(fc.nat(30), fc.nat(8)), { maxLength: 3 }))
    .map(([action, cuts]) => {
      const start = action.indexOf(":") + 1;
      let name = action.slice(start);
      for (const [at, length] of cuts)
        name =
          length === 0
            ? name.slice(0, at) + name.slice(at).replace(/^[^*]/, "?")
            : `${name.slice(0, at)}*${name.slice(at + length - 1)}`;
      return [action, action.slice(0, start) + name] as const;
    });

describe("IAM actions with a wildcard", () => {
  it.each([...DATA, ...POLLING])("are read as %s when that is all that they allow", (action) => {
    // No rule tells anything of a name that starts with a wildcard.
    const written = action.replace(/:./, ":?");
    expect(classify(written)).toEqual(expect.arrayContaining([...classify(action)]));
    expect(isPolling(written)).toBe(POLLING.includes(action));
  });

  it("INV-12: have every class of an action that they allow, in any case", () => {
    fc.assert(
      fc.property(wildcardOf([...DATA, ...POLLING]), fc.boolean(), ([action, written], upper) => {
        const allowed = upper ? written.toUpperCase() : written;
        expect(classify(allowed)).toEqual(expect.arrayContaining([...classify(action)]));
      }),
    );
  });

  it("INV-9: are no polling when they allow an action on data that no poller takes", () => {
    fc.assert(
      fc.property(wildcardOf(DATA), ([, written]) => {
        expect(isPolling(written)).toBe(false);
      }),
    );
  });

  it("match what a regular expression of the same meaning does", () => {
    const text = fc.string({ unit: fc.constantFrom("a", "b", "*"), maxLength: 8 });
    const pattern = fc.string({ unit: fc.constantFrom("a", "b", "*", "?"), maxLength: 8 });
    fc.assert(
      fc.property(pattern, text, (one, other) => {
        const same = new RegExp(`^${one.replaceAll("*", ".*").replaceAll("?", ".")}$`);
        expect(matches(one, other)).toBe(same.test(other));
      }),
      { numRuns: 1000 },
    );
    expect(matches("*a".repeat(50), "a".repeat(5000) + "b")).toBe(false);
  });

  it.each([
    ["dynamodb:*Item", "readwrite"],
    ["dynamodb:Batch*", "readwrite"],
    ["s3:*Object", "readwrite"],
    ["s3:Get*", "read"],
    ["es:ESHttp*", "readwrite"],
    ["states:Start*", "invoke"],
    ["states:*", "invoke"],
    ["lambda:*", "invoke"],
    ["sns:*", "publish"],
    ["events:*", "publish"],
    ["firehose:*", "write"],
    ["sqs:*", "readwrite"],
    ["sqs:Get*", "uses"],
    // Not in the table: by the start of the name, and by nothing.
    ["glue:Get*", "read"],
    ["glue:*Table", "uses"],
    ["glue:*", "readwrite"],
    ["*", "readwrite"],
  ])("draw %s as %s", (action, kind) => {
    expect(kindFor([action])).toBe(kind);
  });

  it.each([
    ["sqs:Receive*", true],
    ["sqs:DeleteMessage*", true],
    ["sqs:GetQueue*", true],
    ["kinesis:Get*", true],
    ["kinesis:Describe*", true],
    ["kinesis:List*", true],
    ["dynamodb:*Stream?", true],
    ["dynamodb:Get*", false],
    ["sqs:*", false],
    ["glue:Get*", false],
    ["*", false],
  ])("take %s for polling: %s", (action, polls) => {
    expect(isPolling(action)).toBe(polls);
  });
});
