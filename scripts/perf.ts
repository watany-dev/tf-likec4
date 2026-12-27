import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planJson } from "../tests/plans.js";

const RUNS = Number(process.argv[2] ?? 5);
if (!Number.isInteger(RUNS) || RUNS < 1)
  throw new Error("Usage: npm run perf [-- <runs, 1 or more, default 5>]");
const MIN_RESOURCES = 1_000;
const TARGET_MS = 5_000;
/** How many times larger in one dimension each scaled app is than its base. */
const SCALE = 3;
/**
 * Most that scaling one dimension by SCALE may multiply gen's time beyond the shared root only. Linear
 * work gives about 3 and quadratic work about 9, so this fails once the quadratic part is about a
 * quarter of the base's time beyond the shared root only.
 */
const MAX_GROWTH = 4;

interface Size {
  readonly name: string;
  /** Root modules beside the shared one, each of which reads its state. */
  readonly roots: number;
  readonly servicesPerRoot: number;
  /** Metrics that each service takes from its log group, each with an alarm on it. */
  readonly metricsPerService: number;
}
/** Only the shared root: gen's time that does not grow with the app, such as Node's start. */
const SHARED_ONLY: Size = {
  name: "shared root only",
  roots: 0,
  servicesPerRoot: 0,
  metricsPerService: 0,
};
const BASE: Size = { name: "base", roots: 8, servicesPerRoot: 14, metricsPerService: 1 };
/** Root modules with little in them, so work per pair of them is not lost in the rest. */
const SMALL_ROOTS: Size = {
  name: "small roots",
  roots: 40,
  servicesPerRoot: 1,
  metricsPerService: 1,
};
/** Services with little but metrics, so work per pair of alarm and filter is not lost in the rest. */
const MANY_METRICS: Size = {
  name: "many metrics",
  roots: 8,
  servicesPerRoot: 1,
  metricsPerService: 40,
};
/** Each scales one dimension of its base, so a quadratic regression in any shows. */
const SCALED: readonly { readonly base: Size; readonly scaled: Size }[] = [
  { base: BASE, scaled: { ...BASE, name: `${SCALE}x roots`, roots: BASE.roots * SCALE } },
  {
    base: BASE,
    scaled: {
      ...BASE,
      name: `${SCALE}x services per root`,
      servicesPerRoot: BASE.servicesPerRoot * SCALE,
    },
  },
  {
    base: SMALL_ROOTS,
    scaled: { ...SMALL_ROOTS, name: `${SCALE}x small roots`, roots: SMALL_ROOTS.roots * SCALE },
  },
  {
    base: MANY_METRICS,
    scaled: {
      ...MANY_METRICS,
      name: `${SCALE}x metrics per service`,
      metricsPerService: MANY_METRICS.metricsPerService * SCALE,
    },
  },
];

const SHARED = `
terraform {
  backend "s3" {
    bucket = "states"
    key    = "shared"
  }
}
provider "aws" {
  region = "ap-northeast-1"
}
resource "aws_vpc" "main" {}
resource "aws_subnet" "private" {
  vpc_id = aws_vpc.main.id
}
resource "aws_s3_bucket" "data" {
  bucket = "shared-data"
}
resource "aws_sns_topic" "events" {}
resource "aws_kinesis_firehose_delivery_stream" "logs" {}
output "vpc_id" {
  value = aws_vpc.main.id
}
output "subnet_ids" {
  value = [aws_subnet.private.id]
}
output "bucket_arn" {
  value = aws_s3_bucket.data.arn
}
output "topic_arn" {
  value = aws_sns_topic.events.arn
}
output "log_stream_arn" {
  value = aws_kinesis_firehose_delivery_stream.logs.arn
}
`;

/** One service: a function with what it reads and writes, how it is invoked, and its settings. */
const service = (
  name: string,
  previous: string | undefined,
  shared: (output: string) => string,
  metrics: readonly string[],
) => `
resource "aws_dynamodb_table" "${name}" {
  name = "table-\${local.stage}-${name}"
}
resource "aws_sqs_queue" "${name}" {}
resource "aws_sqs_queue_policy" "${name}" {
  queue_url = aws_sqs_queue.${name}.id
  policy    = "{}"
}
resource "aws_sns_topic_subscription" "${name}" {
  topic_arn = ${shared("topic_arn")}
  protocol  = "sqs"
  endpoint  = aws_sqs_queue.${name}.arn
}
resource "aws_security_group" "${name}" {
  vpc_id = ${shared("vpc_id")}
}
${
  previous === undefined
    ? ""
    : `resource "aws_vpc_security_group_ingress_rule" "${name}" {
  security_group_id            = aws_security_group.${name}.id
  referenced_security_group_id = aws_security_group.${previous}.id
  from_port                    = 443
}`
}
resource "aws_iam_role" "${name}" {
  assume_role_policy = "{}"
}
data "aws_iam_policy_document" "${name}" {
  statement {
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem"]
    resources = [aws_dynamodb_table.${name}.arn, "\${aws_dynamodb_table.${name}.arn}/index/*"]
  }
  statement {
    actions   = ["s3:GetObject"]
    resources = ["\${${shared("bucket_arn")}}/*"]
  }
}
resource "aws_iam_role_policy" "${name}" {
  role   = aws_iam_role.${name}.id
  policy = data.aws_iam_policy_document.${name}.json
}
resource "aws_cloudwatch_log_group" "${name}" {
  name = "/aws/lambda/\${aws_lambda_function.${name}.function_name}"
}
resource "aws_lambda_event_source_mapping" "${name}" {
  event_source_arn = aws_sqs_queue.${name}.arn
  function_name    = aws_lambda_function.${name}.arn
}
resource "aws_lambda_function" "${name}" {
  function_name = "\${local.stage}-${name}"
  role          = aws_iam_role.${name}.arn
  environment {
    variables = { TABLE = aws_dynamodb_table.${name}.name, QUEUE = aws_sqs_queue.${name}.url }
  }
  vpc_config {
    subnet_ids         = ${shared("subnet_ids")}
    security_group_ids = [aws_security_group.${name}.id]
  }
}
resource "aws_cloudwatch_log_subscription_filter" "${name}" {
  log_group_name  = aws_cloudwatch_log_group.${name}.name
  destination_arn = ${shared("log_stream_arn")}
}
${metrics
  .map(
    (metric, index) => `resource "aws_cloudwatch_log_metric_filter" "${name}_${index}" {
  log_group_name = aws_cloudwatch_log_group.${name}.name
  metric_transformation {
    namespace = "app"
    name      = "${metric}"
  }
}
resource "aws_cloudwatch_metric_alarm" "${name}_${index}" {
  namespace   = "app"
  metric_name = "${metric}"
}
`,
  )
  .join("")}`;

/** The modules of a root: every other service is in a module of its own. */
function modulesOf(
  root: number,
  { servicesPerRoot, metricsPerService }: Size,
): Record<string, string> {
  const state = (output: string) => `data.terraform_remote_state.shared.outputs.${output}`;
  const inputs = ["topic_arn", "vpc_id", "subnet_ids", "bucket_arn", "log_stream_arn"];
  const locals = 'locals {\n  stage = "prod"\n}\n';
  const modules: Record<string, string> = {};
  let main = `
terraform {
  backend "s3" {
    bucket = "states"
    key    = "service-${root}"
  }
}
provider "aws" {
  region = "ap-northeast-1"
}
data "terraform_remote_state" "shared" {
  backend = "s3"
  config  = { bucket = "states", key = "shared" }
}
${locals}`;
  let previous: string | undefined;
  for (let index = 0; index < servicesPerRoot; index++) {
    const name = `s${index}`;
    // Unique in the whole app: an alarm is on every filter that shares its metric's name.
    const metrics = Array.from(
      { length: metricsPerService },
      (_, metric) => `svc${root}-${name}-${metric}`,
    );
    if (index % 2 === 0) {
      main += service(name, previous, state, metrics);
      previous = name;
      continue;
    }
    main += `module "${name}" {\n  source = "./${name}"\n${inputs
      .map((input) => `  ${input} = ${state(input)}\n`)
      .join("")}}\n`;
    modules[name] =
      `${locals}${inputs.map((input) => `variable "${input}" {}\n`).join("")}` +
      service("this", undefined, (input) => `var.${input}`, metrics);
  }
  return { "": main, ...modules };
}

/** Writes the root module's plan and `.tf` files, and gives back how many resources it has. */
function writeRoot(dir: string, modules: Readonly<Record<string, string>>): number {
  for (const [path, text] of Object.entries(modules)) {
    mkdirSync(join(dir, path), { recursive: true });
    writeFileSync(join(dir, path, "main.tf"), text);
  }
  writeFileSync(join(dir, "plan.json"), JSON.stringify(planJson({ modules })));
  return Object.values(modules)
    .map((text) => text.match(/^resource /gm)?.length ?? 0)
    .reduce((sum, count) => sum + count, 0);
}

/** Writes the app at `size`, runs gen RUNS times on it, and returns the median wall time. */
function measure(size: Size): { median: number; resources: number } {
  const dir = mkdtempSync(join(tmpdir(), "tf-likec4-perf-"));
  try {
    const names = ["shared", ...Array.from({ length: size.roots }, (_, root) => `svc${root}`)];
    const resources = names
      .map((name, at) =>
        writeRoot(join(dir, name), at === 0 ? { "": SHARED } : modulesOf(at, size)),
      )
      .reduce((sum, count) => sum + count, 0);
    const args = names.flatMap((name) => ["--plan", `${name}=${name}/plan.json`]);
    const cli = join(process.cwd(), "lib/bin/tf-likec4.js");
    const times: number[] = [];
    for (let run = 0; run < RUNS; run++) {
      const start = performance.now();
      const result = spawnSync(process.execPath, [cli, "gen", ...args, "--out", "out"], {
        cwd: dir,
        encoding: "utf8",
      });
      times.push(performance.now() - start);
      if (result.status !== 0)
        throw new Error(`gen exited with ${result.status ?? result.signal}:\n${result.stderr}`);
      if (result.stderr !== "") throw new Error(`gen warned:\n${result.stderr}`);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)]!;
    console.log(
      `${size.name}: ${names.length} root modules, ${resources} resources, gen median ${median.toFixed(0)} ms (min ${times[0]!.toFixed(0)}, max ${times.at(-1)!.toFixed(0)}, ${RUNS} runs), model.c4 ${statSync(join(dir, "out", "model.c4")).size} bytes`,
    );
    return { median, resources };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const base = measure(BASE);
if (base.resources < MIN_RESOURCES)
  throw new Error(
    `The synthetic app has ${base.resources} resources; raise BASE to reach ${MIN_RESOURCES}.`,
  );
if (base.median > TARGET_MS) {
  console.error(
    `gen median ${base.median.toFixed(0)} ms exceeds the ${TARGET_MS} ms target (docs/spec.md, 性能)`,
  );
  process.exitCode = 1;
}
const fixed = measure(SHARED_ONLY).median;
const medians = new Map([[BASE, base.median]]);
for (const { base: from, scaled } of SCALED) {
  const before = medians.get(from) ?? measure(from).median;
  medians.set(from, before);
  const growth = (measure(scaled).median - fixed) / (before - fixed);
  console.log(`${scaled.name}: gen time, less the shared root only, grew ${growth.toFixed(2)}x`);
  if (growth > MAX_GROWTH) {
    console.error(
      `${scaled.name}: gen time grew more than ${MAX_GROWTH}x; part of gen grows faster than linearly with the app.`,
    );
    process.exitCode = 1;
  }
}
