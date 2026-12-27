import { describe, expect, it, vi } from "vite-plus/test";
import { InputError } from "../src/core/errors.js";
import { graphsOf } from "./graphs.js";
import { generate } from "./output-contract.js";
import { elementsOf, planOf } from "./plans.js";
import { resources, tell } from "./relate.js";

describe("what the plans have beside AWS resources", () => {
  it("counts resources of other providers by type, but not those that only help Terraform", () => {
    const { warnings, model } = tell(`
resource "github_repository" "a" {}
resource "github_repository" "b" {}
resource "azurerm_storage_account" "c" {}
resource "random_id" "d" {}
resource "null_resource" "e" {}
resource "aws_sqs_queue" "q" {}
`);
    expect(warnings).toEqual([
      "Resources of providers other than aws are not drawn: azurerm_storage_account (1), github_repository (2).",
    ]);
    expect(elementsOf(model)).toHaveLength(1);
  });
  it("draws a root module with nothing in it", () => {
    const { model, relations } = tell("");
    expect(model).toContain("terraform = module 'terraform' {");
    expect([elementsOf(model), relations]).toEqual([[], []]);
  });
});

describe("the region of a resource", () => {
  const regionsOf = (text: string) =>
    [...generate([planOf(text)]).model.matchAll(/= region '(.*)' \{|instanceOf \S+\.(\S+)/g)].map(
      ([, region, id]) => region ?? id,
    );
  it("is its own, else that of its provider, else not known", () => {
    expect(
      regionsOf(`
provider "aws" {
  region = "eu-west-1"
}
provider "aws" {
  alias  = "us"
  region = "us-east-1"
}
provider "aws" {
  alias = "none"
}
resource "aws_sqs_queue" "a" {}
resource "aws_sqs_queue" "b" {
  provider = aws.us
}
resource "aws_sqs_queue" "c" {
  region = "ap-northeast-1"
}
resource "aws_sqs_queue" "d" {
  provider = aws.none
}
`),
    ).toEqual([
      "sqsQueueD",
      "ap-northeast-1",
      "sqsQueueC",
      "eu-west-1",
      "sqsQueueA",
      "us-east-1",
      "sqsQueueB",
    ]);
  });
});

describe("a name in the configuration in place of a reference", () => {
  it("is found in lists and objects, as not certain", () => {
    const { relations } = tell(
      resources({
        "s3_bucket.b": 'bucket = "data"',
        "lambda_function.f": `environment {
    variables = { LIST = jsonencode(["arn:aws:s3:::data"]), BUCKET = "none" }
  }`,
        "sqs_queue.q": 'name = "jobs"',
        "sns_topic.t": "",
        "sns_topic_subscription.s": `topic_arn = aws_sns_topic.t.arn
  protocol = "sqs"
  endpoint = "arn:aws:sqs:eu-west-1:123456789012:jobs"`,
      }),
    );
    expect(relations).toEqual([
      "lambdaFunctionF uses s3BucketB (env, medium)",
      "snsTopicT trigger sqsQueueQ (event-source, medium)",
    ]);
  });
});

describe("an ARN that is in no plan", () => {
  it.each([
    ["written", "arn:aws:s3:::written", true],
    ["not written", "arn:aws:s3:::given", false],
  ])("is looked for in the configuration only once when %s", (_, arn, written) => {
    const [graph] = graphsOf(`locals {
  arns = ["arn:aws:s3:::other", "arn:aws:s3:::written/*"]
}`).graphs;
    const includes = vi.spyOn(String.prototype, "includes");
    try {
      const searches = () => includes.mock.calls.filter(([text]) => text === arn).length;
      expect(graph?.isWrittenArn(arn)).toBe(written);
      const first = searches();
      expect(first).toBeGreaterThan(0);
      expect(graph?.isWrittenArn(arn)).toBe(written);
      expect(searches()).toBe(first);
    } finally {
      includes.mockRestore();
    }
  });
});

describe("generate", () => {
  it("INV-13: is an error for two plans of one root module in one environment", () => {
    const messageOf = (environment: string | undefined) => {
      const input = { ...planOf({ modules: { "": "" }, root: "app" }), environment };
      try {
        generate([input, input]);
      } catch (error) {
        if (error instanceof InputError) return error.message.split("\n")[0];
      }
      throw new Error("did not fail");
    };
    expect(messageOf(undefined)).toBe("Two plans are of the root module app.");
    expect(messageOf("prod")).toBe("Two plans are of the root module app in the environment prod.");
  });
});
