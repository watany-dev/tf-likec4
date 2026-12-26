import type { BlockInstance } from "./evaluate.js";
import type { Inference } from "./infer-rules.js";
import type { Edge } from "./ir.js";
import { itemsOf, textOf, valuesAt } from "./value.js";

const EMITTERS: Readonly<Record<string, string>> = {
  "aws.guardduty": "guardduty_detector",
  "aws.securityhub": "securityhub_account",
};

/** The `detail-type` of the events that CloudTrail, not the resource, sends for API calls. */
const CLOUDTRAIL_API_CALL = "AWS API Call via CloudTrail";

/**
 * Relations into the EventBridge rules from what their patterns ask for: a resource that a pattern
 * names, or the only one of a service whose events a rule on the default bus asks for.
 */
export function inferEventPatterns(inference: Inference): readonly Edge[] {
  const { graph } = inference;
  return graph.ofType("cloudwatch_event_rule").flatMap((rule) => {
    const pattern = (key: string) =>
      valuesAt(graph.body(rule), `event_pattern.${key}`).flatMap(itemsOf);
    const kinds = pattern("detail-type").map(textOf);
    if (kinds.length > 0 && kinds.every((kind) => kind === CLOUDTRAIL_API_CALL)) return [];
    const edgesFrom = (emitters: readonly BlockInstance[], evidence: string): readonly Edge[] =>
      [...new Set(emitters.flatMap((each) => inference.boxesOf(each)))].flatMap((from) =>
        inference
          .boxesOf(rule)
          .filter((to) => to !== from)
          .map((to) => ({
            from,
            to,
            kind: "trigger",
            via: "event-source",
            confidence: "medium",
            evidence: [`${rule.block.address}: ${evidence}`],
          })),
      );
    const named = graph
      .at(rule, ["event_pattern"])
      .filter(({ instance }) => instance.block.type !== rule.block.type)
      .map(({ instance }) => instance);
    const onDefaultBus = ["default", undefined].includes(graph.text(rule, "event_bus_name"));
    const ownBus = graph.at(rule, ["event_bus_name"]).length > 0;
    const region = graph.regionOf(rule);
    const bySource = pattern("source").flatMap((source) => {
      const type = EMITTERS[textOf(source) ?? ""];
      if (type === undefined || !onDefaultBus || ownBus) return [];
      const emitters = graph.ofType(type).filter((each) => graph.regionOf(each) === region);
      const blocks = new Set(emitters.map(({ block }) => block));
      return blocks.size === 1 ? edgesFrom(emitters, `event_pattern.source ${textOf(source)}`) : [];
    });
    return [...edgesFrom(named, "event_pattern"), ...bySource];
  });
}
