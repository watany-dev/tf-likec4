import { describe, expect, it } from "vite-plus/test";
import { InputError } from "../src/core/errors.js";
import type { Json, JsonObject } from "../src/core/ir.js";
import { readPlan } from "../src/core/plan.js";
import { overlayOf } from "../src/core/source.js";
import { planJson } from "./plans.js";

const read = (json: Json) => readPlan(json, "plan.json", "app", overlayOf(new Map()));
const plan = (parts: JsonObject): JsonObject => ({
  format_version: "1.2",
  configuration: {},
  planned_values: {},
  ...parts,
});

const errorOf = (json: Json) => {
  try {
    read(json);
  } catch (error) {
    if (error instanceof InputError) return error;
    throw error;
  }
  return undefined;
};

describe("readPlan", () => {
  it.each<[string, Json, string]>([
    ["an array", [], "plan.json is not the JSON of a Terraform plan."],
    ["another tool's", { plan: 1 }, "plan.json is not the JSON of a Terraform plan."],
    [
      "a state",
      { format_version: "1.0", values: {} },
      "plan.json is not the JSON of a Terraform plan.",
    ],
    [
      "a later format",
      plan({ format_version: "2.0" }),
      'plan.json has the plan format version "2.0"; only 1.x is supported.',
    ],
    [
      "no format",
      { configuration: {}, planned_values: {} },
      "plan.json has the plan format version null; only 1.x is supported.",
    ],
    [
      "a failed run",
      plan({ errored: true }),
      "plan.json is the plan of a run that failed, so it is not complete.",
    ],
  ])("does not read %s", (_, json, message) => {
    const error = errorOf(json);
    const [first, fix] = (error?.message ?? "").split("\nFix: ");
    expect(first).toBe(message);
    expect(fix).toContain("terraform plan");
  });

  it("reads a plan with nothing in it", () => {
    const { module, modules, planned, variables, regions, backend, warnings } = read(plan({}));
    expect(module.blocks).toEqual([]);
    expect(module.locals).toBeUndefined();
    expect([modules.length, planned.size, variables.size, regions.size]).toEqual([1, 0, 0, 0]);
    expect([backend, warnings]).toEqual([undefined, []]);
  });

  it("reads blocks by address, and the keys of their instances through the modules", () => {
    const { planned, module } = read(
      planJson({
        modules: {
          "": `
module "b" {
  source   = "./b"
  for_each = { x = 1, y = 2 }
}
resource "aws_sqs_queue" "z" {}
resource "aws_sqs_queue" "none" {
  count = 0
}
data "aws_region" "now" {}
`,
          b: 'module "module" {\n source = "./c"\n}\n',
          "b.module": 'resource "aws_sqs_queue" "q" {\n count = 2\n}\n',
        },
        keys: { "aws_sqs_queue.none": [] },
      }),
    );
    expect(module.blocks.map(({ address, data }) => [address, data])).toEqual([
      ["aws_sqs_queue.none", false],
      ["aws_sqs_queue.z", false],
      ["data.aws_region.now", true],
    ]);
    expect(
      [...planned].map(([{ address }, instances]) => [address, instances.map(({ keys }) => keys)]),
    ).toEqual([
      ["aws_sqs_queue.z", [[undefined]]],
      [
        "module.b.module.module.aws_sqs_queue.q",
        [
          ["x", undefined, 0],
          ["x", undefined, 1],
          ["y", undefined, 0],
          ["y", undefined, 1],
        ],
      ],
    ]);
  });

  it("reads the variables, and the region of each provider of the root module", () => {
    const { variables, regions } = read(
      plan({
        variables: { a: { value: "x" }, b: {}, c: 1 },
        configuration: {
          provider_config: {
            aws: { expressions: { region: { constant_value: "eu-west-1" } } },
            "aws.us": { expressions: { region: { references: ["var.region"] } } },
            "aws.none": { expressions: {} },
            "module.m:aws": {
              module_address: "module.m",
              expressions: { region: { constant_value: "us-east-1" } },
            },
          },
        },
      }),
    );
    expect([...variables]).toEqual([["a", "x"]]);
    expect([...regions]).toEqual([
      ["aws", { type: "literal", value: "eu-west-1" }],
      [
        "aws.us",
        {
          type: "mentions",
          refs: [{ type: "attribute", of: { type: "variable", name: "var" }, name: "region" }],
        },
      ],
    ]);
  });

  it("reads the longest references alone, and passes over what is no reference", () => {
    const { module } = read(
      plan({
        configuration: {
          root_module: {
            resources: [
              {
                address: "aws_sqs_queue.a",
                mode: "managed",
                type: "aws_sqs_queue",
                name: "a",
                expressions: {
                  name: { references: ["var.names[0]", "var.names", "var.na", 1, "?"] },
                  block: { nested: { constant_value: [1, { a: null }] } },
                  other: 5,
                },
              },
              { address: 1 },
              "no resource",
            ],
            outputs: { a: { expression: { constant_value: true } }, b: 1 },
            module_calls: { m: { module: {} }, n: 1 },
          },
        },
      }),
    );
    const [block, ...others] = module.blocks;
    expect(others).toEqual([]);
    const name = block?.body.attributes.get("name");
    expect(name?.type === "mentions" ? name.refs.map(({ type }) => type) : []).toEqual([
      "index",
      "attribute",
      "mentions",
    ]);
    expect(block?.body.blocks.map(({ type, body }) => [type, [...body.attributes.keys()]])).toEqual(
      [["block", ["nested"]]],
    );
    expect([...module.outputs.keys()]).toEqual(["a"]);
    expect([...module.calls.keys()]).toEqual(["m"]);
  });
});
