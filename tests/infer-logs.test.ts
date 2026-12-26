import { describe, expect, it } from "vite-plus/test";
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
  ])("is %s", (_, blocks, writer) => {
    expect(relationsOf({ ...FILTER, ...blocks })).toEqual(wrote(writer));
  });

  it("is nobody when two boxes do, or none", () => {
    const trail = 'cloud_watch_logs_group_arn = "${aws_cloudwatch_log_group.g.arn}:*"';
    const group = { "cloudwatch_log_group.g": 'name = "/aws/lambda/gone"' };
    expect(relationsOf({ ...FILTER, ...group })).toEqual([]);
    expect(
      relationsOf({ ...FILTER, ...group, "cloudtrail.a": trail, "cloudtrail.b": trail }),
    ).toEqual([]);
  });
});

describe("what a log group leads to", () => {
  const WRITER = {
    "lambda_function.f": 'function_name = "f"',
    "cloudwatch_log_group.g": 'name = "/aws/lambda/f"',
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
});
