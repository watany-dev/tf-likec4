import type { BlockInstance } from "./evaluate.js";
import type { Target } from "./graph.js";
import type { Inference } from "./infer-rules.js";
import type { Edge, ResourcePath } from "./ir.js";
import { between } from "./ir.js";
import { must } from "./must.js";
import type { Value } from "./value.js";
import { itemsOf, textAt, valuesAt } from "./value.js";

/** The one box that writes a log group, or the group's own when it is one because nothing does; else none. */
function writerOf(inference: Inference, group: BlockInstance): readonly ResourcePath[] {
  const writers = inference.graph.logWritersOf(group);
  const boxes = new Set([...writers, group].flatMap((each) => inference.boxesOf(each)));
  return boxes.size === 1 ? [...boxes] : [];
}

const metricKeys = (metric: Value, namespace: string, name: string): readonly string[] => {
  const texts = [namespace, name].map((each) => textAt(metric, each));
  return texts.every((text) => text !== undefined) ? [JSON.stringify(texts)] : [];
};

/**
 * What goes through a log group, which is no box: its writer writes to a metric filter and triggers
 * what it is subscribed to, and a filter publishes the metrics that an alarm is on.
 */
export function inferLogs(inference: Inference): readonly Edge[] {
  const { graph, notes } = inference;
  const writers = new Map<BlockInstance, readonly ResourcePath[]>();
  const writerFor = (group: BlockInstance) => {
    const writer = writers.get(group) ?? writerOf(inference, group);
    writers.set(group, writer);
    return writer;
  };
  const isGroup = ({ instance }: Target) => instance.block.type === "aws_cloudwatch_log_group";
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
      .flatMap(({ instance: group }) => {
        const { address } = subscription.block;
        const readers = graph
          .at(subscription, ["destination_arn"])
          .flatMap(({ instance }) => inference.boxesOf(instance));
        const writer = writerFor(group);
        if (writer.length === 0 && readers.length > 0)
          notes.warn(
            `${notes.nameOf(subscription.block)}: several resources write ` +
              `${notes.nameOf(group.block)}; no relation inferred.`,
          );
        return between(writer, readers, {
          kind: "trigger",
          via: "event-source",
          confidence: "high",
          evidence: [`${address}: log_group_name, destination_arn`],
        });
      }),
  );
  const publishers = new Map<string, number[]>();
  for (const [position, filter] of filters.entries())
    for (const metric of valuesAt(graph.body(filter), "metric_transformation").flatMap(itemsOf))
      for (const key of metricKeys(metric, "namespace", "name")) {
        const known = publishers.get(key);
        if (known === undefined) publishers.set(key, [position]);
        else known.push(position);
      }
  const published = graph.ofType("cloudwatch_metric_alarm").flatMap((alarm) => {
    const body = graph.body(alarm);
    const filterPositions = new Set(
      [body, ...valuesAt(body, "metric_query.metric").flatMap(itemsOf)]
        .flatMap((metric) => metricKeys(metric, "namespace", "metric_name"))
        .flatMap((key) => publishers.get(key) ?? []),
    );
    return [...filterPositions]
      .sort((a, b) => a - b)
      .map((position) => must(filters[position]))
      .flatMap((filter) =>
        between(inference.boxesOf(filter), inference.boxesOf(alarm), {
          kind: "publish",
          via: "metric",
          confidence: "medium",
          evidence: [
            `${alarm.block.address}: metric_name`,
            `${filter.block.address}: metric_transformation`,
          ],
        }),
      );
  });
  return [...subscribed, ...written, ...published];
}
