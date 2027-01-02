import { describe, expect, it } from "vite-plus/test";
import {
  ATTACH_RULES,
  HIDDEN,
  iconOf,
  KIND_RULES,
  KIND_STYLES,
  kindOf,
  matches,
  matchesAny,
  RELATION_STYLES,
  roleOf,
  SHARED_RULES,
  SWAPPED,
} from "../src/core/registry.js";
import {
  RULES_AFTER_IAM,
  RULES_BEFORE_IAM,
  SECURITY_GROUP_RULES,
} from "../src/core/relation-rules.js";
import { AWS_TYPES } from "./aws-schema.js";

const types = [...AWS_TYPES.keys()];
const matching = (pattern: string) => types.filter((type) => matches(pattern, type));

/** Whether a type has the attribute, or one below it, such as an environment variable. */
const has = (type: string, path: string) => {
  const paths = AWS_TYPES.get(type) as ReadonlySet<string>;
  if (paths.has(path)) return true;
  // JSON in a text attribute and the keys of a map are in no schema.
  const parent = path.slice(0, path.lastIndexOf("."));
  return JSON_ATTRIBUTES.some((name) => parent === name || parent.startsWith(`${name}.`));
};
/** The last three are attributes that hold objects, whose attributes the schema does not name. */
const JSON_ATTRIBUTES = [
  "container_definitions",
  "environment.variables",
  "ingress",
  "egress",
  "prompt_override_configuration",
];

/** What only an earlier version of the provider has. */
const EARLIER = ["batch_job_queue: compute_environments"];

describe("the tables name what the AWS provider has", () => {
  it.each([
    ["KIND_RULES", KIND_RULES.map(([pattern]) => pattern)],
    ["HIDDEN", HIDDEN],
    ["ATTACH_RULES", ATTACH_RULES.map(({ type }) => type)],
    ["ATTACH_RULES owners", ATTACH_RULES.flatMap(({ owners = [] }) => owners)],
    ["SHARED_RULES", SHARED_RULES.map(({ type }) => type)],
    ["SHARED_RULES users", SHARED_RULES.flatMap(({ users, except = [] }) => [...users, ...except])],
    ["SWAPPED", SWAPPED.map(([type]) => type)],
    [
      "relation rules",
      [...RULES_BEFORE_IAM, ...RULES_AFTER_IAM, ...SECURITY_GROUP_RULES].flatMap(
        ({ type, targets = [], sources = [], except = [] }) => [
          type,
          ...targets,
          ...sources,
          ...except,
        ],
      ),
    ],
  ])("%s: every pattern matches a type", (_, patterns) => {
    expect(patterns.filter((pattern) => matching(pattern).length === 0)).toEqual([]);
  });

  it("every rule is the first that matches some type", () => {
    const firstKinds = new Set(
      types.map((type) => KIND_RULES.find(([pattern]) => matches(pattern, type))?.[0]),
    );
    expect(KIND_RULES.map(([pattern]) => pattern).filter((each) => !firstKinds.has(each))).toEqual(
      [],
    );
    const roles = new Set(
      types.map(roleOf).flatMap((role) => ("rule" in role ? [role.rule as object] : [])),
    );
    expect(
      [...ATTACH_RULES, ...SHARED_RULES].filter((rule) => !roles.has(rule)).map(({ type }) => type),
    ).toEqual([]);
  });

  it("every setting has an attribute that names what it belongs to", () => {
    const without = types.filter((type) => {
      const role = roleOf(type);
      return role.role === "attach" && !role.rule.to.some((path) => has(type, path));
    });
    expect(without).toEqual([]);
  });

  it("every attribute that says what a setting belongs to is one of a type of the rule", () => {
    const typesOf = new Map<object, string[]>();
    for (const type of types) {
      const role = roleOf(type);
      if (role.role !== "attach") continue;
      typesOf.set(role.rule, [...(typesOf.get(role.rule) ?? []), type]);
    }
    const unused = ATTACH_RULES.flatMap((rule) =>
      rule.to
        .filter((path) => !typesOf.get(rule)?.some((type) => has(type, path)))
        .map((path) => `${rule.type}: ${path}`),
    );
    expect(unused).toEqual([]);
  });

  it("every shared setting is named by an attribute of each user", () => {
    const unnamed = SHARED_RULES.flatMap(({ type, users, at }) =>
      users
        .filter(
          (user) =>
            !matching(user).some((each) =>
              [...(AWS_TYPES.get(each) as ReadonlySet<string>)].some((path) => at.test(path)),
            ),
        )
        .map((user) => `${type}: ${user}`),
    );
    expect(unnamed).toEqual([]);
  });

  it("every attribute of a relation rule is one of a type of the rule", () => {
    const unknown = [...RULES_BEFORE_IAM, ...RULES_AFTER_IAM, ...SECURITY_GROUP_RULES].flatMap(
      ({ type, from, to, when, unless }) =>
        [
          ...from,
          ...to,
          ...(when === undefined ? [] : [when[0]]),
          ...(unless === undefined ? [] : [unless]),
        ]
          .filter((path) => !matching(type).some((each) => has(each, path)))
          .map((path) => `${type}: ${path}`),
    );
    expect(unknown).toEqual(EARLIER);
    for (const [type, attributes] of SWAPPED)
      for (const path of attributes)
        expect(matching(type).some((each) => has(each, path))).toBe(true);
  });
});

describe("roleOf, kindOf and iconOf", () => {
  it.each([
    ["aws_lambda_function", "draw", "function", "aws:lambda"],
    ["aws_lambda_permission", "attach", "function", "aws:lambda"],
    ["aws_security_group", "share", "security", "bootstrap:shield-lock"],
    ["aws_iam_role", "hide", "resource", undefined],
    ["aws_vpc_endpoint", "draw", "network", "aws:private-link"],
    ["aws_db_event_subscription", "draw", "rule", "aws:rds"],
    ["aws_dynamodb_table_item", "attach", "database", "aws:dynamo-db"],
    ["aws_codestarconnections_connection", "draw", "devtools", undefined],
    ["aws_a_type_of_the_future", "draw", "resource", undefined],
  ])("%s: %s, %s, %s", (type, role, kind, icon) => {
    expect([roleOf(type).role, kindOf(type), iconOf(type)]).toEqual([role, kind, icon]);
  });

  it("takes a pattern without the provider, and a star for the rest of the name; alb is lb", () => {
    expect(matches("s3_bucket", "aws_s3_bucket")).toBe(true);
    expect(matches("s3_bucket", "aws_s3_bucket_policy")).toBe(false);
    expect(matches("s3_bucket_*", "aws_s3_bucket_policy")).toBe(true);
    expect(matches("s3_bucket_*", "aws_s3_bucket")).toBe(false);
    expect(matches("*", "aws_anything")).toBe(true);
    expect(matches("lb", "aws_alb")).toBe(true);
    expect(matches("lb_*", "aws_alb_listener")).toBe(true);
    expect(matchesAny(["a", "s3_*"], "aws_s3_bucket")).toBe(true);
    expect(matchesAny([], "aws_s3_bucket")).toBe(false);
  });

  it("styles every kind", () => {
    for (const { color, shape } of Object.values(KIND_STYLES))
      expect([color, shape]).not.toContain("");
    for (const { title } of Object.values(RELATION_STYLES)) expect(title).toMatch(/^[a-z/]+$/);
  });
});
