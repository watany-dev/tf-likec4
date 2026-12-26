import type { BlockInstance } from "./evaluate.js";
import { foldShared } from "./fold.js";
import type { Graph, Target } from "./graph.js";
import { pathOf } from "./graph.js";
import type { Edge, ResourcePath } from "./ir.js";
import { compare } from "./compare.js";
import { matches, matchesAny, roleOf, SHARED_RULES, SWAPPED } from "./registry.js";
import type { SharedRule } from "./registry.js";

/** One use of a shared setting, by the box of what names it. */
interface Use {
  readonly setting: ResourcePath;
  readonly user: ResourcePath;
  readonly owns: boolean;
  readonly certain: boolean;
  readonly evidence: string;
}

/** Where a target that runs an ECS task names the task; its other settings are the task's. */
const TASK_OF: Readonly<Record<string, string>> = {
  aws_cloudwatch_event_target: "ecs_target.task_definition_arn",
  aws_scheduler_schedule: "target.ecs_parameters.task_definition_arn",
  aws_pipes_pipe: "target_parameters.ecs_task_parameters.task_definition_arn",
};

/** What an instance's network settings are for: the one task that it runs, or itself. */
export function networkUserOf(graph: Graph, instance: BlockInstance): BlockInstance {
  const attribute = TASK_OF[instance.block.type];
  if (attribute === undefined) return instance;
  const [task, ...more] = graph.at(instance, [attribute]);
  return task === undefined || more.length > 0 ? instance : task.instance;
}

const isUser = (rule: SharedRule, type: string) =>
  matchesAny(rule.users, type) && !matchesAny(rule.except ?? [], type);

function usesIn(graph: Graph): readonly Use[] {
  return graph.instances.flatMap((instance) => {
    const { type, address } = instance.block;
    return SHARED_RULES.filter((rule) => isUser(rule, type)).flatMap((rule) => {
      const user = rule.type === "security_group" ? networkUserOf(graph, instance) : instance;
      return graph
        .matching(instance, rule.at)
        .filter((target) => matches(rule.type, target.instance.block.type))
        .flatMap(({ instance: setting, certain, attribute }) =>
          [...graph.owners(user).keys()].map((box) => ({
            setting: pathOf(setting.block),
            user: box,
            owns: matchesAny(rule.owners, type),
            certain,
            evidence: `${address}: ${attribute}`,
          })),
        );
    });
  });
}

const swappedIn = (graph: Graph): readonly Target[] =>
  SWAPPED.flatMap(([type, attributes]) =>
    graph.ofType(type).flatMap((instance) => {
      const swapped = graph.at(instance, attributes);
      // Both the group that has the traffic and the one that gets it.
      return swapped.length === 0
        ? []
        : [...swapped, ...graph.at(instance, ["load_balancer.target_group_arn"])];
    }),
  );

/** The boxes of the model over all environments, and which one each instance is in. */
export class Boxes {
  private readonly into: ReadonlyMap<ResourcePath, ResourcePath>;
  private readonly uses: readonly Use[];

  constructor(graphs: readonly Graph[]) {
    this.uses = graphs.flatMap(usesIn);
    const stays = new Set(
      graphs.flatMap((graph) => swappedIn(graph).map(({ instance }) => pathOf(instance.block))),
    );
    const settings = new Set(
      graphs.flatMap((graph) =>
        graph.instances
          .filter(({ block }) => roleOf(block.type).role === "share")
          .map(({ block }) => pathOf(block)),
      ),
    );
    this.into = foldShared(
      [...settings].sort(compare).map((path) => {
        const users = new Map<ResourcePath, boolean>();
        for (const use of this.uses)
          if (use.setting === path) users.set(use.user, use.owns && users.get(use.user) !== false);
        return { path, users, stays: stays.has(path) };
      }),
    );
  }

  private boxOf(path: ResourcePath): ResourcePath {
    return this.into.get(path) ?? path;
  }

  /** The boxes that an instance is in: one, more for a setting of several, or none. */
  of(graph: Graph, instance: BlockInstance): readonly ResourcePath[] {
    return [...new Set([...graph.owners(instance).keys()].map((path) => this.boxOf(path)))];
  }

  /** What each shared setting that is a box of its own is used by. */
  usesEdges(): readonly Edge[] {
    return this.uses.flatMap(({ setting, user, certain, evidence }) =>
      this.into.has(setting) || this.boxOf(user) === setting
        ? []
        : [
            {
              from: this.boxOf(user),
              to: setting,
              kind: "uses",
              via: "ref",
              confidence: certain ? "high" : "medium",
              evidence: [evidence],
            },
          ],
    );
  }
}
