import { describe, expect, it, vi } from "vite-plus/test";
import { Graph } from "../src/core/graph.js";
import { explainPlans, parseConfig } from "../src/core/index.js";
import { planOf } from "./plans.js";
import { resources, tell } from "./relate.js";

const FILTER = {
  "cloudwatch_log_metric_filter.errors": `log_group_name = aws_cloudwatch_log_group.g.name
  metric_transformation {
    name = "Errors"
    namespace = "App"
    value = "1"
  }`,
};
const relationsOf = (blocks: Readonly<Record<string, string>>) => tell(resources(blocks)).relations;
const wrote = (from: string) => [`${from} write cloudwatchLogMetricFilterErrors (ref, high)`];

describe("who writes a log group", () => {
  it.each<[string, Readonly<Record<string, string>>, string]>([
    [
      "the function that its name names",
      {
        "lambda_function.f": 'function_name = "f"',
        "cloudwatch_log_group.g": 'name = "/aws/lambda/${aws_lambda_function.f.function_name}"',
      },
      "lambdaFunctionF",
    ],
    [
      "the function with the name in its name",
      {
        "lambda_function.f": 'function_name = "f"',
        "cloudwatch_log_group.g": 'name = "/aws/lambda/f"',
      },
      "lambdaFunctionF",
    ],
    [
      "the project with the name in its name",
      {
        "codebuild_project.p": 'name = "p"',
        "lambda_function.f": 'function_name = "p"',
        "cloudwatch_log_group.g": 'name = "/aws/codebuild/p"',
      },
      "codebuildProjectP",
    ],
    [
      "what has an attribute for the group",
      {
        "cloudtrail.t": 'cloud_watch_logs_group_arn = "${aws_cloudwatch_log_group.g.arn}:*"',
        "cloudwatch_log_group.g": 'name = "trail"',
      },
      "cloudtrailT",
    ],
    [
      "the containers that log to it",
      {
        "ecs_task_definition.t": `container_definitions = jsonencode([{
    name = "app"
    logConfiguration = { logDriver = "awslogs", options = { awslogs-group = aws_cloudwatch_log_group.g.name } }
  }])`,
        "cloudwatch_log_group.g": 'name = "app"',
      },
      "ecsTaskDefinitionT",
    ],
    [
      "the function that logs to the name of the group",
      {
        "lambda_function.f": `function_name = "f"
  logging_config {
    log_group = "/aws/lambda/F"
  }`,
        "cloudwatch_log_group.g": 'name = "/aws/lambda/F"',
      },
      "lambdaFunctionF",
    ],
    [
      "the containers that log to the name of the group",
      {
        "ecs_task_definition.t": `container_definitions = jsonencode([{
    logConfiguration = { options = { awslogs-group = "app" } }
  }])`,
        "cloudwatch_log_group.g": 'name = "app"',
      },
      "ecsTaskDefinitionT",
    ],
    [
      "the project that logs to the name of the group",
      {
        "codebuild_project.p": `logs_config {
    cloudwatch_logs {
      group_name = "app"
    }
  }`,
        "cloudwatch_log_group.g": 'name = "app"',
      },
      "codebuildProjectP",
    ],
  ])("is %s", (_, blocks, writer) => {
    expect(relationsOf({ ...FILTER, ...blocks })).toEqual(wrote(writer));
  });

  it("is not another of the type, nor one that a name of another service names", () => {
    const named = (name: string) => ({
      ...FILTER,
      "lambda_function.f": 'function_name = "f"',
      "lambda_function.g": 'function_name = "g"',
      "codebuild_project.p": "",
      "cloudwatch_log_group.g": `name = "${name}"`,
    });
    expect(relationsOf(named("/aws/lambda/f"))).toEqual(wrote("lambdaFunctionF"));
    expect(relationsOf(named("/aws/rds/f"))).toEqual([]);
    expect(relationsOf(named("f"))).toEqual([]);
  });

  it("is nobody for a filter on what is no log group", () => {
    expect(
      relationsOf({
        ...FILTER,
        "cloudwatch_log_metric_filter.errors":
          "log_group_name = aws_codebuild_project.p.name\n pattern = aws_cloudtrail.t.arn",
        "codebuild_project.p": 'name = "p"',
        "cloudtrail.t": "cloud_watch_logs_group_arn = aws_codebuild_project.p.arn",
      }).filter((relation) => relation.includes(" write ")),
    ).toEqual([]);
  });

  it("is nobody when two boxes do, or none", () => {
    const trail = 'cloud_watch_logs_group_arn = "${aws_cloudwatch_log_group.g.arn}:*"';
    const group = { "cloudwatch_log_group.g": 'name = "/aws/lambda/gone"' };
    expect(relationsOf({ ...FILTER, ...group })).toEqual([]);
    expect(
      relationsOf({ ...FILTER, ...group, "cloudtrail.a": trail, "cloudtrail.b": trail }),
    ).toEqual([]);
    const f = 'function_name = "f"';
    expect(
      relationsOf({
        ...FILTER,
        "cloudwatch_log_group.g": 'name = "/aws/lambda/f"',
        "lambda_function.a": f,
        "lambda_function.b": f,
      }),
    ).toEqual([]);
  });

  it("is nobody for a name that ends where the function's would start", () => {
    expect(
      relationsOf({
        ...FILTER,
        "lambda_function.f": 'function_name = ""',
        "cloudwatch_log_group.g": 'name = "/aws/lambda/"',
      }),
    ).toEqual([]);
  });

  const filterOf = (group: string) => ({
    [`cloudwatch_log_metric_filter.${group}`]: `log_group_name = aws_cloudwatch_log_group.${group}.name`,
  });

  it("is the group's own writer among those of several groups", () => {
    const container = (group: string) =>
      `{ logConfiguration = { options = { awslogs-group = aws_cloudwatch_log_group.${group}.name } } }`;
    expect(
      relationsOf({
        ...Object.assign({}, ...["a", "b", "c", "d", "e"].map(filterOf)),
        "cloudwatch_log_group.a": 'name = "/aws/lambda/x"',
        "cloudwatch_log_group.b": 'name = "/aws/codebuild/x"',
        "cloudwatch_log_group.c": 'name = "trail"',
        "cloudwatch_log_group.d": 'name = "app"',
        "cloudwatch_log_group.e": 'name = "sidecar"',
        "lambda_function.f": 'function_name = "x"',
        "codebuild_project.p": 'name = "x"',
        "cloudtrail.t": 'cloud_watch_logs_group_arn = "${aws_cloudwatch_log_group.c.arn}:*"',
        "ecs_task_definition.t": `container_definitions = jsonencode([${container("d")}, ${container("e")}])`,
      }),
    ).toEqual([
      "cloudtrailT write cloudwatchLogMetricFilterC (ref, high)",
      "codebuildProjectP write cloudwatchLogMetricFilterB (ref, high)",
      "ecsTaskDefinitionT write cloudwatchLogMetricFilterD (ref, high)",
      "ecsTaskDefinitionT write cloudwatchLogMetricFilterE (ref, high)",
      "lambdaFunctionF write cloudwatchLogMetricFilterA (ref, high)",
    ]);
  });

  it("is found by reading what may write once, however many the groups are", () => {
    const readsFor = (groups: number) => {
      const blocks = Array.from({ length: groups }, (_, index) => ({
        ...filterOf(`g${index}`),
        [`cloudwatch_log_group.g${index}`]: `name = "/aws/lambda/f${index}"`,
      }));
      const spies = [vi.spyOn(Graph.prototype, "matching"), vi.spyOn(Graph.prototype, "text")];
      try {
        const relations = relationsOf({
          ...Object.assign({}, ...blocks),
          "lambda_function.f": 'function_name = "f0"',
          "cloudtrail.t": "",
        });
        expect(relations).toEqual([
          "lambdaFunctionF write cloudwatchLogMetricFilterG0 (ref, high)",
        ]);
        return spies.map(
          ({ mock }) =>
            mock.calls.filter(([{ block }]) =>
              ["aws_lambda_function", "aws_cloudtrail"].includes(block.type),
            ).length,
        );
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    };
    const one = readsFor(1);
    expect(Math.min(...one)).toBeGreaterThan(0);
    expect(readsFor(5)).toEqual(one);
  });
});

describe("what a log group leads to", () => {
  const WRITER = {
    "lambda_function.f": 'function_name = "fn"',
    "cloudwatch_log_group.g": 'name = "/aws/lambda/fn"',
  };
  it("is what it is subscribed to", () => {
    expect(
      relationsOf({
        ...WRITER,
        "kinesis_stream.s": "",
        "cloudwatch_log_subscription_filter.s": `log_group_name = aws_cloudwatch_log_group.g.name
  destination_arn = aws_kinesis_stream.s.arn`,
      }),
    ).toEqual(["lambdaFunctionF trigger kinesisStreamS (event-source, high)"]);
  });

  const FORWARD = {
    "lambda_function.to": 'function_name = "to"',
    "cloudwatch_log_subscription_filter.s": `log_group_name = aws_cloudwatch_log_group.g.name
  destination_arn = aws_lambda_function.to.arn`,
  };
  const TRAIL = 'cloud_watch_logs_group_arn = "${aws_cloudwatch_log_group.g.arn}:*"';

  it("comes from the group itself, as a box, when nothing in the plans writes it", () => {
    const { relations, model, warnings } = tell(
      resources({ ...FORWARD, "cloudwatch_log_group.g": 'name = "sns/delivery"' }),
    );
    expect(relations).toEqual([
      "cloudwatchLogGroupG trigger lambdaFunctionTo (event-source, high)",
    ]);
    expect(model).toContain("cloudwatchLogGroupG = management 'g' {");
    expect(warnings).toEqual([]);
  });

  it("comes from the group itself when only a setting of nothing in the plans writes it", () => {
    expect(
      relationsOf({
        ...FORWARD,
        "cloudwatch_log_group.g": 'name = "x"',
        "api_gateway_stage.gone": `rest_api_id = "gone"
  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.g.arn
  }`,
      }),
    ).toEqual(["cloudwatchLogGroupG trigger lambdaFunctionTo (event-source, high)"]);
  });

  it("is told when several write the group, which is then no box", () => {
    const several = {
      ...FORWARD,
      "cloudwatch_log_group.g": 'name = "x"',
      "cloudtrail.a": TRAIL,
      "cloudtrail.b": TRAIL,
    };
    const { relations, model, warnings } = tell(resources(several));
    expect(relations).toEqual([]);
    expect(model).not.toContain("cloudwatchLogGroupG");
    expect(warnings).toEqual([
      "aws_cloudwatch_log_subscription_filter.s: several resources write aws_cloudwatch_log_group.g; no relation inferred.",
    ]);
    // Where the logs go is in no plan, so no relation is missing.
    const gone = {
      "cloudwatch_log_subscription_filter.s": `log_group_name = aws_cloudwatch_log_group.g.name
  destination_arn = "arn:aws:lambda:eu-west-1:123456789012:function:gone"`,
    };
    expect(tell(resources({ ...several, ...gone })).warnings.join()).not.toContain("several");
  });

  it("is no box for a group that no box is subscribed to", () => {
    const { model, relations } = tell(
      resources({
        "cloudwatch_log_group.g": 'name = "x"',
        "cloudwatch_log_group.h": 'name = "y"',
        "cloudwatch_log_subscription_filter.s": `log_group_name = aws_cloudwatch_log_group.g.name
  destination_arn = "arn:aws:logs:eu-west-1:123456789012:destination:x"`,
      }),
    );
    expect([relations, model.includes("cloudwatchLogGroup")]).toEqual([[], false]);
  });

  it("is no relation of a box with itself", () => {
    expect(
      relationsOf({
        ...WRITER,
        "cloudwatch_log_subscription_filter.s": `log_group_name = aws_cloudwatch_log_group.g.name
  destination_arn = aws_lambda_function.f.arn`,
      }),
    ).toEqual([]);
  });

  it("is no alarm on a metric whose name is not known, and one on any of several", () => {
    const blocks = {
      ...WRITER,
      "cloudwatch_log_metric_filter.errors": `log_group_name = aws_cloudwatch_log_group.g.name
  metric_transformation {
    name = "Other"
    namespace = "App"
  }
  metric_transformation {
    name = "Errors"
    namespace = "App"
  }`,
      "cloudwatch_metric_alarm.a": 'metric_name = "Errors"\n namespace = "App"',
      "cloudwatch_metric_alarm.b": 'namespace = "App"',
    };
    expect(relationsOf(blocks)).toEqual([
      "cloudwatchLogMetricFilterErrors publish cloudwatchMetricAlarmA (metric, medium)",
      ...wrote("lambdaFunctionF"),
    ]);
    expect(
      relationsOf({
        ...blocks,
        "cloudwatch_log_metric_filter.errors": `log_group_name = aws_cloudwatch_log_group.g.name
  metric_transformation {
    namespace = "App"
  }`,
      }),
    ).toEqual(wrote("lambdaFunctionF"));
  });

  it("is an alarm on the metric that a filter makes of it", () => {
    const { relations, evidence } = tell(
      resources({
        ...WRITER,
        ...FILTER,
        "cloudwatch_metric_alarm.a": 'metric_name = "Errors"\n namespace = "App"',
        "cloudwatch_metric_alarm.b": 'metric_name = "Errors"\n namespace = "Other"',
        "cloudwatch_metric_alarm.c": `metric_query {
    id = "m"
    metric {
      metric_name = "Errors"
      namespace = "App"
    }
  }`,
      }),
    );
    expect(relations).toEqual([
      "cloudwatchLogMetricFilterErrors publish cloudwatchMetricAlarmA (metric, medium)",
      "cloudwatchLogMetricFilterErrors publish cloudwatchMetricAlarmC (metric, medium)",
      ...wrote("lambdaFunctionF"),
    ]);
    expect(evidence[0]).toEqual([
      "aws_cloudwatch_log_metric_filter.errors: metric_transformation",
      "aws_cloudwatch_metric_alarm.a: metric_name",
    ]);
  });

  const metricFilter = (name: string) =>
    `metric_transformation {\n name = "${name}"\n namespace = "App"\n}`;
  const alarmOn = (...names: readonly string[]) =>
    names
      .map(
        (name) => `metric_query {
    id = "${name.toLowerCase()}"
    metric {
      metric_name = "${name}"
      namespace = "App"
    }
  }`,
      )
      .join("\n");

  it("is an alarm on the metrics of several filters, told in the order of the filters", () => {
    const main = resources({
      "cloudwatch_log_metric_filter.a": metricFilter("First"),
      "cloudwatch_log_metric_filter.b": metricFilter("Second"),
      "cloudwatch_metric_alarm.on": alarmOn("Second", "First"),
    });
    const lines = explainPlans(
      [planOf({ modules: { "": main } })],
      ["cloudwatchMetricAlarmOn"],
      parseConfig({}, "c.ts"),
    );
    expect(lines.filter((line) => line.includes("<-["))).toEqual([
      "    <-[publish]- terraform.cloudwatchLogMetricFilterA (metric, medium)",
      "    <-[publish]- terraform.cloudwatchLogMetricFilterB (metric, medium)",
    ]);
  });

  it("is an alarm on a metric that two filters make", () => {
    expect(
      relationsOf({
        "cloudwatch_log_metric_filter.a": metricFilter("Errors"),
        "cloudwatch_log_metric_filter.b": metricFilter("Errors"),
        "cloudwatch_metric_alarm.on": alarmOn("Errors"),
      }),
    ).toEqual([
      "cloudwatchLogMetricFilterA publish cloudwatchMetricAlarmOn (metric, medium)",
      "cloudwatchLogMetricFilterB publish cloudwatchMetricAlarmOn (metric, medium)",
    ]);
  });
});
