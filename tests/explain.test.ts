import { describe, expect, it } from "vite-plus/test";
import { explainPlans, InputError, parseConfig } from "../src/core/index.js";
import type { UserConfig } from "../src/core/config.js";
import { nearest } from "../src/core/nearest.js";
import { planOf } from "./plans.js";
import type { TestPlan } from "./plans.js";

const MAIN = `
provider "aws" {
  region = "ap-northeast-1"
}
resource "aws_sqs_queue" "jobs" {}
resource "aws_iam_role" "worker" {}
resource "aws_lambda_function" "worker" {
  role = aws_iam_role.worker.arn
}
resource "aws_iam_role_policy" "worker" {
  role   = aws_iam_role.worker.id
  policy = jsonencode({
    Statement = [{ Effect = "Allow", Action = "sqs:SendMessage", Resource = aws_sqs_queue.jobs.arn }]
  })
}
resource "aws_s3_bucket" "logs" {}
resource "aws_s3_bucket_versioning" "logs" {
  bucket = aws_s3_bucket.logs.id
}
resource "aws_s3_bucket_versioning" "other" {
  bucket = "not-here"
}
resource "aws_security_group" "worker" {
  vpc_id = aws_vpc.main.id
}
resource "aws_vpc" "main" {}
resource "aws_db_parameter_group" "off" {
  count = 0
}
resource "random_id" "x" {}
resource "aws_dynamodb_table" "each" {
  for_each = { a = 1, b = 2 }
}
`;
const plan = (more: Partial<TestPlan> = {}) =>
  planOf({ modules: { "": MAIN }, keys: { "aws_db_parameter_group.off": [] }, ...more });
const explain = (args: readonly string[], config: UserConfig = {}) =>
  explainPlans([plan()], args, parseConfig(config, "c.ts"));
const failure = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof InputError) return error.message;
    throw error;
  }
  throw new Error("did not fail");
};

describe("explain", () => {
  it("shows a root module, with its title and description", () => {
    expect(
      explain(["terraform"], { title: { terraform: "App" }, describe: { terraform: "All" } }),
    ).toEqual([
      "module terraform",
      "  tfRoot: terraform",
      "  title: App",
      "  description: All",
      "  elements (6):",
      "    terraform.dynamodbTableEach",
      "    terraform.lambdaFunctionWorker",
      "    terraform.s3BucketLogs",
      "    terraform.securityGroupWorker",
      "    terraform.sqsQueueJobs",
      "    terraform.vpcMain",
    ]);
  });
  it("shows an element by its id, with or without the module, and its relations both ways", () => {
    const lines = [
      "element terraform.sqsQueueJobs",
      "  tfAddress: aws_sqs_queue.jobs",
      "  title: jobs",
      "  description: Work",
      "  kind: queue, from aws_sqs_queue",
      "  icon: aws:simple-queue-service",
      "  resources (1):",
      "    aws_sqs_queue.jobs",
      "  relations (1):",
      "    <-[write]- terraform.lambdaFunctionWorker (iam, high)",
    ];
    const config = { describe: { "terraform.sqsQueueJobs": "Work" } };
    expect(explain(["sqsQueueJobs"], config)).toEqual(lines);
    expect(explain(["terraform.sqsQueueJobs"], config)).toEqual(lines);
  });
  it.each([
    ["aws_sqs_queue.jobs", "drawn as: terraform.sqsQueueJobs"],
    ["aws_s3_bucket_versioning.logs", "drawn in: terraform.s3BucketLogs, which it is a setting of"],
    ["aws_s3_bucket_versioning.other", "not drawn: what it belongs to is in no plan"],
    ["aws_iam_role.worker", "not drawn: aws_iam_role is no box; IAM becomes relations"],
    ["random_id.x", "not drawn: only resources of the aws provider are"],
    ['aws_dynamodb_table.each["a"]', "drawn as: terraform.dynamodbTableEach"],
    ["terraform/aws_sqs_queue.jobs", "drawn as: terraform.sqsQueueJobs"],
  ])("says where the block %s went: %s", (address, fate) => {
    const lines = explain([address]);
    expect(lines[0]).toBe(`resource ${address.replace(/^terraform\/|\[.*/g, "")}`);
    expect(lines.slice(2)).toEqual(["  root: terraform", "  environments: default", `  ${fate}`]);
  });
  it("says both the box of a part and the ones of what it belongs to", () => {
    const planned = (environment: string, id: string) =>
      planOf({
        environment,
        modules: {
          "": `variable "fs" {\n}\nresource "aws_fsx_ontap_file_system" "fs" {}
resource "aws_fsx_ontap_storage_virtual_machine" "svm" {
  file_system_id = ${id}
}
`,
        },
      });
    const address = "aws_fsx_ontap_storage_virtual_machine.svm";
    const own = planned("dev", '"fs-0123456789abcdef0"');
    const inFs = planned("prod", "aws_fsx_ontap_file_system.fs.id");
    const fateIn = (...inputs: Parameters<typeof explainPlans>[0]) =>
      explainPlans(inputs, [address]).at(-1);
    expect(fateIn(own)).toBe("  drawn as: terraform.fsxOntapStorageVirtualMachineSvm");
    expect(fateIn(inFs)).toBe(
      "  drawn in: terraform.fsxOntapFileSystemFs, which it is a setting of",
    );
    expect(fateIn(own, inFs)).toBe(
      "  drawn as: terraform.fsxOntapStorageVirtualMachineSvm, and in: terraform.fsxOntapFileSystemFs, which it is a setting of",
    );
  });
  it("says that no plan has an instance of a block", () => {
    expect(explain(["aws_db_parameter_group.off"])).toEqual([
      "resource aws_db_parameter_group.off",
      "  type: aws_db_parameter_group",
      "  root: terraform",
      "  not drawn: no plan has an instance of it (count or for_each)",
    ]);
  });
  it("shows a relation by ids, addresses, or an arrow, and one that is not drawn", () => {
    const lines = [
      "relation terraform.lambdaFunctionWorker -[write]-> terraform.sqsQueueJobs",
      "  via: iam",
      "  confidence: high",
      "  evidence:",
      "    - aws_iam_role_policy.worker: sqs:SendMessage",
    ];
    expect(explain(["lambdaFunctionWorker", "sqsQueueJobs"])).toEqual(lines);
    expect(explain(["aws_lambda_function.worker", "aws_sqs_queue.jobs"])).toEqual(lines);
    expect(explain(["lambdaFunctionWorker -> sqsQueueJobs"])).toEqual(lines);
    expect(explain(["lambdaFunctionWorker -[write]-> sqsQueueJobs"])).toEqual(lines);
  });
  it("names what is near when there is no relation, and what is wrong with an end", () => {
    expect(failure(() => explain(["sqsQueueJobs", "lambdaFunctionWorker"]))).toMatch(
      /^No relation from terraform\.sqsQueueJobs to terraform\.lambdaFunctionWorker in model\.c4\. Did you mean: terraform\.lambdaFunctionWorker terraform\.sqsQueueJobs\?\n/,
    );
    expect(failure(() => explain(["vpcMain", "sqsQueueJobs"]))).toMatch(
      /^No relation from terraform\.vpcMain to terraform\.sqsQueueJobs in model\.c4\.\nFix: Pass an id /,
    );
    expect(failure(() => explain(["sqsQueueJobs", "aws_iam_role.worker"]))).toMatch(
      /^aws_iam_role\.worker is in 0 boxes: not drawn: aws_iam_role is no box/,
    );
    expect(failure(() => explain(["sqsQueueJobs", "zzz"]))).toMatch(
      /^Nothing in the diagram or the plans matches "zzz"\.\nFix: /,
    );
  });
  it("names at most five that are near, of the first end before the way back", () => {
    const queues = Array.from({ length: 7 }, (_, index) => `q${index}`);
    const rules = (from: string, to: string) =>
      `resource "aws_lambda_event_source_mapping" "${from}${to}" {
  event_source_arn = aws_sqs_queue.${from}.arn
  function_name    = aws_lambda_function.${to}.arn
}
`;
    const input = plan({
      modules: {
        "": `${queues.map((name) => `resource "aws_sqs_queue" "${name}" {}\n`).join("")}
resource "aws_lambda_function" "f" {}
resource "aws_lambda_function" "g" {}
resource "aws_sqs_queue" "alone" {}
${rules("q1", "f")}${rules("q2", "f")}${rules("q1", "g")}`,
      },
    });
    const near = (from: string, to: string) =>
      /Did you mean: (.*)\?/.exec(failure(() => explainPlans([input], [from, to])))?.[1];
    // What the first end leads to, and no relation of the second end with another.
    expect(near("sqsQueueQ1", "sqsQueueQ2")).toBe(
      "terraform.sqsQueueQ1 terraform.lambdaFunctionF, terraform.sqsQueueQ1 terraform.lambdaFunctionG",
    );
    expect(near("lambdaFunctionF", "sqsQueueQ1")).toBe(
      "terraform.sqsQueueQ1 terraform.lambdaFunctionF",
    );
    expect(near("sqsQueueAlone", "lambdaFunctionF")).toBeUndefined();
    const all = plan({
      modules: {
        "": `${queues.map((name) => `resource "aws_lambda_function" "${name}" {}\n`).join("")}
resource "aws_sqs_queue" "q" {}
resource "aws_sqs_queue" "alone" {}
${queues.map((name) => rules("q", name)).join("")}`,
      },
    });
    expect(
      failure(() => explainPlans([all], ["sqsQueueQ", "sqsQueueAlone"])).match(
        / terraform\.lambda/g,
      ),
    ).toHaveLength(5);
  });
  it("says why a relation is not drawn, and what an element without a type of its own has not", () => {
    const low = parseConfig({ relations: { minConfidence: "high" } }, "c.ts");
    const input = plan({
      modules: {
        "": `resource "aws_sqs_queue" "q" {}
resource "aws_lambda_function" "f" {
  environment {
    variables = { Q = aws_sqs_queue.q.arn }
  }
}
`,
      },
    });
    const lines = explainPlans([input], ["lambdaFunctionF", "sqsQueueQ"], low);
    expect(lines).toContain("  confidence: medium");
    expect(lines.at(-1)).toBe(
      "  not drawn: confidence medium is below relations.minConfidence high",
    );
    expect(explain(["terraform"])).toEqual(
      explain(["terraform"], { title: { terraform: "x" } }).filter((line) => line !== "  title: x"),
    );
  });
  it("finds an instance by any key", () => {
    for (const key of ['["a\\"]b"]', "[12]", '["abc"]'])
      expect(explain([`aws_dynamodb_table.each${key}`]).at(-1)).toBe(
        "  drawn as: terraform.dynamodbTableEach",
      );
  });
  it("lists what an id or address of several modules names", () => {
    const inputs = ["a", "b"].map((root) => plan({ root }));
    const run = (query: string) => failure(() => explainPlans(inputs, [query]));
    expect(run("sqsQueueJobs")).toBe(
      '"sqsQueueJobs" names 2 things: a.sqsQueueJobs, b.sqsQueueJobs.\nFix: Pass one of those.',
    );
    expect(run("aws_sqs_queue.jobs")).toBe(
      '"aws_sqs_queue.jobs" names 2 things: a/aws_sqs_queue.jobs, b/aws_sqs_queue.jobs.\nFix: Pass one of those.',
    );
    expect(explainPlans(inputs, ["b/aws_sqs_queue.jobs"]).at(-1)).toBe(
      "  drawn as: b.sqsQueueJobs",
    );
  });
  it("lists the environments that have a block", () => {
    const inputs = ["prod", "dev"].map((environment) => plan({ environment }));
    expect(explainPlans(inputs, ["aws_sqs_queue.jobs"])).toContain("  environments: dev, prod");
  });
  it("finds an address with an account id as it is shown, and shows no account id", () => {
    const input = plan({
      modules: {
        "": 'resource "aws_sqs_queue" "q111122223333" {}\nresource "aws_sqs_queue" "q" {}\n',
      },
    });
    const config = parseConfig({ rename: { "aws_sqs_queue.q111122223333": "mine" } }, "c.ts");
    for (const query of ["aws_sqs_queue.q111122223333", "aws_sqs_queue.q************"])
      expect(explainPlans([input], [query], config).slice(0, 1)).toEqual([
        "resource aws_sqs_queue.q************",
      ]);
  });
  it("follows an id that only rename gives when the ids without it collide", () => {
    const input = plan({
      modules: { "": 'resource "aws_sqs_queue" "a_b" {}\nresource "aws_sqs_queue" "a-b" {}\n' },
    });
    const config = parseConfig({ rename: { "aws_sqs_queue.a-b": "dash" } }, "c.ts");
    expect(explainPlans([input], ["dash"], config)[1]).toBe("  tfAddress: aws_sqs_queue.a-b");
    expect(failure(() => explainPlans([input], ["dish"], config))).toContain("terraform.dash");
  });
  it("points an id without rename to the renamed one, of a module or of an element", () => {
    const config = { rename: { terraform: "app", "aws_sqs_queue.jobs": "work" } };
    for (const [query, now] of [
      ["terraform", "app"],
      ["sqsQueueJobs", "app.work"],
      ["terraform.sqsQueueJobs", "app.work"],
    ] as const)
      expect(failure(() => explain([query], config))).toContain(`the config renames it to ${now}.`);
  });
});

describe("nearest", () => {
  it("gives names that hold the query first, then those a few letters away, at most five", () => {
    expect(nearest("queue", ["app.queues", "app.quue", "app.table", "queue"])).toEqual([
      "app.queues",
      "queue",
      "app.quue",
    ]);
    expect(nearest("QUEUE", ["queue"])).toEqual(["queue"]);
    expect(nearest("ab", ["ab1", "ab2", "ab3", "ab4", "ab5", "ab6"])).toHaveLength(5);
  });
  it("counts letters added, dropped and changed, up to a third of the last part", () => {
    for (const near of ["kitten", "sittin", "kitting", "ittn"])
      expect(nearest("a.b.kittin", [near])).toEqual([near]);
    expect(nearest("sitting", ["kitten"])).toEqual([]);
    expect(nearest("abcdefghi", ["abcdef"])).toEqual(["abcdef"]);
    expect(nearest("abcdefghi", ["abcde"])).toEqual([]);
    expect(nearest("x/abc", ["y/abd"])).toEqual(["y/abd"]);
  });
});
