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
const OWN_LOG_GROUP = /^\/aws\/(lambda|codebuild)\/(.+)$/;
const OWNER_TYPES: Readonly<Record<string, readonly [type: string, attribute: string]>> = {
  lambda: ["lambda_function", "function_name"],
  codebuild: ["codebuild_project", "name"],
};

/** What writes a log group, by the group's name or by what names the group. */
export function logWritersOf(graph: Graph, group: BlockInstance): readonly BlockInstance[] {
  const own = OWN_LOG_GROUP.exec(graph.text(group, "name") ?? "");
  const [type = "", attribute = ""] = OWNER_TYPES[own?.[1] ?? ""] ?? [];
  return [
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
}
