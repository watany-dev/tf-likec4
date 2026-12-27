import type { BlockInstance } from "./evaluate.js";
import type { Pattern } from "./registry.js";
import type { Value } from "./value.js";
import { isNull, textOf } from "./value.js";
import { matches } from "./wildcard.js";

/** How an ARN names a resource by the name that its configuration gives it. */
export interface NamedType {
  readonly attribute: string;
  readonly service: string;
  /** What is before the name in the resource part of the ARNs. */
  readonly prefixes: readonly string[];
  /** The name can have a `/`, so what follows one in an ARN is a part of it. */
  readonly nested?: true;
  /** What AWS adds to the name in the ARNs, or a policy has for that. */
  readonly suffix?: RegExp;
  /** What stands for the name in the ARNs, or undefined when it is not known; else the name. */
  readonly inArn?: (name: string, body: Value) => string | undefined;
}

/** The path of a role or policy, `/` when it has none, is before its name. */
function withPath(name: string, body: Value): string | undefined {
  const path = body.type === "object" ? body.entries.get("path") : undefined;
  const text = path === undefined || isNull(path) ? "/" : textOf(path);
  return text === undefined ? undefined : `${text}${name}`.slice(1);
}

export const NAMED: Readonly<Record<string, NamedType>> = {
  aws_cloudwatch_event_bus: {
    attribute: "name",
    service: "events",
    prefixes: ["event-bus/"],
    nested: true,
  },
  aws_cloudwatch_log_group: {
    attribute: "name",
    service: "logs",
    prefixes: ["log-group:"],
    nested: true,
  },
  aws_codebuild_project: { attribute: "name", service: "codebuild", prefixes: ["project/"] },
  aws_codedeploy_app: { attribute: "name", service: "codedeploy", prefixes: ["application:"] },
  aws_dynamodb_table: { attribute: "name", service: "dynamodb", prefixes: ["table/"] },
  aws_ecr_repository: {
    attribute: "name",
    service: "ecr",
    prefixes: ["repository/"],
    nested: true,
  },
  aws_ecs_cluster: { attribute: "name", service: "ecs", prefixes: ["cluster/"] },
  aws_eks_cluster: { attribute: "name", service: "eks", prefixes: ["cluster/"] },
  aws_glue_catalog_database: {
    attribute: "name",
    service: "glue",
    prefixes: ["database/", "table/"],
  },
  aws_iam_policy: {
    attribute: "name",
    service: "iam",
    prefixes: ["policy/"],
    nested: true,
    inArn: withPath,
  },
  aws_iam_role: {
    attribute: "name",
    service: "iam",
    prefixes: ["role/"],
    nested: true,
    inArn: withPath,
  },
  aws_kinesis_firehose_delivery_stream: {
    attribute: "name",
    service: "firehose",
    prefixes: ["deliverystream/"],
  },
  aws_kinesis_stream: { attribute: "name", service: "kinesis", prefixes: ["stream/"] },
  aws_kms_alias: { attribute: "name", service: "kms", prefixes: [""], nested: true },
  aws_lambda_function: { attribute: "function_name", service: "lambda", prefixes: ["function:"] },
  aws_s3_bucket: { attribute: "bucket", service: "s3", prefixes: [""] },
  aws_secretsmanager_secret: {
    attribute: "name",
    service: "secretsmanager",
    prefixes: ["secret:"],
    nested: true,
    suffix: /-(?:\*|[A-Za-z0-9?]{6})$/,
  },
  aws_sfn_state_machine: { attribute: "name", service: "states", prefixes: ["stateMachine:"] },
  aws_sns_topic: { attribute: "name", service: "sns", prefixes: [""] },
  aws_sqs_queue: { attribute: "name", service: "sqs", prefixes: [""] },
  aws_ssm_parameter: {
    attribute: "name",
    service: "ssm",
    prefixes: ["parameter/"],
    nested: true,
    inArn: (name) => name.replace(/^\//, ""),
  },
};

/** The argument of a type that has its name. */
export const nameAttributeOf = (type: string): string | undefined => NAMED[type]?.attribute;

/** Attributes that take the bare name of a resource, by their last name, and the type they name. */
const NAMING_ATTRIBUTES: readonly (readonly [attribute: RegExp, type: Pattern])[] = [
  [/(?:^|\.)function_name$/, "lambda_function"],
  [/(?:^|\.)table_name$/, "dynamodb_table"],
  [/(?:^|\.)(?:target_)?(?:s3_)?bucket(?:_name)?$/, "s3_bucket"],
  [/(?:^|\.)event_bus_name$/, "cloudwatch_event_bus"],
  [/^(?:app_name|ApplicationName)$/, "codedeploy_app"],
  [
    /(?:^|\.)(?:log_group(?:_name)?|awslogs-group|cloudwatch_logs\.group_name)$/,
    "cloudwatch_log_group",
  ],
  [/^cluster$/, "ecs_cluster"],
  [/(?:^|\.)kms\w*_(?:id|arn)$/, "kms_alias"],
  [/(?:^|_)roles?$/, "iam_role"],
  [/^secret_id$/, "secretsmanager_secret"],
];

export interface Named {
  readonly instance: BlockInstance;
  readonly region: string | undefined;
}

/** A part of an ARN that only AWS or the caller's identity tells; any value of it can be meant. */
const ANY = "\0";
const ARN = /^arn:([^:]*):([^:]*):([^:]*):([^:]*):([^]+)$/;

/** Text with `ANY` for each part that is not known. */
function patternOf(value: Value): string | undefined {
  if (value.type === "text") return value.parts.map((part) => patternOf(part) ?? ANY).join("");
  return textOf(value);
}

export class NameLookup {
  private readonly byName = new Map<string, Named[]>();
  private readonly byArn = new Map<string, Named[]>();

  constructor(named: readonly Named[], bodyOf: (instance: BlockInstance) => Value) {
    for (const each of named) {
      const rule = NAMED[each.instance.block.type];
      if (rule === undefined) continue;
      const body = bodyOf(each.instance);
      const value = body.type === "object" ? body.entries.get(rule.attribute) : undefined;
      const name = value === undefined ? undefined : textOf(value);
      if (name === undefined || name === "") continue;
      const add = (to: Map<string, Named[]>, as: string) => {
        const key = JSON.stringify([each.instance.block.type, as]);
        to.set(key, [...(to.get(key) ?? []), each]);
      };
      add(this.byName, name);
      const inArn = rule.inArn === undefined ? name : rule.inArn(name, body);
      if (inArn !== undefined) add(this.byArn, inArn);
    }
  }

  /** The instances of one block that have the name, or none when several blocks do. */
  private find(
    names: ReadonlyMap<string, readonly Named[]>,
    type: string,
    name: string,
    region = "*",
  ): readonly BlockInstance[] {
    const found = (names.get(JSON.stringify([type, name])) ?? []).filter(
      (each) => each.region === undefined || matches(region, each.region),
    );
    return new Set(found.map(({ instance }) => instance.block)).size === 1
      ? found.map(({ instance }) => instance)
      : [];
  }

  /** What an ARN names, or the bare name at `attribute`, among the resources of the plans. */
  lookup(value: Value, attribute: string): readonly BlockInstance[] {
    const text = patternOf(value);
    if (text === undefined || text === "") return [];
    const arn = ARN.exec(text);
    if (arn === null) {
      const type = NAMING_ATTRIBUTES.find(([pattern]) => pattern.test(attribute))?.[1];
      return type === undefined ? [] : this.find(this.byName, `aws_${type}`, text);
    }
    const [, , service = "", region = "", , resource = ""] = arn;
    for (const [type, rule] of Object.entries(NAMED)) {
      if (rule.service !== service) continue;
      for (const name of namesIn(rule, resource)) {
        const found = this.find(this.byArn, type, name, region.replaceAll(ANY, "*") || "*");
        if (found.length > 0) return found;
      }
    }
    return [];
  }

  /** The managed resource that a data source reads by name. */
  behind(data: BlockInstance, body: Value): readonly BlockInstance[] {
    const rule = NAMED[data.block.type];
    const value = body.type === "object" ? body.entries.get(rule?.attribute ?? "") : undefined;
    const name = value === undefined ? undefined : textOf(value);
    return name === undefined ? [] : this.find(this.byName, data.block.type, name);
  }
}

/** The names that the resource part of an ARN can hold, without what is below the resource. */
function namesIn({ prefixes, nested, suffix }: NamedType, resource: string): readonly string[] {
  return prefixes.flatMap((prefix) => {
    if (!resource.startsWith(prefix)) return [];
    // `<name>/*`, `<name>/index/*`, `<name>:*` are parts of what has the name.
    const name = resource.slice(prefix.length).replace(nested === true ? /:[^]*/ : /[/:][^]*/, "");
    return suffix === undefined ? [name] : [name, name.replace(suffix, "")];
  });
}

/** Whether a text is an ARN with a wildcard in place of the name or in it, which names no one resource. */
export function isWildcardArn(text: string): boolean {
  const [, , service, , , resource = ""] = ARN.exec(text) ?? [];
  if (resource === "*") return true;
  return Object.values(NAMED).some((rule) => {
    const names = rule.service === service ? namesIn(rule, resource) : [];
    return names.length > 0 && names.every((name) => /[*?]/.test(name));
  });
}
