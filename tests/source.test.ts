import { describe, expect, it } from "vite-plus/test";
import { generate } from "../src/core/index.js";
import type { SourceFile } from "../src/core/index.js";
import { moduleCalls } from "../src/core/source.js";
import { elementsOf, planOf, relationsOf } from "./plans.js";
import type { TestPlan } from "./plans.js";
import { tell } from "./relate.js";

const QUEUES = `
resource "aws_sns_topic" "t" {}
resource "aws_sqs_queue" "a" {}
resource "aws_sqs_queue" "b" {}
`;
const SUBSCRIPTION = `${QUEUES}
locals {
  queue = aws_sqs_queue.a
}
resource "aws_sns_topic_subscription" "s" {
  topic_arn = aws_sns_topic.t.arn
  endpoint  = local.queue.arn
}
`;
const RELATION = "snsTopicT trigger sqsQueueA (event-source, high)";

/** The plan of one text with the files of another. */
function told(plan: string, files: Readonly<Record<string, string>>) {
  const source: SourceFile[] = Object.entries(files).map(([name, text]) => ({ name, text }));
  const { model, warnings } = generate([
    { ...planOf({ modules: { "": plan } }), sources: new Map([["", source]]) },
  ]);
  return { relations: relationsOf(model).map(({ from, to }) => `${from} ${to}`), warnings };
}

const stale = (what: string) =>
  `${what}: the .tf files do not match the plan, and what the plan has is read instead. ` +
  "Run `terraform plan` and `terraform show -json` again.";
const localWarning = (where: string) =>
  `${where} refers to local.queue, which the plan does not describe; relations through it are ` +
  "missing. Pass the directory of the .tf files with --source.";

describe("the .tf files", () => {
  it("tell what a local is, which the plan alone does not", () => {
    expect(tell(SUBSCRIPTION).relations).toEqual([RELATION]);
    const { relations, warnings } = tell({ modules: { "": SUBSCRIPTION }, planOnly: true });
    expect(relations).toEqual([]);
    expect(warnings).toEqual([localWarning("aws_sns_topic_subscription.s: endpoint")]);
  });

  it("can be several, of which each has some of the blocks", () => {
    const [queues = "", rest = ""] = SUBSCRIPTION.split("locals");
    expect(told(SUBSCRIPTION, { "a.tf": queues, "b.tf": `locals${rest}` })).toEqual({
      relations: ["snsTopicT sqsQueueA"],
      warnings: [],
    });
  });

  it.each([
    ["other.tf", "resource {", "other.tf:1: expected a name; reading"],
    ["x.tf.json", "{}", "x.tf.json: JSON and override files are not supported; reading"],
    ["override.tf", "", "override.tf: JSON and override files are not supported; reading"],
    ["x_override.tf", "", "x_override.tf: JSON and override files are not supported; reading"],
  ])("are not read with %s", (name, text, warning) => {
    const { relations, warnings } = told(SUBSCRIPTION, { "main.tf": SUBSCRIPTION, [name]: text });
    expect(relations).toEqual([]);
    expect(warnings).toEqual(
      [
        localWarning("aws_sns_topic_subscription.s: endpoint"),
        `${warning} what the plan has of the module instead.`,
      ].sort(),
    );
  });

  it("are read when the plan has the value of what refers to something, and not with other references", () => {
    const bucket = (value: string) => `variable "on" {}
variable "off" {}
resource "aws_s3_bucket" "b" {
  force_destroy = ${value}
}
`;
    const written = bucket("var.on || true");
    expect(told(written, { "main.tf": written }).warnings).toEqual([]);
    for (const other of ["true", "var.off || true", "null"])
      expect(told(written, { "main.tf": bucket(other) }).warnings).toEqual([
        stale("aws_s3_bucket.b"),
      ]);
  });

  it("are not read when they have other blocks than the plan", () => {
    const more = `${SUBSCRIPTION}resource "aws_sqs_queue" "c" {}\n`;
    const [local] = [localWarning("aws_sns_topic_subscription.s: endpoint")];
    expect(told(SUBSCRIPTION, { "main.tf": more }).warnings).toEqual(
      [stale("aws_sqs_queue.c"), local].sort(),
    );
    expect(told(more, { "main.tf": SUBSCRIPTION }).warnings).toEqual(
      [stale("aws_sqs_queue.c"), local].sort(),
    );
  });

  it.each([
    ["another reference", "endpoint  = local.queue.arn", "endpoint = aws_sqs_queue.b.arn"],
    ["a constant", "topic_arn = aws_sns_topic.t.arn", 'topic_arn = "x"'],
    ["another argument", "topic_arn = aws_sns_topic.t.arn", "topic = aws_sns_topic.t.arn"],
    ["for_each", "topic_arn", "for_each = aws_sqs_queue.a.tags\n topic_arn"],
    ["a block", "topic_arn", "nested {\n a = aws_sqs_queue.b.arn\n }\n topic_arn"],
  ])("are not read for a block with %s", (_, from, to) => {
    const { warnings } = told(SUBSCRIPTION, { "main.tf": SUBSCRIPTION.replace(from, to) });
    expect(warnings).toContain(stale("aws_sns_topic_subscription.s"));
  });

  it.each([
    ["a constant of a function", 'raw = "x"', 'raw = lower("X")'],
    ["null", "raw = null", ""],
    ["null that the plan leaves out", "", "raw = null"],
    ["nothing where the plan has what refers to nothing", "raw = timestamp()", ""],
    [
      "the same names in another expression",
      "raw = local.queue.url",
      'raw = "${local.queue.url}/"',
    ],
    ["a dynamic block", 'raw = "x"', 'raw = "x"\n dynamic "d" {\n for_each = []\n content {}\n }'],
    [
      "a lifecycle",
      'raw = "x"',
      'raw = "x"\n lifecycle {\n prevent_destroy = true\n }\n depends_on = [aws_sqs_queue.b]',
    ],
    ["an index by an expression", "raw = module.m[var.k].arn", "raw = module.m[var.k].arn"],
  ])("are read with %s", (_, planned, source) => {
    const text = (raw: string) =>
      `${SUBSCRIPTION.replace("topic_arn", `${raw}\n topic_arn`)}
variable "k" {}
module "m" {
  source   = "./m"
  for_each = { x = 1 }
}
`;
    const { relations, warnings } = told(text(planned), { "main.tf": text(source) });
    expect(warnings).toEqual([]);
    expect(relations).toEqual(["snsTopicT sqsQueueA"]);
  });

  it("are read when only a block in an argument that takes a list tells more than the plan", () => {
    const text = (group: string, status: string, more = "") => `${QUEUES}
resource "aws_guardduty_malware_protection_plan" "p" {
  actions {
    group = ${group}
    tagging {
      status = ${status}
    }
    ${more}
  }
}
`;
    const plan = text("aws_sqs_queue.a.arn", "aws_sqs_queue.b.arn");
    const warned = (source: string) =>
      told(plan, { "main.tf": source }).warnings.filter((each) => each.includes("do not match"));
    const isStale = [stale("aws_guardduty_malware_protection_plan.p")];
    expect(warned(plan)).toEqual([]);
    const other = "  actions {\n    group = aws_sns_topic.t.arn\n  }\n}\n";
    expect(warned(plan.replace(/\}\n$/, other))).toEqual(isStale);
    // The plan does not tell what is in `tagging`, and so not that it was another.
    expect(warned(text("aws_sqs_queue.a.arn", '"ENABLED"'))).toEqual([]);
    expect(warned(text("aws_sqs_queue.b.arn", "aws_sqs_queue.b.arn"))).toEqual(isStale);
    expect(warned(text('"x"', "aws_sqs_queue.a.arn"))).toEqual([]);
    expect(warned(text('"x"', "aws_sqs_queue.b.arn"))).toEqual(isStale);
    expect(warned(text("aws_sqs_queue.a.arn", '"x"', "url = aws_sns_topic.t.arn"))).toEqual(
      isStale,
    );
  });

  it("are not read for a block with an argument that the plan does not have, or the other way round", () => {
    for (const [plan, source] of [
      ["", 'raw = "x"'],
      ['raw = "x"', ""],
      ["raw = aws_sqs_queue.b.arn", ""],
      ["", "raw = aws_sqs_queue.b.arn"],
    ] as const) {
      const text = (raw: string) => SUBSCRIPTION.replace("topic_arn", `${raw}\n topic_arn`);
      expect(told(text(plan), { "main.tf": text(source) }).warnings).toContain(
        stale("aws_sns_topic_subscription.s"),
      );
    }
  });

  it("are compared for the arguments of a module and for outputs too", () => {
    const text = (queue: string, output: string) => `${QUEUES}
module "m" {
  source = "./m"
  queue  = ${queue}
}
output "o" {
  value = ${output}
}
`;
    const plan = text("aws_sqs_queue.a.arn", "aws_sqs_queue.a.arn");
    expect(told(plan, { "main.tf": plan }).warnings).toEqual([]);
    expect(
      told(plan, { "main.tf": text("aws_sqs_queue.b.arn", "aws_sqs_queue.b.arn") }).warnings,
    ).toEqual([stale("module.m"), stale("output.o")]);
  });
});

describe("ephemeral blocks", () => {
  const SECRET = `
resource "aws_secretsmanager_secret" "db" {
  name = "zQ7/db"
}
`;
  const read = (secretId: string, name = "db") =>
    `ephemeral "aws_secretsmanager_secret_version" "${name}" {\n  secret_id = ${secretId}\n}\n`;
  const cluster = (password: string) =>
    `resource "aws_rds_cluster" "c" {\n  master_password_wo = ${password}\n}\n`;
  const ID = "aws_secretsmanager_secret.db.id";
  const VALUE = "ephemeral.aws_secretsmanager_secret_version.db.secret_string";
  const missing = (refers: string) =>
    `aws_rds_cluster.c: master_password_wo refers to ${refers}, which the plan does not describe; ` +
    "relations through it are missing. Pass the directory of the .tf files with --source.";
  const EPHEMERAL = "ephemeral.aws_secretsmanager_secret_version.db";

  it.each<[string, TestPlan["modules"], string]>([
    ["a reference", { "": SECRET + read(ID) + cluster(VALUE) }, "high"],
    [
      "a part of the JSON",
      { "": SECRET + read(ID) + cluster(`jsondecode(${VALUE})["password"]`) },
      "high",
    ],
    [
      "a local",
      { "": `${SECRET + read(ID) + cluster("local.p")}locals {\n  p = ${VALUE}\n}\n` },
      "high",
    ],
    ["the name of the secret", { "": SECRET + read('"zQ7/db"') + cluster(VALUE) }, "medium"],
    [
      "for_each",
      {
        "":
          SECRET +
          read(`each.value\n  for_each = { a = ${ID} }`) +
          cluster(VALUE.replace(".db.", '.db["a"].')),
      },
      "high",
    ],
    [
      "a module",
      {
        "": `${SECRET + cluster("module.m.password")}module "m" {\n  source = "./m"\n  id = ${ID}\n}\n`,
        m: `variable "id" {}\n${read("var.id")}output "password" {\n  value = ${VALUE}\n}\n`,
      },
      "high",
    ],
  ])("lead to what they read by %s, and are no boxes", (_, modules, confidence) => {
    const { relations, warnings, unlisted, model } = tell({ modules });
    expect(relations).toEqual([`rdsClusterC uses secretsmanagerSecretDb (ref, ${confidence})`]);
    expect([warnings, unlisted]).toEqual([[], []]);
    expect(elementsOf(model).map(({ id }) => id)).toEqual([
      "rdsClusterC",
      "secretsmanagerSecretDb",
    ]);
  });

  it("are missing from the plan alone, which says so", () => {
    const text = SECRET + read(ID) + cluster(VALUE);
    const { relations, warnings, model } = tell({ modules: { "": text }, planOnly: true });
    expect([relations, warnings]).toEqual([[], [missing(EPHEMERAL)]]);
    expect(model).not.toContain("zQ7");
    const inModule = tell({
      modules: {
        "": `${SECRET}module "m" {\n  source = "./m"\n}\n${cluster("module.m.password")}`,
        m: `${read('"zQ7/db"')}output "password" {\n  value = ${VALUE}\n}\n`,
      },
      planOnly: true,
    });
    expect(inModule.warnings).toEqual([missing(`module.m.${EPHEMERAL}`)]);
  });

  it("of other providers name nothing that a plan has", () => {
    const text =
      'ephemeral "random_password" "p" {\n  length = 16\n}\n' +
      cluster("ephemeral.random_password.p.result");
    for (const planOnly of [false, true])
      expect(tell({ modules: { "": text }, planOnly })).toMatchObject({
        relations: [],
        warnings: [],
      });
  });

  it("are told apart by their names when the .tf files are of another version", () => {
    const text = (name: string) =>
      SECRET + read(ID) + read(ID, "other") + cluster(VALUE.replace(".db.", `.${name}.`));
    expect(told(text("db"), { "main.tf": text("other") }).warnings).toEqual([
      stale("aws_rds_cluster.c"),
    ]);
  });

  it("are missing when the .tf files are not those of the plan", () => {
    const text = SECRET + read(ID) + cluster(VALUE);
    expect(told(text, { "main.tf": `${text}resource "aws_sqs_queue" "q" {}\n` })).toEqual({
      relations: [],
      warnings: [missing(EPHEMERAL), stale("aws_sqs_queue.q")].sort(),
    });
  });
});

describe("moduleCalls", () => {
  it("lists every call with its source, a call before those in its module", () => {
    const calls = {
      b: { source: "./b", module: { module_calls: { c: { source: "x/y/z" }, d: 1 } } },
      a: { source: "../a" },
    };
    expect(moduleCalls({ configuration: { root_module: { module_calls: calls } } })).toEqual([
      { path: ["b"], source: "./b" },
      { path: ["b", "c"], source: "x/y/z" },
      { path: ["a"], source: "../a" },
    ]);
    expect(moduleCalls({ configuration: { root_module: {} } })).toEqual([]);
    expect(moduleCalls([])).toEqual([]);
  });
});
