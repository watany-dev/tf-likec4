import { describe, expect, it } from "vite-plus/test";
import { FIXTURE_NAMES } from "../fixtures/fixtures.js";
import { explainIndexOf } from "../src/core/index.js";
import { isJsonObject } from "../src/core/ir.js";
import type { Json } from "../src/core/ir.js";
import { inputsOf } from "./fixture-inputs.js";

/**
 * An oracle for the fixture goldens that does not come from the generator. `golden:update` writes
 * whatever the generator draws, so a reference that draws no arrow passes review unseen. Here every
 * reference in the plan's configuration from a block in one box to a block in another, in the same
 * module, must draw a relation in either direction, or match a reason below.
 */

/** The addresses that an attribute of a block names, read straight from the plan. */
function references(value: Json, path = ""): readonly (readonly [path: string, address: string])[] {
  if (Array.isArray(value)) return value.flatMap((each) => references(each, path));
  if (!isJsonObject(value)) return [];
  const { references: named } = value;
  if (Array.isArray(named))
    return (named as readonly string[]).flatMap((each) => {
      const [, address] = /^(aws_\w+\.[\w-]+)/.exec(each) ?? [];
      return address === undefined ? [] : [[path, address] as const];
    });
  return Object.entries(value).flatMap(([name, each]) =>
    references(each, path === "" ? name : `${path}.${name}`),
  );
}

interface Block {
  readonly address: string;
  readonly type: string;
  readonly module: string;
  readonly expressions: Json;
}

function blocks(module: Json | undefined, prefix = ""): readonly Block[] {
  const { resources = [], module_calls: calls = {} } = module as {
    resources?: { mode: string; address: string; type: string; expressions?: Json }[];
    module_calls?: Record<string, { module: Json }>;
  };
  return [
    ...resources
      .filter(({ mode }) => mode === "managed")
      .map(({ address, type, expressions = {} }) => ({
        address: `${prefix}${address}`,
        type,
        module: prefix,
        expressions,
      })),
    ...Object.entries(calls).flatMap(([name, call]) =>
      blocks(call.module, `${prefix}module.${name}.`),
    ),
  ];
}

/** `docs/spec.md`: a place in a VPC is a frame of a view, and no relation. */
const isPlacement = (path: string, to: string) =>
  /^aws_(?:subnet|\w+_subnet_group|vpc|route_table)\b/.test(to) ||
  /(?:^|\.)(?:subnets?|subnet_ids?|vpc_id|vpc_zone_identifier)$/.test(path);

const VALIDATION = "the records that prove a domain to its certificate lead nowhere";

/** The references that draw no arrow. A row that no fixture needs fails the test below. */
const REASONS: Readonly<Record<string, string>> = {
  "aws_acm_certificate_validation.validation_record_fqdns -> aws_route53_record": VALIDATION,
  "aws_route53_record.name -> aws_acm_certificate": VALIDATION,
  "aws_route53_record.records -> aws_acm_certificate": VALIDATION,
  "aws_route53_record.type -> aws_acm_certificate": VALIDATION,
  "aws_cloudwatch_event_target.arn -> aws_ecs_cluster":
    "the rule triggers the task, and the cluster hosts it",
  "aws_codepipeline.stage.action.configuration -> aws_ecs_cluster":
    "the pipeline deploys to the service, which the cluster hosts",
  "aws_codedeploy_deployment_group.ecs_service.cluster_name -> aws_ecs_cluster":
    "the group deploys to the service, which the cluster hosts",
  "aws_codedeploy_deployment_group.load_balancer_info.target_group_pair_info.prod_traffic_route.listener_arns -> aws_lb_listener":
    "the group uses the target groups that the listener routes to",
};

interface Unlinked {
  readonly fixture: string;
  /** `<from type>.<attribute> -> <to type>`, as `REASONS` lists it. */
  readonly reference: string;
  readonly from: string;
  readonly to: string;
}

async function unlinked(fixture: string): Promise<readonly Unlinked[]> {
  const { inputs, config } = await inputsOf(fixture);
  const index = explainIndexOf(inputs, config);
  const linked = new Set(
    index.relations.flatMap(({ from, to }) => [`${from}|${to}`, `${to}|${from}`]),
  );
  const found = new Map<string, Unlinked>();
  for (const { root, plan } of inputs) {
    const boxesOf = new Map(
      index.blocks
        .filter((block) => block.root === root)
        .map(({ address, boxes }) => [address, boxes]),
    );
    const { configuration } = plan as { configuration: { root_module: Json } };
    for (const { address, type, module, expressions } of blocks(configuration.root_module))
      for (const [path, named] of references(expressions)) {
        if (isPlacement(path, named)) continue;
        const to = `${module}${named}`;
        const reference = `${type}.${path} -> ${named.split(".")[0]}`;
        const from = boxesOf.get(address) ?? [];
        const far = boxesOf.get(to) ?? [];
        // A setting in several boxes is a relation between them.
        const isLinked = (a: string) => far.every((b) => a === b || linked.has(`${a}|${b}`));
        if (from.length === 0 || far.length === 0 || from.some(isLinked)) continue;
        found.set(`${reference}|${address}|${to}`, { fixture, reference, from: address, to });
      }
  }
  return [...found.values()];
}

describe("references between boxes in the plans of the fixtures", () => {
  it("draw a relation, or have a reason not to", async () => {
    const found = (await Promise.all(FIXTURE_NAMES.map(unlinked))).flat();
    expect(found.filter(({ reference }) => !(reference in REASONS))).toEqual([]);
    const used = new Set(found.map(({ reference }) => reference));
    expect(Object.keys(REASONS).filter((reference) => !used.has(reference))).toEqual([]);
  });
});
