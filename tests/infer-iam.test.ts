import { describe, expect, it } from "vite-plus/test";
import { resources, tell } from "./relate.js";

const BASE = resources({
  "lambda_function.api": "role = aws_iam_role.api.arn",
  "iam_role.api": "",
  "dynamodb_table.orders": 'name = "orders"',
  "s3_bucket.files": 'bucket = "files"',
  "sqs_queue.jobs": 'name = "jobs"',
});

const policy = (statement: string) => `
resource "aws_iam_role_policy" "api" {
  role   = aws_iam_role.api.id
  policy = jsonencode({ Statement = [{ ${statement} }] })
}
`;

const TABLE = "lambdaFunctionApi KIND dynamodbTableOrders (iam, high)";
const drawn = (kind: string) => [TABLE.replace("KIND", kind)];

describe("what a policy allows is a relation", () => {
  it.each([
    ['Action = "dynamodb:GetItem"', "read"],
    ['Action = ["dynamodb:Query", "dynamodb:PutItem"]', "readwrite"],
    ['Action = "dynamodb:UpdateItem"', "write"],
    ['Action = "dynamodb:*"', "readwrite"],
    ['Action = "*"', "readwrite"],
    ['Action = "lambda:InvokeFunction"', "invoke"],
    ['Action = ["sns:Publish"]', "publish"],
    ['Action = "events:PutEvents"', "publish"],
    ['Action = "dynamodb:DescribeTable"', "uses"],
  ])("%s: %s", (action, kind) => {
    const { relations, evidence } = tell(
      BASE + policy(`Effect = "Allow", ${action}, Resource = aws_dynamodb_table.orders.arn`),
    );
    expect(relations).toEqual(drawn(kind));
    expect(evidence[0]?.[0]).toMatch(/^aws_iam_role_policy\.api: /);
  });

  it.each([
    ["a list", 'Resource = [aws_dynamodb_table.orders.arn, "${aws_dynamodb_table.orders.arn}/*"]'],
    ["a literal ARN", 'Resource = "arn:aws:dynamodb:*:*:table/orders/index/*"'],
    [
      "an ARN of parts that only AWS knows",
      'Resource = "arn:aws:dynamodb:${data.aws_region.now.region}:${data.aws_caller_identity.me.account_id}:table/orders"',
    ],
  ])("the resource can be %s", (_, resource) => {
    const { relations } = tell(
      `${BASE}${policy(`Effect = "Allow", Action = "dynamodb:GetItem", ${resource}`)}
data "aws_region" "now" {}
data "aws_caller_identity" "me" {}
`,
    );
    expect(relations.map((each) => each.replace(/high|medium/, "?"))).toEqual([
      "lambdaFunctionApi read dynamodbTableOrders (iam, ?)",
    ]);
  });

  it("draws nothing for Deny, and counts statements that name no resource", () => {
    const { relations, warnings, unlisted } = tell(
      BASE +
        `resource "aws_iam_role_policy" "api" {
  role = aws_iam_role.api.id
  policy = jsonencode({ Statement = [
    { Effect = "Deny", Action = "s3:*", Resource = aws_s3_bucket.files.arn },
    { Effect = "Allow", Action = "s3:List*", Resource = "*" },
    { Effect = "Allow", NotAction = "iam:*", Resource = aws_s3_bucket.files.arn },
    { Effect = "Allow", Action = "s3:GetObject", NotResource = aws_s3_bucket.files.arn },
    { Effect = "Allow", Action = "s3:GetObject", Resource = "arn:aws:s3:::elsewhere/*" },
  ] })
}`,
    );
    expect(relations).toEqual([]);
    expect(warnings).toEqual([
      "IAM statements that name no specific resource are not listed (2). Run with --verbose to list them.",
      "Resources that a policy or a setting names and that no plan has are not listed (1). Run with --verbose to list them.",
    ]);
    expect(unlisted).toEqual([
      "aws_iam_role_policy.api: a statement allows all but what it names; no relation inferred.",
      "aws_iam_role_policy.api: arn:aws:s3:::elsewhere/* for s3:GetObject is in no plan.",
      'aws_iam_role_policy.api: resource "*" for s3:List*.',
    ]);
  });

  it("counts an ARN with a wildcard in the name as one that names no resource", () => {
    const { relations, warnings, unlisted } = tell(`${BASE}
variable "queues" { default = "arn:aws:sqs:*:*:*" }
${policy(
  'Action = "dynamodb:GetItem", Resource = ["arn:aws:dynamodb:*:*:table/*", "arn:aws:dynamodb:*:*:table/*/index/*", "arn:aws:dynamodb:*:*:*", "arn:aws:s3:::**", "arn:aws:s3:::other-*", "arn:aws:s3:::other/*", "arn:aws:secretsmanager:*:*:secret:other-*", "arn:aws:ec2:*:*:*", var.queues]',
)}`);
    expect(relations).toEqual([]);
    expect(warnings).toEqual([
      "IAM statements that name no specific resource are not listed (7). Run with --verbose to list them.",
      "Resources that a policy or a setting names and that no plan has are not listed (2). Run with --verbose to list them.",
    ]);
    expect(unlisted).toEqual([
      "aws_iam_role_policy.api: a resource for dynamodb:GetItem names no specific resource; its value is not shown.",
      "aws_iam_role_policy.api: arn:aws:dynamodb:*:*:* for dynamodb:GetItem names no specific resource.",
      "aws_iam_role_policy.api: arn:aws:dynamodb:*:*:table/* for dynamodb:GetItem names no specific resource.",
      "aws_iam_role_policy.api: arn:aws:dynamodb:*:*:table/*/index/* for dynamodb:GetItem names no specific resource.",
      "aws_iam_role_policy.api: arn:aws:ec2:*:*:* for dynamodb:GetItem names no specific resource.",
      "aws_iam_role_policy.api: arn:aws:s3:::** for dynamodb:GetItem names no specific resource.",
      "aws_iam_role_policy.api: arn:aws:s3:::other-* for dynamodb:GetItem names no specific resource.",
      "aws_iam_role_policy.api: arn:aws:s3:::other/* for dynamodb:GetItem is in no plan.",
      "aws_iam_role_policy.api: arn:aws:secretsmanager:*:*:secret:other-* for dynamodb:GetItem is in no plan.",
    ]);
  });

  it("tells an ARN that is in no plan only when the configuration has it written", () => {
    const { warnings, unlisted } = tell({
      modules: {
        "": `${BASE}
variable "name" { default = "arn:aws:s3:::of-default" }
locals { written = "arn:aws:s3:::of-local" }
module "m" {
  source = "./m"
  arn    = "arn:aws:s3:::of-call"
}
${policy(
  'Action = "s3:GetObject", Resource = [var.name, "${var.name}/*", "of-text", "${local.written}/x", local.written, module.m.arn, module.m.own]',
)}
resource "aws_iam_role_policy" "text" {
  role   = aws_iam_role.api.id
  policy = "{\\"Statement\\":{\\"Action\\":\\"s3:PutObject\\",\\"Resource\\":\\"arn:aws:s3:::of-json\\"}}"
}
resource "aws_iam_role_policy" "for" {
  role   = aws_iam_role.api.id
  policy = jsonencode({ Statement = [for each in ["arn:aws:s3:::of-for"] : { Action = "s3:PutObject", Resource = each }] })
}`,
        m: `variable "arn" {}
output "arn" { value = var.arn }
output "own" { value = "arn:aws:s3:::of-output" }`,
      },
    });
    expect(unlisted).toEqual([
      "aws_iam_role_policy.api: a resource for s3:GetObject is in no plan; its value is not shown.",
      "aws_iam_role_policy.api: arn:aws:s3:::of-call for s3:GetObject is in no plan.",
      "aws_iam_role_policy.api: arn:aws:s3:::of-local for s3:GetObject is in no plan.",
      "aws_iam_role_policy.api: arn:aws:s3:::of-output for s3:GetObject is in no plan.",
      "aws_iam_role_policy.for: arn:aws:s3:::of-for for s3:PutObject is in no plan.",
      "aws_iam_role_policy.text: arn:aws:s3:::of-json for s3:PutObject is in no plan.",
    ]);
    // Those that are not shown count one by one.
    expect(warnings).toEqual([
      "Resources that a policy or a setting names and that no plan has are not listed (9). Run with --verbose to list them.",
    ]);
  });

  it("names each action once, whatever its case, and each policy", () => {
    const { evidence } = tell(
      `${BASE}
resource "aws_iam_role_policy" "b" {
  role   = aws_iam_role.api.name
  policy = jsonencode({ Statement = { Effect = "Allow", Action = ["s3:getobject", "s3:GetObject"], Resource = aws_s3_bucket.files.arn } })
}
resource "aws_iam_role_policy" "a" {
  role   = aws_iam_role.api.name
  policy = jsonencode({ Statement = { Effect = "Allow", Action = "s3:PutObject", Resource = "\${aws_s3_bucket.files.arn}/*" } })
}`,
    );
    expect(evidence).toEqual([
      ["aws_iam_role_policy.a: s3:PutObject", "aws_iam_role_policy.b: s3:GetObject"],
    ]);
  });
});

const STATEMENT =
  '{ Effect = "Allow", Action = "s3:GetObject", Resource = aws_s3_bucket.files.arn }';
const READS = ["lambdaFunctionApi read s3BucketFiles (iam, high)"];
const MANAGED = `
resource "aws_iam_policy" "read" {
  policy = jsonencode({ Statement = [${STATEMENT}] })
}
`;

describe("a role gets its policies", () => {
  it.each([
    [
      "from an attachment",
      `${MANAGED}resource "aws_iam_role_policy_attachment" "a" {
  role       = aws_iam_role.api.name
  policy_arn = aws_iam_policy.read.arn
}`,
    ],
    [
      "from an attachment of several roles",
      `${MANAGED}resource "aws_iam_policy_attachment" "a" {
  name       = "a"
  roles      = [aws_iam_role.api.name]
  policy_arn = aws_iam_policy.read.arn
}`,
    ],
    [
      "in a document",
      `data "aws_iam_policy_document" "read" {
  source_policy_documents = [data.aws_iam_policy_document.base.json, data.aws_iam_policy_document.read.json]
}
data "aws_iam_policy_document" "base" {
  statement {
    actions   = ["s3:GetObject"]
    resources = [aws_s3_bucket.files.arn]
  }
  statement {
    effect    = "Deny"
    actions   = ["s3:PutObject"]
    resources = [aws_s3_bucket.files.arn]
  }
}
resource "aws_iam_role_policy" "a" {
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.read.json
}`,
    ],
    [
      "in a heredoc",
      `resource "aws_iam_role_policy" "a" {
  role   = aws_iam_role.api.id
  policy = <<JSON
{ "Statement": [{ "Effect": "Allow", "Action": ["s3:GetObject"], "Resource": "\${aws_s3_bucket.files.arn}/*" }] }
JSON
}`,
    ],
  ])("%s", (_, text) => {
    expect(tell(BASE + text).relations).toEqual(READS);
  });

  it("in the role itself", () => {
    const { relations } = tell(
      resources({
        "lambda_function.api": "role = aws_iam_role.api.arn",
        "s3_bucket.files": 'bucket = "files"',
        "sns_topic.done": 'name = "done"',
        "iam_role.api": `managed_policy_arns = [aws_iam_policy.read.arn]
  inline_policy {
    name   = "x"
    policy = jsonencode({ Statement = [{ Effect = "Allow", Action = "sns:Publish", Resource = aws_sns_topic.done.arn }] })
  }`,
      }) + MANAGED,
    );
    expect(relations).toEqual([
      "lambdaFunctionApi read s3BucketFiles (iam, high)",
      "lambdaFunctionApi publish snsTopicDone (iam, high)",
    ]);
  });

  it("and what the plan tells of a policy that cannot be read is drawn as used", () => {
    const { relations, evidence, warnings } = tell({
      modules: { "": BASE + policy(STATEMENT.slice(1, -1)) },
      planOnly: true,
    });
    expect(relations).toEqual(["lambdaFunctionApi uses s3BucketFiles (iam, medium)"]);
    expect(evidence).toEqual([["aws_iam_role_policy.api: actions not in the plan"]]);
    expect(warnings).toEqual([
      "aws_iam_role_policy.api: the plan does not tell what its policy allows; what it names is " +
        "drawn as used, with confidence medium. Pass the directory of the .tf files with --source.",
    ]);
  });

  it("counts the policies of a role that nothing acts with", () => {
    const { relations, warnings, unlisted } = tell(
      `${BASE}resource "aws_iam_role" "idle" {}
resource "aws_iam_role_policy" "idle" {
  role   = aws_iam_role.idle.id
  policy = jsonencode({ Statement = [${STATEMENT}] })
}`,
    );
    expect(relations).toEqual([]);
    expect(warnings).toEqual([
      "IAM policies whose roles no resource of the plans has are not listed (1). Run with --verbose to list them.",
    ]);
    expect(unlisted).toEqual([
      "aws_iam_role_policy.idle: no resource of the plans has aws_iam_role.idle.",
    ]);
  });
});

describe("what acts with a role", () => {
  const ROLE = `resource "aws_iam_role" "r" {}
resource "aws_iam_instance_profile" "p" {
  role = aws_iam_role.r.name
}
resource "aws_s3_bucket" "files" {}
resource "aws_iam_role_policy" "p" {
  role   = aws_iam_role.r.id
  policy = jsonencode({ Statement = [${STATEMENT}] })
}
`;
  it.each([
    ["lambda_function", "role = aws_iam_role.r.arn"],
    ["ecs_task_definition", "task_role_arn = aws_iam_role.r.arn"],
    ["ecs_task_definition", "execution_role_arn = aws_iam_role.r.arn"],
    ["instance", "iam_instance_profile = aws_iam_instance_profile.p.name"],
    ["glue_job", "role_arn = aws_iam_role.r.arn"],
    ["codebuild_project", "service_role = aws_iam_role.r.arn"],
    ["sfn_state_machine", "role_arn = aws_iam_role.r.arn"],
    ["scheduler_schedule", "target {\n role_arn = aws_iam_role.r.arn\n }"],
  ])("%s with %s", (type, body) => {
    const { relations } = tell(ROLE + resources({ [`${type}.a`]: body }));
    expect(relations).toHaveLength(1);
    expect(relations[0]).toMatch(/ read s3BucketFiles \(iam, high\)$/);
  });

  it("is no variable of its environment", () => {
    const body = "environment {\n variables = { role = aws_iam_role.r.arn }\n }";
    expect(tell(ROLE + resources({ "lambda_function.a": body })).relations).toEqual([]);
  });
});

describe("what triggers a function", () => {
  const MAPPING = `resource "aws_lambda_event_source_mapping" "jobs" {
  event_source_arn = aws_sqs_queue.jobs.arn
  function_name    = aws_lambda_function.api.arn
}
`;
  const trigger = "sqsQueueJobs trigger lambdaFunctionApi (event-source, high)";
  it.each([
    '"sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"',
    '"sqs:Receive*", "sqs:DeleteMessage*", "sqs:GetQueue*"',
  ])("is polled by the mapping, not by the function, with %s", (actions) => {
    const polls = policy(
      `Effect = "Allow", Action = [${actions}], Resource = aws_sqs_queue.jobs.arn`,
    );
    expect(tell(BASE + MAPPING + polls).relations).toEqual([trigger]);
  });

  it("is written to when the policy allows more", () => {
    const sends = policy(
      'Effect = "Allow", Action = ["sqs:ReceiveMessage", "sqs:SendMessage"], Resource = aws_sqs_queue.jobs.arn',
    );
    const { relations, evidence } = tell(BASE + MAPPING + sends);
    expect(relations).toEqual(["lambdaFunctionApi write sqsQueueJobs (iam, high)", trigger]);
    expect(evidence[0]).toEqual(["aws_iam_role_policy.api: sqs:SendMessage"]);
  });
});

describe("the pods of an EKS cluster act with the roles that trust its OIDC provider", () => {
  const CLUSTER = `
resource "aws_eks_cluster" "main" { name = "main" }
resource "aws_iam_openid_connect_provider" "eks" {
  url = aws_eks_cluster.main.identity[0].oidc[0].issuer
}
resource "aws_iam_openid_connect_provider" "github" {
  url  = "https://token.actions.githubusercontent.com"
  tags = { For = aws_eks_cluster.main.name }
}
resource "aws_sns_topic" "other" {}
resource "aws_sqs_queue" "jobs" {}
resource "aws_iam_role_policy" "pod" {
  role   = aws_iam_role.pod.id
  policy = jsonencode({ Statement = [{ Action = "sqs:SendMessage", Resource = aws_sqs_queue.jobs.arn }] })
}
`;
  const role = (policy: string) =>
    `resource "aws_iam_role" "pod" {\n  assume_role_policy = ${policy}\n}\n`;
  const trust = (provider: string) =>
    role(`jsonencode({ Statement = [{
    Effect = "Allow", Action = "sts:AssumeRoleWithWebIdentity", Principal = { Federated = ${provider} }
  }] })`);
  const document = (name: string, body: string) =>
    `data "aws_iam_policy_document" "${name}" {\n${body}\n}\n`;
  const principals = (provider: string) => `statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [${provider}]
    }
  }`;
  const EKS = "aws_iam_openid_connect_provider.eks.arn";
  const SENDS = ["eksClusterMain write sqsQueueJobs (iam, high)"];

  it.each([
    ["in JSON", trust(EKS)],
    ["in a document", document("d", principals(EKS)) + role("data.aws_iam_policy_document.d.json")],
    [
      "in the source of a document",
      document("s", principals(EKS)) +
        document("d", "source_policy_documents = [data.aws_iam_policy_document.s.json]") +
        role("data.aws_iam_policy_document.d.json"),
    ],
    [
      "as an ARN made of the issuer",
      trust(
        '"arn:aws:iam::123456789012:oidc-provider/${replace(aws_eks_cluster.main.identity[0].oidc[0].issuer, "https://", "")}"',
      ),
    ],
    [
      "that data sources read",
      `data "aws_eks_cluster" "d" { name = "main" }
data "aws_iam_openid_connect_provider" "d" {
  url = data.aws_eks_cluster.d.identity[0].oidc[0].issuer
}
${trust("data.aws_iam_openid_connect_provider.d.arn")}`,
    ],
  ])("%s", (_, text) => {
    const { relations, unlisted } = tell(CLUSTER + text);
    expect([relations, unlisted]).toEqual([SENDS, []]);
  });

  it("from the plan alone too", () => {
    const { relations } = tell({ modules: { "": CLUSTER + trust(EKS) }, planOnly: true });
    expect(relations).toEqual(["eksClusterMain uses sqsQueueJobs (iam, medium)"]);
  });

  it("but not with a role for another provider, a service, or nobody", () => {
    for (const text of [
      trust("aws_iam_openid_connect_provider.github.arn"),
      trust("aws_sns_topic.other.arn"),
      role('jsonencode({ Statement = [{ Principal = { Service = "eks.amazonaws.com" } }] })'),
      document("d", "source_policy_documents = [data.aws_iam_policy_document.d.json]") +
        role("data.aws_iam_policy_document.d.json"),
    ]) {
      const { relations, unlisted } = tell(CLUSTER + text);
      expect([relations, unlisted]).toEqual([
        [],
        ["aws_iam_role_policy.pod: no resource of the plans has aws_iam_role.pod."],
      ]);
    }
  });

  it("beside what has the role by an attribute", () => {
    const both = `${CLUSTER}${trust(EKS)}
resource "aws_lambda_function" "f" { role = aws_iam_role.pod.arn }`;
    expect(tell(both).relations).toEqual([
      ...SENDS,
      "lambdaFunctionF write sqsQueueJobs (iam, high)",
    ]);
  });
});
