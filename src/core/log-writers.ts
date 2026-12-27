import type { BlockInstance } from "./evaluate.js";
import type { Graph } from "./graph.js";
import { matchesAny } from "./registry.js";

/** Attributes that name the log group that a resource writes. */
const LOG_GROUP =
  /(?:^|\.)(?:cloud_watch_logs_group_arn|log_group(?:_name|_arn)?|log_destination|awslogs-group|cloudwatch_logs\.group_name|destination_arn)$/;
const LOGS_IN_JSON = ["container_definitions.logConfiguration.options.awslogs-group"];

/** They read a log group, or only describe it. */
const READERS = ["cloudwatch_*", "iam_*", "kms_*"];

/** AWS services name the log group of a resource after it. */
const OWNERS: readonly (readonly [type: string, attribute: string, prefix: string])[] = [
  ["lambda_function", "function_name", "/aws/lambda/"],
  ["codebuild_project", "name", "/aws/codebuild/"],
];

export type LogWriters = (group: BlockInstance) => readonly BlockInstance[];

/** What writes each log group, by the group's name or by what names the group. */
export function logWriters(graph: Graph): LogWriters {
  const owners = new Map<string, BlockInstance[]>();
  const naming = new Map<BlockInstance, BlockInstance[]>();
  const add = <Key>(to: Map<Key, BlockInstance[]>, key: Key, each: BlockInstance) => {
    const known = to.get(key);
    if (known === undefined) to.set(key, [each]);
    else known.push(each);
  };
  for (const [type, attribute, prefix] of OWNERS)
    for (const each of graph.ofType(type)) {
      const name = graph.text(each, attribute) ?? "";
      if (name !== "") add(owners, `${prefix}${name}`, each);
    }
  for (const each of graph.instances) {
    if (matchesAny(READERS, each.block.type)) continue;
    const named = [...graph.matching(each, LOG_GROUP), ...graph.at(each, LOGS_IN_JSON)];
    for (const group of new Set(named.map(({ instance }) => instance))) add(naming, group, each);
  }
  return (group) => [
    ...graph.at(group, ["name"]).map(({ instance }) => instance),
    ...(owners.get(graph.text(group, "name") ?? "") ?? []),
    ...(naming.get(group) ?? []),
  ];
}
