import { describe, expect, it } from "vite-plus/test";
import { parseConfig } from "../src/core/config.js";
import type { UserConfig } from "../src/core/config.js";
import { explainPlans, InputError } from "../src/core/index.js";
import type { PlanInput } from "../src/core/index.js";
import { generate } from "./output-contract.js";
import { arrows, elementsOf, planOf } from "./plans.js";

const FILE = "tf-likec4.config.ts";
const SHOP = `
resource "aws_sqs_queue" "jobs" {}
resource "aws_sqs_queue" "dead" {}
resource "aws_vpc" "main" {}
resource "aws_subnet" "a" {
  vpc_id = aws_vpc.main.id
}
resource "aws_security_group" "api" {
  vpc_id = aws_vpc.main.id
}
resource "aws_lambda_function" "api" {
  function_name = "api"
  vpc_config {
    subnet_ids         = [aws_subnet.a.id]
    security_group_ids = [aws_security_group.api.id]
  }
}
resource "aws_lambda_event_source_mapping" "jobs" {
  event_source_arn = aws_sqs_queue.jobs.arn
  function_name    = aws_lambda_function.api.arn
}
`;
const shop = (root?: string): PlanInput =>
  planOf({ modules: { "": SHOP }, ...(root === undefined ? {} : { root }) });
const config = (value: UserConfig) => parseConfig(value, FILE);
const kindsOf = (value: UserConfig, inputs = [shop()]) =>
  Object.fromEntries(
    elementsOf(generate(inputs, config(value)).model).map(({ id, kind }) => [id, kind]),
  );

function failure(value: UserConfig, inputs = [shop()]): string {
  try {
    generate(inputs, config(value));
  } catch (error) {
    if (error instanceof InputError) return error.message;
    throw error;
  }
  throw new Error("did not fail");
}

describe("kinds", () => {
  it("names boxes by type or address, and an address wins whatever the order", () => {
    const expected = {
      lambdaFunctionApi: "function",
      sqsQueueDead: "database",
      sqsQueueJobs: "topic",
      vpcMain: "network",
    };
    expect(
      kindsOf({ kinds: { aws_sqs_queue: "topic", "aws_sqs_queue.dead": "database" } }),
    ).toEqual(expected);
    // `aws_sqs_queue` sorts after this address.
    expect(
      kindsOf({ kinds: { "terraform/aws_sqs_queue.dead": "database", aws_sqs_queue: "topic" } }),
    ).toEqual({ ...expected });
    // This one sorts before `aws_sqs_queue`, which must not be read after it.
    expect(
      kindsOf({ kinds: { aws_sqs_queue: "topic", "a/aws_sqs_queue.dead": "database" } }, [
        shop("a"),
        shop("b"),
      ]),
    ).toEqual({ ...expected, sqsQueueDead: "topic" });
    expect(
      kindsOf({ kinds: { aws_sqs_queue: "topic", "aws_sqs_queue.dead": "database" } }, [shop("a")]),
    ).toEqual(expected);
  });

  it("moves a box to the view of its new kind", () => {
    const { model } = generate([shop()], config({ kinds: { "aws_sqs_queue.dead": "alarm" } }));
    expect(model).toContain("view alarms of terraform {");
  });
});

describe("hide", () => {
  it("leaves out a box with its relations, and draws no frame of a hidden VPC", () => {
    const drawn = generate([shop()], config({ hide: ["aws_vpc", "aws_sqs_queue.jobs"] })).model;
    expect(elementsOf(drawn).map(({ id }) => id)).toEqual(["lambdaFunctionApi", "sqsQueueDead"]);
    expect(arrows(drawn)).toEqual([]);
    expect(drawn).not.toContain("subnets");
    expect(generate([shop()]).model).toContain("group 'Isolated subnets'");
  });

  it("keeps an environment and a root module whose boxes are all hidden", () => {
    const { model } = generate(
      [shop()],
      config({ hide: ["aws_vpc", "aws_sqs_queue", "aws_lambda_function"] }),
    );
    expect(elementsOf(model)).toEqual([]);
    expect(model).toContain("rootModule 'terraform'");
  });

  it("is what explain says of what is in the box", () => {
    const explained = (address: string) =>
      explainPlans([shop()], [address], config({ hide: ["aws_lambda_function"] })).at(-1);
    const said = `  not drawn: hide in ${FILE} names its box`;
    expect(explained("aws_lambda_function.api")).toBe(said);
    expect(explained("aws_security_group.api")).toBe(said);
    expect(explained("aws_sqs_queue.jobs")).toBe("  drawn as: terraform.sqsQueueJobs");
  });
});

describe("a key of kinds or hide that names nothing", () => {
  it("is an error that lists each with the nearest", () => {
    expect(failure({ kinds: { aws_sqs_queu: "topic" }, hide: ["aws_vpc.man", "zzz"] })).toBe(
      [
        `${FILE} has keys that name nothing in the diagram:`,
        '  kinds "aws_sqs_queu" (did you mean: aws_sqs_queue, aws_sqs_queue.dead, aws_sqs_queue.jobs?)',
        '  hide "aws_vpc.man" (did you mean: aws_vpc.main?)',
        '  hide "zzz"',
        "Fix: Name a box in kinds and hide by its Terraform type, or by a tfAddress of model.c4 with " +
          "<root>/ before it when there are several root modules.",
      ].join("\n"),
    );
  });

  it("holds for what is in the box of another, and for an address without its root of several", () => {
    expect(failure({ hide: ["aws_subnet"] })).toContain('hide "aws_subnet"');
    expect(failure({ hide: ["aws_vpc.main"] }, [shop("a"), shop("b")])).toContain(
      "did you mean: a/aws_vpc.main, b/aws_vpc.main",
    );
  });
});
