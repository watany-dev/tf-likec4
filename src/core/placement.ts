import type { Boxes } from "./boxes.js";
import { networkUserOf } from "./boxes.js";
import type { BlockInstance } from "./evaluate.js";
import type { Graph, Target } from "./graph.js";
import type { ResourcePath } from "./ir.js";
import { matchesAny } from "./registry.js";
import { attributesOf, itemsOf, textOf, valuesAt } from "./value.js";
import type { Value } from "./value.js";

/**
 * How a subnet reaches the internet, by the default route of its route table: `public` through an
 * internet gateway, `private` through anything else (a NAT gateway, a transit gateway), `isolated`
 * with no default route.
 */
export type Tier = "public" | "private" | "isolated";

/** In the order that a VPC's frame draws them. */
export const TIERS: readonly Tier[] = ["public", "private", "isolated"];

/** Where a module's view draws a box: in a VPC's frame, and there in one tier's frame or none. */
export interface VpcPlace {
  readonly vpc: ResourcePath;
  /** None for the VPC itself, for subnets of several tiers, and for a VPC's id alone. */
  readonly tier: Tier | undefined;
}

const SUBNET = /(?:^|[._])(?:subnets?|subnet_ids?|vpc_zone_identifier)$/;
const SUBNET_GROUP = /subnet_group_name$/;
const VPC = /\bvpc_id$/;
/** Their VPC is where requests may come from, and not where the bucket or the volume is. */
const S3_ACCESS_POINTS = ["s3_access_point", "fsx_s3_access_point_attachment"];
const DEFAULT_ROUTES = new Set(["0.0.0.0/0", "::/0"]);
const DESTINATIONS = [
  "cidr_block",
  "ipv6_cidr_block",
  "destination_cidr_block",
  "destination_ipv6_cidr_block",
];
const SUBNETS = ["subnet", "default_subnet"];
const VPCS = ["vpc", "default_vpc"];

/** The subnets and route tables of one environment. */
class Network {
  private readonly graph: Graph;
  private readonly tiers = new Map<BlockInstance, Tier>();

  constructor(graph: Graph) {
    this.graph = graph;
    const tables = new Map<BlockInstance, Tier>();
    const add = (table: BlockInstance, route: Value) => {
      const isDefault = DESTINATIONS.some((name) =>
        valuesAt(route, name).some((value) => DEFAULT_ROUTES.has(textOf(value) ?? "")),
      );
      if (!isDefault) return;
      const viaInternet = valuesAt(route, "gateway_id").some((gateway) =>
        graph
          .targets(gateway, "gateway_id")
          .some(({ instance }) => instance.block.type === "aws_internet_gateway"),
      );
      // A table with routes to both an internet gateway and anything else is public.
      if (viaInternet || !tables.has(table)) tables.set(table, viaInternet ? "public" : "private");
    };
    for (const table of graph.ofType("route_table", "default_route_table"))
      for (const route of valuesAt(graph.body(table), "route").flatMap(itemsOf)) add(table, route);
    for (const route of graph.ofType("route"))
      for (const { instance } of graph.at(route, ["route_table_id"]))
        add(instance, graph.body(route));
    for (const association of graph.ofType("route_table_association"))
      for (const { instance: subnet } of graph.at(association, ["subnet_id"]))
        for (const { instance: table } of graph.at(association, ["route_table_id"]))
          this.tiers.set(subnet, tables.get(table) ?? "isolated");
    // A subnet with no table of its own has the main one of its VPC.
    const main = new Map<BlockInstance, Tier>();
    for (const each of graph.ofType("main_route_table_association"))
      for (const { instance: vpc } of graph.at(each, ["vpc_id"]))
        for (const { instance: table } of graph.at(each, ["route_table_id"]))
          main.set(vpc, tables.get(table) ?? "isolated");
    for (const table of graph.ofType("default_route_table"))
      for (const { instance: vpc } of graph.at(table, ["default_route_table_id"]))
        if (!main.has(vpc)) main.set(vpc, tables.get(table) ?? "isolated");
    for (const subnet of graph.ofType(...SUBNETS))
      if (!this.tiers.has(subnet)) {
        const [vpc] = graph.at(subnet, ["vpc_id"]);
        this.tiers.set(subnet, (vpc && main.get(vpc.instance)) ?? "isolated");
      }
  }

  private vpcsOf(targets: readonly Target[]): readonly ResourcePath[] {
    return targets
      .filter(({ instance }) => matchesAny(VPCS, instance.block.type))
      .flatMap(({ instance }) => [...this.graph.owners(instance).keys()]);
  }

  /** The spots that the settings of an instance put it in. */
  spots(
    instance: BlockInstance,
    seen: ReadonlySet<BlockInstance> = new Set(),
  ): readonly VpcPlace[] {
    if (seen.has(instance)) return [];
    if (matchesAny(SUBNETS, instance.block.type)) {
      const tier = this.tiers.get(instance);
      return this.vpcsOf(this.graph.at(instance, ["vpc_id"])).map((vpc) => ({ vpc, tier }));
    }
    const isAccessPoint = matchesAny(S3_ACCESS_POINTS, instance.block.type);
    const spots: VpcPlace[] = [];
    const inVpc: VpcPlace[] = [];
    for (const [attribute, value] of attributesOf(this.graph.body(instance))) {
      if (!isAccessPoint && VPC.test(attribute))
        for (const vpc of this.vpcsOf(this.graph.targets(value, attribute)))
          inVpc.push({ vpc, tier: undefined });
      if (!SUBNET.test(attribute) && !SUBNET_GROUP.test(attribute)) continue;
      for (const { instance: named } of this.graph.targets(value, attribute))
        if (matchesAny(SUBNETS, named.block.type) || SUBNET_GROUP.test(attribute))
          spots.push(...this.spots(named, new Set([...seen, instance])));
    }
    return spots.length > 0 ? spots : inVpc;
  }
}

/**
 * The place of each box: in the VPC that everything in it is in, and there in the tier of its
 * subnets, when each is one over all environments.
 */
export function placeInVpcs(graphs: readonly Graph[], boxes: Boxes): Map<ResourcePath, VpcPlace> {
  const spots = new Map<ResourcePath, VpcPlace[]>();
  for (const graph of graphs) {
    const network = new Network(graph);
    for (const instance of graph.instances) {
      const isVpc = matchesAny(VPCS, instance.block.type);
      // What a target runs is in the subnets, not the target.
      const user = networkUserOf(graph, instance);
      for (const box of boxes.of(graph, user))
        spots.set(box, [
          ...(spots.get(box) ?? []),
          ...(isVpc ? [{ vpc: box, tier: undefined }] : network.spots(instance)),
        ]);
    }
  }
  return new Map(
    [...spots].flatMap(([box, all]) => {
      const own = all.filter(({ vpc }) => vpc === box);
      const [vpc, ...others] = new Set((own.length > 0 ? own : all).map((spot) => spot.vpc));
      if (vpc === undefined || others.length > 0) return [];
      const tiers = new Set(all.flatMap(({ tier }) => tier ?? []));
      const [tier] = tiers;
      return [[box, { vpc, tier: own.length === 0 && tiers.size === 1 ? tier : undefined }]];
    }),
  );
}
