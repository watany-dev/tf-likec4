import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { classify, isPolling, kindFor } from "../src/core/iam-actions.js";
import { matches } from "../src/core/wildcard.js";

const DATA = [
  "dynamodb:BatchWriteItem",
  "dynamodb:GetItem",
  "dynamodb:Query",
  "es:ESHttpPost",
  "events:PutEvents",
  "kinesis:PutRecords",
  "lambda:InvokeFunction",
  "s3:GetObject",
  "s3:PutObject",
  "secretsmanager:GetSecretValue",
  "sns:Publish",
  "sqs:SendMessage",
  "ssm:GetParametersByPath",
  "states:StartExecution",
];
const POLLING = [
  "sqs:ReceiveMessage",
  "sqs:DeleteMessage",
  "dynamodb:GetRecords",
  "dynamodb:DescribeStream",
  "kinesis:GetShardIterator",
  "kinesis:ListShards",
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
