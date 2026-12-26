import { describe, expect, it } from "vite-plus/test";
import { placeInVpcs } from "../src/core/placement.js";
import { graphsOf } from "./graphs.js";
import { resources } from "./relate.js";

const short = (path: string) => path.replace(/^.*aws_\w+\./, "");

/** `<box>: <vpc> <tier>` of each box in a VPC but the VPCs. */
function placed(...given: readonly Readonly<Record<string, string>>[]): readonly string[] {
  const { graphs, boxes } = graphsOf(...given.map(resources));
  return [...placeInVpcs(graphs, boxes)]
    .filter(([path, { vpc }]) => path !== vpc)
    .map(([path, { vpc, tier }]) => `${short(path)}: ${short(vpc)} ${tier ?? "-"}`)
    .sort();
}

const NETWORK = {
  "vpc.v": "",
  "internet_gateway.i": "vpc_id = aws_vpc.v.id",
  "nat_gateway.n": "subnet_id = aws_subnet.pub.id",
  "subnet.pub": "vpc_id = aws_vpc.v.id",
  "subnet.app": "vpc_id = aws_vpc.v.id",
  "subnet.data": "vpc_id = aws_vpc.v.id",
  "route_table.pub": `vpc_id = aws_vpc.v.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.i.id
  }`,
  "route_table.app": "vpc_id = aws_vpc.v.id",
  "route.app": `route_table_id = aws_route_table.app.id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id = aws_nat_gateway.n.id`,
  "route_table.data": `vpc_id = aws_vpc.v.id
  route {
    cidr_block = "10.0.0.0/8"
    transit_gateway_id = "tgw-1"
  }`,
  "route_table_association.pub": `subnet_id = aws_subnet.pub.id
  route_table_id = aws_route_table.pub.id`,
  "route_table_association.app": `subnet_id = aws_subnet.app.id
  route_table_id = aws_route_table.app.id`,
  "route_table_association.data": `subnet_id = aws_subnet.data.id
  route_table_id = aws_route_table.data.id`,
};

const inSubnets = (...names: readonly string[]) =>
  `vpc_config {
    subnet_ids = [${names.map((name) => `aws_subnet.${name}.id`).join(", ")}]
  }`;

describe("placeInVpcs", () => {
  it("puts a box in the tier that the default route of its subnets makes", () => {
    expect(
      placed({
        ...NETWORK,
        "lb.web": "subnets = [aws_subnet.pub.id]",
        "lambda_function.app": inSubnets("app"),
        "lambda_function.data": inSubnets("data"),
        "lambda_function.both": inSubnets("app", "data"),
        "autoscaling_group.asg": "vpc_zone_identifier = [aws_subnet.app.id]",
        "lambda_function.out": "",
      }),
    ).toEqual([
      "app: v private",
      "asg: v private",
      "both: v -",
      "data: v isolated",
      "web: v public",
    ]);
  });

  it("takes a default route to a gateway of another kind as private, and beside one to the internet as none", () => {
    const table = (...gateways: readonly string[]) => ({
      ...NETWORK,
      "vpn_gateway.v": "vpc_id = aws_vpc.v.id",
      "route_table.app": `vpc_id = aws_vpc.v.id\n${gateways
        .map((id) => `route {\n cidr_block = "0.0.0.0/0"\n gateway_id = ${id}\n }`)
        .join("\n")}`,
      "route.app": "",
      "lambda_function.app": inSubnets("app"),
    });
    const [internet, vpn] = ["aws_internet_gateway.i.id", "aws_vpn_gateway.v.id"];
    expect(placed(table(vpn))).toEqual(["app: v private"]);
    expect(placed(table(vpn, internet))).toEqual(["app: v public"]);
    expect(placed(table(internet, vpn))).toEqual(["app: v public"]);
  });

  it("follows a subnet group, and puts what has only a VPC's id beside the tiers", () => {
    expect(
      placed({
        ...NETWORK,
        "db_subnet_group.g": 'name = "g"\n subnet_ids = [aws_subnet.data.id]',
        "db_instance.db": "db_subnet_group_name = aws_db_subnet_group.g.name",
        "lb_target_group.t": "vpc_id = aws_vpc.v.id",
        "elasticache_cluster.c": 'subnet_group_name = "elsewhere"',
      }),
    ).toEqual(["db: v isolated", "t: v -"]);
  });

  it("puts what an ECS target runs in the subnets, and not the rule", () => {
    expect(
      placed({
        ...NETWORK,
        "cloudwatch_event_rule.r": "",
        "ecs_task_definition.t": "",
        "ecs_cluster.c": "",
        "cloudwatch_event_target.t": `rule = aws_cloudwatch_event_rule.r.name
  arn = aws_ecs_cluster.c.arn
  ecs_target {
    task_definition_arn = aws_ecs_task_definition.t.arn
    network_configuration {
      subnets = [aws_subnet.app.id]
    }
  }`,
      }),
    ).toEqual(["t: v private"]);
  });

  const MAIN = {
    "vpc.v": "",
    "subnet.a": "vpc_id = aws_vpc.v.id",
    "internet_gateway.i": "vpc_id = aws_vpc.v.id",
    "lambda_function.f": inSubnets("a"),
  };
  const route = 'route {\n ipv6_cidr_block = "::/0"\n gateway_id = aws_internet_gateway.i.id\n }';
  it("gives a subnet with no route table the main one of its VPC", () => {
    expect(placed(MAIN)).toEqual(["f: v isolated"]);
    expect(
      placed({
        ...MAIN,
        "default_route_table.m": `default_route_table_id = aws_vpc.v.default_route_table_id\n${route}`,
      }),
    ).toEqual(["f: v public"]);
    expect(
      placed({
        ...MAIN,
        "route_table.m": `vpc_id = aws_vpc.v.id\n${route}`,
        "default_route_table.d": "default_route_table_id = aws_vpc.v.default_route_table_id",
        "main_route_table_association.m":
          "vpc_id = aws_vpc.v.id\n route_table_id = aws_route_table.m.id",
      }),
    ).toEqual(["f: v public"]);
  });

  it("puts a box in no VPC when it is in two, or in another in another environment", () => {
    const two = {
      "vpc.v": "",
      "vpc.w": "",
      "subnet.a": "vpc_id = aws_vpc.v.id",
      "subnet.b": "vpc_id = aws_vpc.w.id",
    };
    expect(placed({ ...two, "lambda_function.f": inSubnets("a", "b") })).toEqual([]);
    expect(
      placed(
        { ...two, "lambda_function.f": inSubnets("a") },
        { ...two, "lambda_function.f": inSubnets("b") },
      ),
    ).toEqual([]);
    expect(
      placed({ ...two, "lambda_function.f": inSubnets("a") }, { ...two, "lambda_function.f": "" }),
    ).toEqual(["f: v isolated"]);
  });
});
