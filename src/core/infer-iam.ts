import type { BlockInstance } from "./evaluate.js";
import { byKey } from "./compare.js";
import { isPolling, kindFor } from "./iam-actions.js";
import type { Inference } from "./infer-rules.js";
import type { Edge, ResourcePath } from "./ir.js";
import { isWildcardArn } from "./names.js";
import type { ConfigBlock } from "./plan.js";
import type { Value } from "./value.js";
import { isClosed, itemsOf, mentionsOf, parsedJson, textOf, valuesAt } from "./value.js";

/** Attributes that name the role that a resource acts with. */
const ROLE =
  /^(?!environment\.|tags|variables)(?:.*[._])?(?:roles?(?:_arns?|_name)?|iam_instance_profile(?:\.(?:name|arn))?|credentials(?:_arn)?)$/;

const DOCUMENT = "aws_iam_policy_document";
const OIDC_PROVIDER = "aws_iam_openid_connect_provider";

interface Statement {
  /** Undefined when the policy cannot be read; then `resources` is all that it names. */
  readonly actions: readonly string[] | undefined;
  readonly resources: readonly Value[];
}

interface Policy {
  readonly role: BlockInstance;
  /** The block that has the statements, for the evidence. */
  readonly holder: BlockInstance;
  readonly document: Value;
}

const objectsIn = (value: Value | undefined): readonly Value[] =>
  value === undefined ? [] : itemsOf(value).filter(({ type }) => type === "object");

const attribute = (value: Value, name: string): readonly Value[] =>
  value.type === "object" ? [value.entries.get(name)].flatMap((each) => each ?? []) : [];

/** Reads the IAM of one environment. */
class Iam {
  private readonly inference: Inference;

  constructor(inference: Inference) {
    this.inference = inference;
  }

  private get graph() {
    return this.inference.graph;
  }

  private rolesAt(instance: BlockInstance, name: string): readonly BlockInstance[] {
    return this.graph
      .at(instance, [name])
      .map((target) => target.instance)
      .filter(({ block }) => block.type === "aws_iam_role");
  }

  /** The boxes that act with each role. */
  principals(): ReadonlyMap<BlockInstance, ReadonlySet<ResourcePath>> {
    const principals = new Map<BlockInstance, Set<ResourcePath>>();
    const add = (role: BlockInstance, boxes: readonly ResourcePath[]) => {
      principals.set(role, new Set([...(principals.get(role) ?? []), ...boxes]));
    };
    for (const instance of this.graph.instances) {
      const boxes = this.inference.boxesOf(instance);
      if (boxes.length === 0) continue;
      for (const { instance: named } of this.graph.matching(instance, ROLE)) {
        const roles =
          named.block.type === "aws_iam_instance_profile"
            ? this.rolesAt(named, "role")
            : named.block.type === "aws_iam_role"
              ? [named]
              : [];
        for (const role of roles) add(role, boxes);
      }
    }
    for (const role of this.graph.ofType("iam_role"))
      for (const trust of valuesAt(this.graph.body(role), "assume_role_policy"))
        for (const cluster of this.clustersIn(trust)) add(role, this.inference.boxesOf(cluster));
    return principals;
  }

  /**
   * The EKS clusters that a trust policy names, by their OIDC provider or by the issuer of it: their
   * pods act with the role, and no attribute of a resource says so.
   */
  private clustersIn(value: Value, seen: readonly ConfigBlock[] = []): readonly BlockInstance[] {
    return mentionsOf(value).refs.flatMap(({ ref }) => {
      const { block, at, key } = ref;
      if (seen.includes(block)) return [];
      if (block.type !== DOCUMENT && block.type !== OIDC_PROVIDER)
        return this.graph
          .targets(ref, "")
          .map(({ instance }) => instance)
          .filter((instance) => instance.block.type === "aws_eks_cluster");
      const body = this.graph.evaluator.body(block, at, key);
      return (block.type === DOCUMENT ? [body] : valuesAt(body, "url")).flatMap((each) =>
        this.clustersIn(each, [...seen, block]),
      );
    });
  }

  /** The policies of each role: its own, inline ones, and managed ones that something attaches. */
  policies(): readonly Policy[] {
    const documents = (holder: BlockInstance, path: string) =>
      valuesAt(this.graph.body(holder), path);
    const managed = (role: BlockInstance, attachment: BlockInstance, path: string) =>
      this.graph
        .at(attachment, [path])
        .filter(({ instance }) => instance.block.type === "aws_iam_policy")
        .flatMap(({ instance }) =>
          documents(instance, "policy").map((document) => ({ role, holder: instance, document })),
        );
    return [
      ...this.graph
        .ofType("iam_role_policy")
        .flatMap((holder) =>
          this.rolesAt(holder, "role").flatMap((role) =>
            documents(holder, "policy").map((document) => ({ role, holder, document })),
          ),
        ),
      ...this.graph
        .ofType("iam_role_policy_attachment")
        .flatMap((each) =>
          this.rolesAt(each, "role").flatMap((role) => managed(role, each, "policy_arn")),
        ),
      ...this.graph
        .ofType("iam_policy_attachment")
        .flatMap((each) =>
          this.rolesAt(each, "roles").flatMap((role) => managed(role, each, "policy_arn")),
        ),
      ...this.graph.ofType("iam_role").flatMap((role) => [
        ...documents(role, "inline_policy.policy").map((document) => ({
          role,
          holder: role,
          document,
        })),
        ...managed(role, role, "managed_policy_arns"),
      ]),
    ];
  }

  statements(
    document: Value,
    holder: BlockInstance,
    seen: readonly Value[] = [],
  ): readonly Statement[] {
    if (document.type === "some")
      return document.of.flatMap((each) => this.statements(each, holder, seen));
    if (document.type === "ref" && document.block.data && document.block.type === DOCUMENT) {
      if (seen.some((each) => each.type === "ref" && each.block === document.block)) return [];
      return this.documentStatements(document, holder, [...seen, document]);
    }
    const json = parsedJson(document);
    if (json?.type === "object") {
      return this.read(objectsIn(json.entries.get("Statement")), holder, {
        effect: "Effect",
        actions: "Action",
        resources: "Resource",
        not: ["NotAction", "NotResource"],
      });
    }
    if (isClosed(document)) return [];
    this.graph.warnOfLocals(holder.block, "policy", document);
    if (mentionsOf(document).refs.some(({ ref }) => !ref.block.data))
      this.inference.notes.warn(
        `${this.inference.notes.nameOf(holder.block)}: the plan does not tell what its policy ` +
          "allows; what it names is drawn as used, with confidence medium. Pass the directory of the .tf files with --source.",
      );
    return [{ actions: undefined, resources: [document] }];
  }

  private documentStatements(
    { block, at, key }: Extract<Value, { type: "ref" }>,
    holder: BlockInstance,
    seen: readonly Value[],
  ): readonly Statement[] {
    const body = this.graph.evaluator.body(block, at, key);
    const sources = [
      "source_policy_documents",
      "override_policy_documents",
      "source_json",
      "override_json",
    ]
      .flatMap((name) => valuesAt(body, name))
      .flatMap(itemsOf);
    return [
      ...this.read(attribute(body, "statement").flatMap(objectsIn), holder, {
        effect: "effect",
        actions: "actions",
        resources: "resources",
        not: ["not_actions", "not_resources"],
      }),
      ...sources.flatMap((source) => this.statements(source, holder, seen)),
    ];
  }

  private read(
    statements: readonly Value[],
    holder: BlockInstance,
    names: {
      readonly effect: string;
      readonly actions: string;
      readonly resources: string;
      readonly not: readonly string[];
    },
  ): readonly Statement[] {
    return statements.flatMap((statement): readonly Statement[] => {
      const [effect] = attribute(statement, names.effect);
      if (effect !== undefined && textOf(effect) !== "Allow") return [];
      if (names.not.some((name) => attribute(statement, name).length > 0)) {
        this.inference.notes.unlist(
          "wildcard",
          `${this.inference.notes.nameOf(holder.block)}: a statement allows all but what it ` +
            "names; no relation inferred.",
        );
        return [];
      }
      const actions = attribute(statement, names.actions)
        .flatMap(itemsOf)
        .flatMap((action) => textOf(action) ?? []);
      return [
        {
          actions: actions.length === 0 ? undefined : actions,
          resources: attribute(statement, names.resources).flatMap(itemsOf),
        },
      ];
    });
  }
}

interface Grant {
  readonly from: ResourcePath;
  readonly to: ResourcePath;
  readonly byPolicy: Map<string, Set<string>>;
  certain: boolean;
}

/** IAM action names ignore case: each once, in its first spelling in code point order. */
function listed(actions: ReadonlySet<string>): string {
  const byName = new Map<string, string>();
  for (const action of [...actions].sort())
    if (!byName.has(action.toLowerCase())) byName.set(action.toLowerCase(), action);
  return byName.size === 0 ? "actions not in the plan" : [...byName.values()].join(", ");
}

/** What the roles allow: from the boxes that act with a role to those that its policies name. */
export function inferIam(inference: Inference, events: readonly Edge[]): readonly Edge[] {
  const { graph, notes } = inference;
  const iam = new Iam(inference);
  const principals = iam.principals();
  const feeds = new Set(events.map(({ from, to }) => JSON.stringify([to, from])));
  const grants = new Map<string, Grant>();
  for (const { role, holder, document } of iam.policies()) {
    const { address } = holder.block;
    const named = notes.nameOf(holder.block);
    const actors = principals.get(role);
    if (actors === undefined) {
      notes.unlist("roles", `${named}: no resource of the plans has ${notes.nameOf(role.block)}.`);
      continue;
    }
    for (const { actions, resources } of iam.statements(document, holder))
      for (const resource of resources) {
        const allowed = actions === undefined ? "its actions" : actions.join(", ");
        const text = textOf(resource);
        if (text === "*") {
          notes.unlist("wildcard", `${named}: resource "*" for ${allowed}.`);
          continue;
        }
        const targets = graph.targets(resource, "");
        if (targets.length === 0 && text !== undefined) {
          const [topic, what] = isWildcardArn(text)
            ? (["wildcard", "names no specific resource"] as const)
            : (["outside", "is in no plan"] as const);
          notes.unlist(
            topic,
            graph.isWrittenArn(text)
              ? `${named}: ${text} for ${allowed} ${what}.`
              : `${named}: a resource for ${allowed} ${what}; its value is not shown.`,
            `${named}: ${text} for ${allowed}`,
          );
        }
        for (const target of targets)
          for (const to of inference.boxesOf(target.instance))
            for (const from of actors) {
              const key = JSON.stringify([from, to]);
              // Reading what triggers it is the event source's own poller, drawn as the trigger.
              const rest = actions?.filter((action) => !(feeds.has(key) && isPolling(action)));
              if (from === to || rest?.length === 0 || (rest === undefined && feeds.has(key)))
                continue;
              const grant = grants.get(key) ?? {
                from,
                to,
                byPolicy: new Map<string, Set<string>>(),
                certain: false,
              };
              const known = grant.byPolicy.get(address) ?? new Set<string>();
              for (const action of rest ?? []) known.add(action);
              grant.byPolicy.set(address, known);
              grant.certain ||= target.certain && rest !== undefined;
              grants.set(key, grant);
            }
      }
  }
  return [...grants.values()].map(({ from, to, byPolicy, certain }) => ({
    from,
    to,
    kind: kindFor([...byPolicy.values()].flatMap((actions) => [...actions])),
    via: "iam",
    confidence: certain ? "high" : "medium",
    evidence: [...byPolicy].sort(byKey).map(([policy, actions]) => `${policy}: ${listed(actions)}`),
  }));
}
