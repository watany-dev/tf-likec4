import { describe, expect, it } from "vite-plus/test";
import { Evaluator } from "../src/core/evaluate.js";
import { readPlan } from "../src/core/plan.js";
import { must } from "../src/core/must.js";
import { overlayOf } from "../src/core/source.js";
import { toJson, valuesAt } from "../src/core/value.js";
import { planOf } from "./plans.js";
import type { TestPlan } from "./plans.js";
import { tell } from "./relate.js";

/** An output of the first root module as JSON, or undefined when it is not known. */
function outputOf(name: string, ...plans: readonly TestPlan[]) {
  const read = plans.map((given) => {
    const { plan, file, root, sources } = planOf(given);
    return readPlan(plan, file, root, overlayOf(sources));
  });
  const evaluator = new Evaluator(read);
  return toJson(evaluator.output(evaluator.root(must(read[0])), name));
}

/** The `rule` blocks of `aws_x.a`, as JSON, of which each that is not known is undefined. */
function rulesOf(body: string, names = "") {
  const { plan, file, root, sources } = planOf({
    modules: { "": `${names}\nresource "aws_x" "a" {\n${body}\n}\n` },
  });
  const read = readPlan(plan, file, root, overlayOf(sources));
  const evaluator = new Evaluator([read]);
  const [block] = read.module.blocks;
  if (block === undefined) throw new Error("no block");
  return valuesAt(evaluator.body(block, evaluator.root(read), undefined), "rule").flatMap((rules) =>
    rules.type === "list" ? rules.items.map(toJson) : [],
  );
}

describe("a dynamic block", () => {
  // https://developer.hashicorp.com/terraform/language/expressions/dynamic-blocks
  it.each([
    [
      "a list by its index",
      '["b", "a"]',
      [
        { k: 0, v: "b" },
        { k: 1, v: "a" },
      ],
    ],
    [
      "a set by its items",
      'toset(["b", "a"])',
      [
        { k: "a", v: "a" },
        { k: "b", v: "b" },
      ],
    ],
    [
      "a map by its keys",
      '{ y = "b", x = "a" }',
      [
        { k: "x", v: "a" },
        { k: "y", v: "b" },
      ],
    ],
    ["nothing", "[]", []],
  ])("repeats its content for %s", (_, over, expected) => {
    const content = "content {\n k = rule.key\n v = rule.value\n }";
    expect(rulesOf(`dynamic "rule" {\n for_each = ${over}\n ${content}\n}`)).toEqual(expected);
  });

  it("names what it is at with iterator, and leaves other names as they are", () => {
    expect(
      rulesOf(
        `dynamic "rule" {
  for_each = [1]
  iterator = each_rule
  labels   = ["x"]
  content {
    v = each_rule.value
    l = local.name
  }
}`,
        'locals {\n name = "n"\n}',
      ),
    ).toEqual([{ v: 1, l: "n" }]);
  });

  it("can be in another, and beside a block of its type", () => {
    expect(
      rulesOf(`rule {
  v = 0
}
dynamic "rule" {
  for_each = { a = [1, 2] }
  content {
    dynamic "to" {
      for_each = rule.value
      content {
        v = "\${rule.key}\${to.value}"
      }
    }
  }
}`),
    ).toEqual([{ v: 0 }, { to: [{ v: "a1" }, { v: "a2" }] }]);
  });

  it("refers in its one block to all that it may repeat for, when that is not known", () => {
    const told = tell(`resource "aws_lambda_function" "f" {
  function_name = "f"
}
resource "aws_sqs_queue" "q" {}
data "aws_x" "y" {}
resource "aws_s3_bucket" "b" {}
resource "aws_s3_bucket_notification" "n" {
  bucket = aws_s3_bucket.b.id
  dynamic "queue" {
    for_each = data.aws_x.y.on ? [aws_sqs_queue.q.arn] : []
    content {
      queue_arn = queue.value
      events    = ["s3:ObjectCreated:*"]
    }
  }
}
`);
    expect(told.relations).toEqual([
      expect.stringMatching(/^s3BucketB trigger sqsQueueQ \(event-source, /) as string,
    ]);
  });
});

describe("terraform_remote_state", () => {
  const STATE = (backend: string, config: string, name = "net") =>
    `data "terraform_remote_state" "${name}" {\n backend = "${backend}"\n config = ${config}\n}\n` +
    `output "seen" {\n value = data.terraform_remote_state.${name}.outputs.id\n}\n`;
  const root = (name: string, backend = ""): TestPlan => ({
    root: name,
    modules: {
      "": `${backend === "" ? "" : `terraform {\n backend ${backend}\n}\n`}output "id" {\n value = "${name}"\n}\n`,
    },
  });
  const s3 = (settings: string) => `"s3" {\n${settings}\n}`;
  const seen = (app: string, ...others: readonly TestPlan[]) =>
    outputOf("seen", { root: "app", modules: { "": app } }, ...others);
  const NET = root("one", s3('bucket = "b"\n key = "net"'));
  const DB = root("two", s3('bucket = "b"\n key = "db"'));

  it("is the root module whose backend has the same settings", () => {
    expect(seen(STATE("s3", '{ bucket = "b", key = "net" }'), DB, NET)).toBe("one");
    expect(seen(STATE("s3", '{ bucket = "b", key = "db", region = "x" }'), NET, DB)).toBe("two");
    // Settings of another type than the backend's text.
    const local = root("one", '"http" {\n retry_max = 3\n}');
    expect(seen(STATE("http", '{ retry_max = "3" }'), local)).toBe("one");
  });

  it("is none when no setting, one of several, or that of two modules is the same", () => {
    expect(seen(STATE("s3", '{ bucket = "b", key = "gone" }'), NET, DB)).toBeUndefined();
    expect(seen(STATE("s3", '{ bucket = "b" }'), NET, DB)).toBeUndefined();
    expect(seen(STATE("s3", '{ region = "x" }'), NET)).toBeUndefined();
    expect(seen(STATE("gcs", '{ bucket = "b", key = "net" }'), NET)).toBeUndefined();
    expect(seen(STATE("s3", "data.aws_x.y"), NET)).toBeUndefined();
  });

  it("compares no setting that the backend has from elsewhere", () => {
    const partial = root("one", s3('key = "net"\n bucket = var.b'));
    expect(seen(STATE("s3", '{ bucket = "b", key = "net" }'), partial)).toBe("one");
  });

  it("is the module of its name when that one has no backend, not when it has another", () => {
    expect(seen(STATE("local", '{ path = "x" }'), root("net"), NET)).toBe("net");
    expect(
      seen(STATE("s3", '{ key = "x" }'), root("net", s3('key = "y"')), root("two")),
    ).toBeUndefined();
  });
});

describe("the type of a variable", () => {
  it("is that of its module, and holds for what a call passes", () => {
    const modules = {
      "": 'module "m" {\n source = "./m"\n ports = ["b", "a", "b"]\n on = "true"\n}\noutput "all" {\n value = module.m.all\n}\n',
      m:
        'variable "ports" {\n type = set(string)\n}\nvariable "on" {\n type = bool\n}\n' +
        'variable "old" {\n type = "string"\n default = 1\n}\nvariable "free" {\n default = 1\n}\n' +
        'output "all" {\n value = jsonencode([[for k, v in var.ports : k], var.on, var.old, var.free])\n}\n',
    };
    expect(outputOf("all", { modules })).toBe('[["a","b"],true,"1",1]');
  });
});
