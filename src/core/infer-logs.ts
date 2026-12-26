import type { BlockInstance } from "./evaluate.js";
import type { Target } from "./graph.js";
import type { Inference } from "./infer-rules.js";
import type { Edge, ResourcePath } from "./ir.js";
import { matchesAny } from "./registry.js";
import type { Value } from "./value.js";
import { itemsOf, textOf, valuesAt } from "./value.js";

/** Attributes that name the log group that a resource writes. */
const LOG_GROUP =
  /(?:^|\.)(?:cloud_watch_logs_group_arn|log_group(?:_name|_arn)?|log_destination|awslogs-group|cloudwatch_logs\.group_name|destination_arn)$/;

/** They read a log group, or only describe it. */
const READERS = ["cloudwatch_*", "iam_*", "kms_*"];

/** AWS services name the log group of a resource after it. */
const OWN_LOG_GROUP = /^\/aws\/(lambda|codebuild)\/(.+)$/;
const OWNER_TYPES: Readonly<Record<string, readonly [type: string, attribute: string]>> = {
  lambda: ["lambda_function", "function_name"],
  codebuild: ["codebuild_project", "name"],
};

/** The one box that writes a log group, by the group's name or by what names the group. */
function writerOf(inference: Inference, group: BlockInstance): ResourcePath | undefined {
  const { graph } = inference;
  const own = OWN_LOG_GROUP.exec(graph.text(group, "name") ?? "");
  const [type = "", attribute = ""] = OWNER_TYPES[own?.[1] ?? ""] ?? [];
  const writers = [
    ...graph.at(group, ["name"]).map(({ instance }) => instance),
    ...graph.ofType(type).filter((each) => graph.text(each, attribute) === own?.[2]),
    ...graph.instances.filter(
      (each) =>
        !matchesAny(READERS, each.block.type) &&
        [...graph.matching(each, LOG_GROUP), ...graph.at(each, LOGS_IN_JSON)].some(
          ({ instance }) => instance === group,
        ),
    ),
  ];
  const boxes = new Set(writers.flatMap((each) => inference.boxesOf(each)));
  const [only] = boxes;
  return boxes.size === 1 ? only : undefined;
}

const LOGS_IN_JSON = ["container_definitions.logConfiguration.options.awslogs-group"];

const metricKeys = (metric: Value, namespace: string, name: string): readonly string[] => {
  const [space, own] = [namespace, name].map((each) => valuesAt(metric, each)[0]);
  const texts = [space, own].map((each) => (each === undefined ? undefined : textOf(each)));
  return texts.every((text) => text !== undefined) ? [JSON.stringify(texts)] : [];
};

/**
 * What goes through a log group, which is no box: its writer writes to a metric filter and triggers
 * what it is subscribed to, and a filter publishes the metrics that an alarm is on.
 */
export function inferLogs(inference: Inference): readonly Edge[] {
  const { graph } = inference;
  const writers = new Map<BlockInstance, ResourcePath | undefined>();
  const writerFor = (group: BlockInstance) => {
    if (!writers.has(group)) writers.set(group, writerOf(inference, group));
    return writers.get(group);
  };
  const isGroup = ({ instance }: Target) => instance.block.type === "aws_cloudwatch_log_group";
  const between = (
    from: ResourcePath | undefined,
    to: readonly ResourcePath[],
    rest: Pick<Edge, "kind" | "via" | "confidence" | "evidence">,
  ): readonly Edge[] =>
    from === undefined
      ? []
      : to.filter((box) => box !== from).map((box) => ({ from, to: box, ...rest }));
  const filters = graph.ofType("cloudwatch_log_metric_filter");
  const written = filters.flatMap((filter) =>
    graph
      .at(filter, ["log_group_name"])
      .filter(isGroup)
      .flatMap(({ instance: group }) =>
        between(writerFor(group), inference.boxesOf(filter), {
          kind: "write",
          via: "ref",
          confidence: "high",
          evidence: [`${filter.block.address}: log_group_name`],
        }),
      ),
  );
  const subscribed = graph.ofType("cloudwatch_log_subscription_filter").flatMap((subscription) =>
    graph
      .at(subscription, ["log_group_name"])
      .filter(isGroup)
      .flatMap(({ instance: group }) =>
        between(
          writerFor(group),
          graph
            .at(subscription, ["destination_arn"])
            .flatMap(({ instance }) => inference.boxesOf(instance)),
          {
            kind: "trigger",
            via: "event-source",
            confidence: "high",
            evidence: [`${subscription.block.address}: log_group_name, destination_arn`],
          },
        ),
      ),
  );
  const published = graph.ofType("cloudwatch_metric_alarm").flatMap((alarm) => {
    const body = graph.body(alarm);
    const metrics = new Set(
      [body, ...valuesAt(body, "metric_query.metric").flatMap(itemsOf)].flatMap((metric) =>
        metricKeys(metric, "namespace", "metric_name"),
      ),
    );
    return filters
      .filter((filter) =>
        valuesAt(graph.body(filter), "metric_transformation")
          .flatMap(itemsOf)
          .flatMap((metric) => metricKeys(metric, "namespace", "name"))
          .some((key) => metrics.has(key)),
      )
      .flatMap((filter) =>
        inference.boxesOf(filter).flatMap((from) =>
          between(from, inference.boxesOf(alarm), {
            kind: "publish",
            via: "metric",
            confidence: "medium",
            evidence: [
              `${alarm.block.address}: metric_name`,
              `${filter.block.address}: metric_transformation`,
            ],
          }),
        ),
      );
  });
  return [...subscribed, ...written, ...published];
}
