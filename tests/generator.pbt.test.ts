import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { InputError, maskAccountIds } from "../src/core/index.js";
import type { PlanInput } from "../src/core/index.js";
import { isJsonObject } from "../src/core/ir.js";
import type { Json, JsonObject } from "../src/core/ir.js";
import { must } from "../src/core/must.js";
import { appOf, expectedArrows, nameOf, PLAIN, render, styleOf, typeOf } from "./apps.js";
import type { App, Style } from "./apps.js";
import { generate } from "./output-contract.js";
import { elementsOf, planOf, relationsOf } from "./plans.js";
import type { TestPlan, TestRelation } from "./plans.js";

const inputOf = (app: App, style?: Style, more: Partial<TestPlan> = {}): PlanInput =>
  planOf({ modules: render(app, style), ...more });

const modelOf = (...args: Parameters<typeof inputOf>) => generate([inputOf(...args)]).model;

const arrowOf = ({ from, kind, to }: TestRelation) => `${nameOf(from)} ${kind} ${nameOf(to)}`;
const arrowsOf = (model: string) => relationsOf(model).map(arrowOf).sort();
const namesOf = (model: string) =>
  elementsOf(model)
    .map(({ id }) => nameOf(id))
    .sort();
const resourceNames = ({ resources }: App) => resources.map(({ name }) => name).sort();

/** The JSON with the keys of every object, and the items of `resources`, in another order. */
function shuffled(json: Json, order: (length: number) => readonly number[]): Json {
  const reorder = <T>(items: readonly T[]) => order(items.length).map((index) => items[index] as T);
  if (Array.isArray(json)) return json.map((each) => shuffled(each, order));
  if (!isJsonObject(json)) return json;
  return Object.fromEntries(
    reorder(Object.entries(json)).map(([key, each]) => {
      const value = shuffled(each, order);
      const isUnordered = ["resources", "references", "child_modules"].includes(key);
      return [key, isUnordered && Array.isArray(value) ? reorder(value) : value];
    }),
  );
}

/** A permutation of `length` items from a list of numbers. */
const permutation =
  (seeds: readonly number[]) =>
  (length: number): readonly number[] =>
    Array.from({ length }, (_, index) => index).sort(
      (a, b) => (seeds[a % seeds.length] as number) - (seeds[b % seeds.length] as number) || b - a,
    );

/** The addresses of the blocks that the plan's configuration has, by the module calls to each. */
function addressesIn(plan: Json): readonly string[] {
  const inModule = (json: Json | undefined, calls: string): readonly string[] => {
    if (!isJsonObject(json)) return [];
    const { resources = [], module_calls: children = {} } = json;
    return [
      ...(resources as unknown as readonly { readonly address: string }[]).map(
        ({ address }) => `${calls}${address}`,
      ),
      ...Object.entries(children as Readonly<Record<string, JsonObject>>).flatMap(
        ([name, { module }]) => inModule(module, `${calls}module.${name}.`),
      ),
    ];
  };
  const { configuration } = plan as { readonly configuration: JsonObject };
  return inModule(configuration.root_module, "");
}

/** The plan once it is applied: every attribute that only AWS knew has a value. */
function applied(input: PlanInput): PlanInput {
  const module = (json: Json): Json => {
    if (!isJsonObject(json)) return json;
    const { resources = [], child_modules: children = [], ...rest } = json;
    return {
      ...rest,
      resources: (resources as { [key: string]: Json }[]).map((resource) => {
        const {
          type,
          name,
          values,
          index = 0,
        } = resource as unknown as {
          readonly type: string;
          readonly name: string;
          readonly values: JsonObject;
          readonly index?: string | number;
        };
        const id = `${name}-${index}`;
        const arn = `arn:aws:x:ap-northeast-1:123456789012:${type}/${id}`;
        return {
          ...resource,
          values: {
            id,
            arn,
            url: `https://${id}`,
            stream_arn: `${arn}/stream/1`,
            role: arn,
            policy: JSON.stringify({
              Statement: [{ Effect: "Allow", Action: "*", Resource: arn }],
            }),
            redrive_policy: JSON.stringify({ deadLetterTargetArn: arn }),
            event_source_arn: arn,
            function_name: arn,
            topic_arn: arn,
            endpoint: arn,
            kms_key_id: arn,
            kms_master_key_id: arn,
            ...(values as object),
          },
        };
      }),
      child_modules: (children as Json[]).map(module),
    };
  };
  const plan = input.plan as { planned_values: { root_module: Json } };
  return {
    ...input,
    plan: {
      ...plan,
      planned_values: { root_module: module(plan.planned_values.root_module) },
    } as unknown as Json,
  };
}

/**
 * An agent whose `override_lambda` is written in one of several ways, beside a template that refers to a
 * bucket or not, and the values that Terraform plans for it before and after it is applied.
 */
const agentOf = () => {
  const ARN = "arn:aws:lambda:ap-northeast-1:123456789012:function:parser";
  const OTHER = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/p";
  // Terraform leaves out a key whose value it does not know yet.
  const WAYS: Readonly<Record<string, readonly [before: JsonObject, after: JsonObject]>> = {
    null: [{ override_lambda: null }, { override_lambda: null }],
    [`"${ARN}"`]: [{ override_lambda: ARN }, { override_lambda: ARN }],
    "aws_lambda_function.parser.arn": [{}, { override_lambda: ARN }],
    "var.fn": [{ override_lambda: ARN }, { override_lambda: ARN }],
    "local.fn": [{ override_lambda: ARN }, { override_lambda: ARN }],
    "aws_ssm_parameter.p.arn": [{}, { override_lambda: OTHER }],
  };
  return fc
    .record({ override: fc.constantFrom(...Object.keys(WAYS)), hasBucket: fc.boolean() })
    .map(({ override, hasBucket }) => {
      const template = hasBucket ? "See ${aws_s3_bucket.prompts.id}" : "x";
      const text = `variable "fn" {
}
locals {
  fn = "${ARN}"
}
resource "aws_lambda_function" "parser" {
  function_name = "parser"
}
resource "aws_ssm_parameter" "p" {
}
resource "aws_s3_bucket" "prompts" {
}
resource "aws_bedrockagent_agent" "a" {
  prompt_override_configuration = [{
    override_lambda = ${override}
    prompt_configurations = [{ base_prompt_template = "${template}" }]
  }]
}
`;
      const [before, after] = must(WAYS[override]);
      const plan = (own: JsonObject, configuration: JsonObject, planOnly: boolean) =>
        planOf({
          modules: { "": text },
          variables: { fn: ARN },
          planOnly,
          values: {
            "aws_bedrockagent_agent.a": {
              prompt_override_configuration: [{ ...own, prompt_configurations: [configuration] }],
            },
          },
        });
      return {
        override,
        before: (planOnly: boolean) =>
          plan(before, hasBucket ? {} : { base_prompt_template: "x" }, planOnly),
        after: (planOnly: boolean) =>
          applied(plan(after, { base_prompt_template: hasBucket ? "See prompts" : "x" }, planOnly)),
      };
    });
};

describe("the diagram of an app", () => {
  it("INV-1: is the same bytes for every order of the plan's JSON and of the .tf files", () => {
    fc.assert(
      fc.property(
        appOf(),
        styleOf({ reversed: false }),
        fc.array(fc.nat(), { minLength: 1, maxLength: 9 }),
        (app, style, seeds) => {
          const input = inputOf(app, style);
          const model = generate([input]).model;
          const plan = shuffled(input.plan, permutation(seeds));
          expect(generate([{ ...input, plan }]).model).toBe(model);
          expect(modelOf(app, { ...style, reversed: true })).toBe(model);
        },
      ),
    );
  });

  it("INV-2 INV-9 INV-12: has a box for each resource and the relations of its facts, however they are written", () => {
    fc.assert(
      fc.property(appOf(), styleOf(), (app, style) => {
        const { model, warnings } = generate([inputOf(app, style)]);
        expect(arrowsOf(model)).toEqual(expectedArrows(app));
        expect(namesOf(model)).toEqual(resourceNames(app));
        expect(warnings).toEqual([]);
      }),
    );
  });

  it("INV-3: has a distinct id for each resource, or names the two that would share one", () => {
    const part = fc.constantFrom("a", "b", "a_b", "a-b", "aB", "b_c", "queue", "sqs_queue");
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.record({ module: fc.option(part), name: part }), {
          minLength: 1,
          maxLength: 6,
          selector: ({ module, name }) => `${module}/${name}`,
        }),
        (queues) => {
          const modules: Record<string, string> = { "": "" };
          for (const { module, name } of queues) {
            const path = module ?? "";
            if (path !== "" && modules[path] === undefined)
              modules[""] += `module "${path}" {\n  source = "./${path}"\n}\n`;
            modules[path] = `${modules[path] ?? ""}resource "aws_sqs_queue" "${name}" {\n}\n`;
          }
          // What the id is made of: the words of the path, whatever is between them.
          const wordsOf = ({ module, name }: (typeof queues)[number]) =>
            [module ?? "", "sqs_queue", name]
              .join("_")
              .split(/[^A-Za-z0-9]+/)
              .filter((word) => word !== "")
              .map((word, index) => (index === 0 ? word : word[0]?.toUpperCase() + word.slice(1)))
              .join("");
          const isDistinct = new Set(queues.map(wordsOf)).size === queues.length;
          if (!isDistinct) {
            expect(() => generate([planOf({ modules })])).toThrow(InputError);
            return;
          }
          const ids = elementsOf(generate([planOf({ modules })]).model).map(({ id }) => id);
          expect(new Set(ids).size).toBe(queues.length);
        },
      ),
    );
  });

  it("INV-4 INV-5: holds no account id of a name, and evidence for each relation from a block of the plan", () => {
    const part = fc.constantFrom("123456789012", "a1234_56789012", "x", "0123456789012345");
    fc.assert(
      fc.property(appOf(), styleOf(), part, part, (app, style, before, after) => {
        const renamed = (name: string) => `n${before}_${after}_${name}`;
        const input = inputOf(
          {
            ...app,
            resources: app.resources.map((each) => ({ ...each, name: renamed(each.name) })),
            links: app.links.map((each) => ({
              ...each,
              from: renamed(each.from),
              to: renamed(each.to),
            })),
          },
          style,
        );
        const { model } = generate([input]);
        expect(arrowsOf(model)).toEqual(expectedArrows(app));
        const addresses = addressesIn(input.plan).map((each) => maskAccountIds(each));
        for (const { evidence } of relationsOf(model)) {
          expect(evidence).not.toEqual([]);
          for (const each of evidence)
            expect(addresses).toContain(each.slice(0, each.indexOf(": ")));
        }
      }),
    );
  });

  it("INV-6: holds no value of the plan or of the configuration", () => {
    const SECRET = "zQ7secret";
    fc.assert(
      fc.property(appOf(), styleOf(), (app, style) => {
        const modules: Record<string, string> = { ...render(app, style) };
        for (const [path, text] of Object.entries(modules))
          modules[path] = text
            .replaceAll('function_name = "', `description = "${SECRET}"\n  function_name = "`)
            .replaceAll(
              "variables = {",
              `variables = {\n    PASSWORD = "${SECRET}"\n    H = var.hidden`,
            )
            .concat(`variable "hidden" {\n  default = "${SECRET}"\n}\n`)
            .concat(`locals {\n  token = "${SECRET}"\n}\n`)
            .concat(
              `resource "aws_secretsmanager_secret" "${path}r9" {\n  name = "${SECRET}"\n}\n` +
                `resource "aws_secretsmanager_secret_version" "${path}r9" {\n` +
                `  secret_id = aws_secretsmanager_secret.${path}r9.id\n  secret_string = local.token\n}\n`,
            )
            .concat(
              `data "aws_secretsmanager_secret_version" "${path}r9" {\n  secret_id = var.hidden\n}\n` +
                `resource "aws_rds_cluster" "${path}r9" {\n  master_username = var.hidden\n` +
                `  master_password = data.aws_secretsmanager_secret_version.${path}r9.secret_string\n}\n`,
            )
            .concat(
              `ephemeral "aws_secretsmanager_secret_version" "${path}r7" {\n  secret_id = var.hidden\n}\n` +
                `resource "aws_rds_cluster" "${path}r7" {\n` +
                `  master_password_wo = ephemeral.aws_secretsmanager_secret_version.${path}r7.secret_string\n}\n`,
            )
            .concat(
              `resource "aws_lambda_function" "${path}r8" {\n  role = aws_iam_role.${path}r8.arn\n}\n` +
                `resource "aws_iam_role" "${path}r8" {\n}\n` +
                `resource "aws_iam_role_policy" "${path}r8" {\n  role = aws_iam_role.${path}r8.id\n` +
                '  policy = jsonencode({ Statement = [{ Action = "s3:GetObject", ' +
                'Resource = [var.hidden, "arn:aws:s3:::${var.hidden}/*", local.token] }] })\n}\n',
            );
        const result = generate([applied(planOf({ modules, variables: { hidden: SECRET } }))]);
        expect(JSON.stringify(result)).not.toContain(SECRET);
        expect(result.unlisted.join("\n")).toContain("a resource for s3:GetObject is in no plan");
      }),
    );
  });

  it("INV-7: is the same bytes before and after the plan is applied, with and without the .tf files", () => {
    fc.assert(
      fc.property(appOf(), styleOf(), fc.boolean(), (app, style, planOnly) => {
        const input = inputOf(app, style, { planOnly });
        expect(generate([applied(input)])).toEqual(generate([input]));
      }),
    );
  });

  it("INV-7: is the same before and after an agent is applied, however its function is written", () => {
    fc.assert(
      fc.property(agentOf(), fc.boolean(), ({ before, after }, planOnly) => {
        expect(generate([after(planOnly)])).toEqual(generate([before(planOnly)]));
      }),
    );
  });

  it("INV-8: is the same bytes for any number of instances, and holds none of their keys", () => {
    const key = fc.stringMatching(/^zz[a-z ]{0,6}$/);
    fc.assert(
      fc.property(
        appOf(),
        styleOf({ repeats: ["for_each"] }),
        fc.uniqueArray(key, { maxLength: 3 }),
        (app, style, more) => {
          const modules = render(app, style);
          const wider = Object.fromEntries(
            Object.entries(modules).map(([path, text]) => [
              path,
              text.replaceAll('toset(["x", "y"])', `toset(${JSON.stringify(["x", "y", ...more])})`),
            ]),
          );
          const { model } = generate([planOf({ modules: wider })]);
          expect(model).toBe(generate([planOf({ modules })]).model);
          for (const each of more) expect(model).not.toContain(`${each}'`);
        },
      ),
    );
  });

  it("INV-10: keeps a setting in the box of what it belongs to, in whatever module it is", () => {
    const setting = fc.constantFrom(
      ["aws_s3_bucket_versioning", "bucket", "id"],
      ["aws_s3_bucket_policy", "bucket", "bucket"],
      ["aws_s3_object", "bucket", "arn"],
    );
    fc.assert(
      fc.property(
        fc.array(fc.tuple(setting, fc.boolean(), fc.boolean()), { minLength: 1, maxLength: 4 }),
        (settings) => {
          let root = 'resource "aws_s3_bucket" "b" {\n}\nresource "aws_s3_bucket" "c" {\n}\n';
          let inner = 'variable "b" {\n}\nvariable "c" {\n}\n';
          for (const [index, [[type, attribute, name], isInner, isB]] of settings.entries()) {
            const bucket = isB ? "b" : "c";
            const owner = isInner ? `var.${bucket}.${name}` : `aws_s3_bucket.${bucket}.${name}`;
            const block = `resource "${type}" "s${index}" {\n  ${attribute} = ${owner}\n}\n`;
            if (isInner) inner += block;
            else root += block;
          }
          root +=
            'module "m" {\n  source = "./m"\n  b = aws_s3_bucket.b\n  c = aws_s3_bucket.c\n}\n';
          const elements = elementsOf(
            generate([planOf({ modules: { "": root, m: inner } })]).model,
          );
          expect(elements.map(({ address }) => address)).toEqual([
            "aws_s3_bucket.b",
            "aws_s3_bucket.c",
          ]);
          for (const [index, bucket] of [true, false].entries())
            expect(elements[index]?.types).toEqual(
              [
                "aws_s3_bucket",
                ...new Set(settings.filter(([, , isB]) => isB === bucket).map(([[type]]) => type)),
              ].sort(),
            );
        },
      ),
    );
  });

  it("INV-33: has a part in the box of its one parent, and else in its own, which uses what may be the parent", () => {
    /** File systems and their parts, each part with how it names its parent, which is of the row before. */
    const FILE_SYSTEMS: readonly {
      readonly fs: string;
      readonly parts: readonly (readonly [type: string, body: (id: string) => string])[];
    }[] = [
      {
        fs: "aws_fsx_ontap_file_system",
        parts: [
          ["aws_fsx_ontap_storage_virtual_machine", (id) => `file_system_id = ${id}`],
          ["aws_fsx_ontap_volume", (id) => `storage_virtual_machine_id = ${id}`],
          [
            "aws_fsx_s3_access_point_attachment",
            (id) => `ontap_configuration {\n    volume_id = ${id}\n  }`,
          ],
        ],
      },
      {
        fs: "aws_fsx_lustre_file_system",
        parts: [["aws_fsx_data_repository_association", (id) => `file_system_id = ${id}`]],
      },
    ];
    const part = fc.record({
      parents: fc.uniqueArray(fc.nat(2), { maxLength: 2 }),
      isInner: fc.boolean(),
      count: fc.integer({ min: 0, max: 2 }),
    });
    const drawnParts = fc
      .constantFrom(...FILE_SYSTEMS)
      .chain(({ fs, parts }) =>
        fc
          .tuple(...parts.map(() => fc.array(part, { minLength: 1, maxLength: 3 })))
          .map((rows) => ({ fs, parts, rows })),
      );
    /** An id that is one of those, or one that no plan has. */
    const oneOf = ([first, second]: readonly string[]) =>
      first === undefined
        ? '"elsewhere"'
        : second === undefined
          ? first
          : `var.first ? ${first} : ${second}`;
    fc.assert(
      fc.property(drawnParts, ({ fs, parts, rows }) => {
        let above = ["a", "b"].map((name) => ({ id: `${fs}.${name}.id`, box: `${fs}.${name}` }));
        let root = `variable "first" {\n}\nresource "${fs}" "a" {\n}\nresource "${fs}" "b" {\n}\n`;
        let inner = 'variable "first" {\n}\n';
        let passed = "  first = var.first\n";
        const boxes = new Map(above.map(({ box }) => [box, new Set([fs])]));
        const relations: string[] = [];
        for (const [row, [type, body]] of parts.entries())
          above = must(rows[row]).map(({ parents, isInner, count }, index) => {
            const name = `p${row}${index}`;
            const named = [...new Set(parents.map((each) => each % above.length))].map((each) =>
              must(above[each]),
            );
            const ids = named.map(({ id }, each) => {
              if (!isInner) return id;
              inner += `variable "${name}_${each}" {\n}\n`;
              passed += `  ${name}_${each} = ${id}\n`;
              return `var.${name}_${each}`;
            });
            const repeat = count === 0 ? "" : `  count = ${count}\n`;
            const block = `resource "${type}" "${name}" {\n${repeat}  ${body(oneOf(ids))}\n}\n`;
            const own = `${type}.${name}${count === 0 ? "" : "[0]"}.id`;
            if (isInner) inner += `${block}output "${name}" {\n  value = ${own}\n}\n`;
            else root += block;
            const id = isInner ? `module.m.${name}` : own;

            const [parent, ...others] = new Set(named.map(({ box }) => box));
            if (parent !== undefined && others.length === 0) {
              boxes.get(parent)?.add(type);
              return { id, box: parent };
            }
            const box = `${isInner ? "module.m." : ""}${type}.${name}`;
            boxes.set(box, new Set([type]));
            if (parent !== undefined)
              for (const each of [parent, ...others]) relations.push(`${box} uses ${each} medium`);
            return { id, box };
          });
        root += `module "m" {\n  source = "./m"\n${passed}}\n`;
        const { model, warnings } = generate([planOf({ modules: { "": root, m: inner } })]);
        const elements = elementsOf(model);
        expect(new Map(elements.map(({ address, types }) => [address, new Set(types)]))).toEqual(
          boxes,
        );
        const addressOf = new Map(elements.map(({ id, address }) => [id, address]));
        expect(
          relationsOf(model)
            .map(({ from, kind, to, confidence }) =>
              [addressOf.get(from), kind, addressOf.get(to), confidence].join(" "),
            )
            .sort(),
        ).toEqual(relations.sort());
        expect(warnings).toEqual([]);
      }),
    );
  });

  it("INV-33: has OpenZFS volumes nested to any depth, their access points and snapshots, in the box where their parents end", () => {
    const FS = "aws_fsx_openzfs_file_system";
    const VOLUME = "aws_fsx_openzfs_volume";
    const POINT = "aws_fsx_s3_access_point_attachment";
    const SNAPSHOT = "aws_fsx_openzfs_snapshot";
    const parent = fc.oneof(
      fc.constantFrom("a", "b", "none"),
      // One of the volumes before it, or else of no plan.
      fc.nat({ max: 5 }),
    );
    const volume = fc.record({
      parents: fc.tuple(parent, parent),
      hasPoint: fc.boolean(),
      hasSnapshot: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.array(volume, { minLength: 1, maxLength: 6 }), (volumes) => {
        const boxes: string[] = [];
        const uses: string[] = [];
        const types = new Map([`${FS}.a`, `${FS}.b`].map((box) => [box, new Set([FS])]));
        let source = `variable "first" {\n}\nresource "${FS}" "a" {\n}\nresource "${FS}" "b" {\n}\n`;
        for (const [index, { parents, hasPoint, hasSnapshot }] of volumes.entries()) {
          const named = parents.map((each) => {
            if (each === "a" || each === "b")
              return { id: `${FS}.${each}.root_volume_id`, box: `${FS}.${each}` };
            const box = typeof each === "number" && each < index ? boxes[each] : undefined;
            return box === undefined ? { id: '"fsvol-0"' } : { id: `${VOLUME}.v${each}.id`, box };
          });
          const [id, other = id] = [...new Set(named.map((each) => each.id))];
          const owners = new Set(named.flatMap(({ box }) => (box === undefined ? [] : [box])));
          const own = `${VOLUME}.v${index}`;
          const [only = own] = owners;
          const box = owners.size === 1 ? only : own;
          if (box === own) {
            types.set(own, new Set());
            uses.push(...[...owners].map((owner) => `${own} uses ${owner} medium`));
          }
          boxes.push(box);
          types.get(box)?.add(VOLUME);
          source += `resource "${VOLUME}" "v${index}" {\n  parent_volume_id = ${id === other ? id : `var.first ? ${id} : ${other}`}\n}\n`;
          if (hasPoint) {
            types.get(box)?.add(POINT);
            source += `resource "${POINT}" "p${index}" {\n  openzfs_configuration {\n    volume_id = ${own}.id\n  }\n}\n`;
          }
          if (hasSnapshot) {
            types.get(box)?.add(SNAPSHOT);
            source += `resource "${SNAPSHOT}" "s${index}" {\n  volume_id = ${own}.id\n}\n`;
          }
        }
        const { model, warnings } = generate([planOf({ modules: { "": source } })]);
        const elements = elementsOf(model);
        expect(
          elements.map(({ address, types: each }) => `${address}: ${each.join(", ")}`).sort(),
        ).toEqual(
          [...types].map(([address, each]) => `${address}: ${[...each].sort().join(", ")}`).sort(),
        );
        const addressOf = new Map(elements.map(({ id, address }) => [id, address]));
        expect(
          relationsOf(model)
            .map(({ from, kind, to, confidence }) =>
              [addressOf.get(from), kind, addressOf.get(to), confidence].join(" "),
            )
            .sort(),
        ).toEqual(uses.sort());
        expect(warnings).toEqual([]);
      }),
    );
  });

  it("INV-11: draws a frame around the boxes of each module call with two or more, and each box once", () => {
    fc.assert(
      fc.property(appOf(9), styleOf(), (app, style) => {
        const model = modelOf(app, style);
        const from = model.indexOf("  view index");
        const index = model
          .slice(from, model.indexOf("\n  }", from))
          .replaceAll(/^ +rank \w+ \{[^}]*\}\n/gm, "");
        const moduleOf = (id: string) => /^([ab])[A-Z]/.exec(id)?.[1] ?? "";
        const boxes = elementsOf(model)
          .filter(({ kind }) => kind !== "key")
          .map(({ id }) => id);
        const framed = ["a", "b"].filter((module) => {
          const inModule = boxes.filter((id) => moduleOf(id) === module);
          // One around all that the view draws would say nothing.
          return inModule.length > 1 && inModule.length < boxes.length;
        });
        const frames: string[] = [];
        const drawn: string[] = [];
        for (const line of index.split("\n")) {
          const group = /^ +group '(.*)' \{$/.exec(line);
          if (group !== null) frames.push(group[1] as string);
          else if (line.trim() === "}") frames.pop();
          const id = /^ +terraform\.(\w+),?$/.exec(line)?.[1];
          if (id === undefined) continue;
          drawn.push(id);
          const module = moduleOf(id);
          expect(frames).toEqual(["terraform", ...(framed.includes(module) ? [module] : [])]);
        }
        expect(drawn.sort()).toEqual(framed.length > 0 ? boxes.sort() : []);
      }),
    );
  });

  it("INV-13: split into two root modules has the same relations through terraform_remote_state", () => {
    fc.assert(
      fc.property(appOf(), styleOf({ modules: [""] }), fc.boolean(), (app, style, isOutside) => {
        // The keys, tables and secrets are the other root's; nothing there refers back.
        const isBase = (name: string) =>
          ["aws_kms_key", "aws_dynamodb_table", "aws_secretsmanager_secret"].includes(
            typeOf(app, name),
          ) && !app.links.some(({ from }) => from === name);
        const baseNames = app.resources.map(({ name }) => name).filter(isBase);
        const all = render(app, { ...style, repeats: ["none"] })[""] as string;
        const blocks = all.split(/\n\n(?=resource|data|locals)/);
        const baseBlocks = blocks.filter((block) =>
          baseNames.some((name) =>
            new RegExp(
              `^resource "aws_(?:kms_key|dynamodb_table|secretsmanager_secret)" "${name}" `,
            ).test(block),
          ),
        );
        const outputs = baseNames.map(
          (name) => `output "${name}" {\n  value = ${typeOf(app, name)}.${name}\n}\n`,
        );
        const base = [...baseBlocks, ...outputs].join("\n\n");
        const rest = blocks
          .filter((block) => !baseBlocks.includes(block))
          .join("\n\n")
          .replaceAll(
            /aws_(?:kms_key|dynamodb_table|secretsmanager_secret)\.(r\d+)/g,
            (whole, name: string) =>
              baseNames.includes(name) ? `data.terraform_remote_state.base.outputs.${name}` : whole,
          )
          .concat(
            '\n\ndata "terraform_remote_state" "base" {\n  backend = "local"\n  config = { path = "x" }\n}\n',
          );
        const { model } = generate([
          planOf({ modules: { "": rest }, root: "app" }),
          ...(isOutside ? [] : [planOf({ modules: { "": base }, root: "base" })]),
        ]);
        const expected = expectedArrows(app).filter(
          (arrow) => !isOutside || !baseNames.some((name) => arrow.endsWith(` ${name}`)),
        );
        expect(arrowsOf(model)).toEqual(expected);
        for (const { id } of elementsOf(model))
          expect(model).toContain(`${baseNames.includes(nameOf(id)) ? "base" : "app"}.${id}`);
        expect(namesOf(model)).toEqual(
          resourceNames(app).filter((name) => !isOutside || !baseNames.includes(name)),
        );
      }),
    );
  });

  it("INV-14: of several environments has what any of them has, and places in each what it has", () => {
    fc.assert(
      fc.property(
        appOf(),
        styleOf({ modules: [""], locals: [false] }),
        fc.uniqueArray(fc.nat({ max: 5 }), { maxLength: 4 }),
        (app, style, missing) => {
          const absent = missing.map((index) => `r${index}`);
          const part: App = {
            resources: app.resources.filter(({ name }) => !absent.includes(name)),
            links: app.links.filter(
              ({ from, to }) => !absent.includes(from) && !absent.includes(to),
            ),
          };
          const { model } = generate([
            inputOf(part, PLAIN, { environment: "staging" }),
            inputOf(app, style, { environment: "prod" }),
          ]);
          const whole = modelOf(app, style);
          expect(arrowsOf(model)).toEqual(arrowsOf(whole));
          expect(elementsOf(model)).toEqual(elementsOf(whole));
          const placed = (environment: string) => {
            const from = model.indexOf(`\n  ${environment} = environment`);
            const block = model.slice(from, model.indexOf("\n  }", from));
            return [...block.matchAll(/instanceOf terraform\.(\w+)/g)]
              .map(([, id]) => nameOf(id as string))
              .sort();
          };
          expect(placed("prod")).toEqual(resourceNames(app));
          expect(placed("staging")).toEqual(resourceNames(part));
        },
      ),
    );
  });

  it("INV-15: from the plan alone has every box, and no relation of confidence high that the .tf files deny", () => {
    fc.assert(
      fc.property(appOf(), styleOf(), (app, style) => {
        const alone = modelOf(app, style, { planOnly: true });
        const full = relationsOf(modelOf(app, style));
        expect(elementsOf(alone).map(({ id }) => id)).toEqual(
          elementsOf(modelOf(app, style)).map(({ id }) => id),
        );
        // What polls a queue needs its .tf file to be known as the poller, and is then the trigger.
        const isPoller = ({ from, to }: TestRelation) =>
          full.some((each) => each.from === to && each.to === from && each.kind === "trigger");
        for (const relation of relationsOf(alone).filter(({ confidence }) => confidence === "high"))
          if (!isPoller(relation))
            expect(full.map(({ from, to }) => [from, to])).toContainEqual([
              relation.from,
              relation.to,
            ]);
      }),
    );
  });

  it("INV-15: from the plan alone has less sure relations, or a warning, for what it names without the key", () => {
    fc.assert(
      fc.property(appOf(), styleOf(), (app, style) => {
        const { model, warnings } = generate([inputOf(app, style, { planOnly: true })]);
        const told = relationsOf(model).map(
          ({ from, kind, to, confidence }) => `${nameOf(from)} ${kind} ${nameOf(to)} ${confidence}`,
        );
        for (const { from, to } of app.links.filter(({ how }) => how === "parse"))
          if (!told.includes(`${from} invoke ${to} medium`))
            expect(warnings).toContainEqual(
              expect.stringMatching(
                new RegExp(
                  `aws_bedrockagent_agent\\.${from}: prompt_override_configuration refers`,
                ),
              ),
            );
      }),
    );
  });

  it("INV-15: from the plan alone has the function of an agent less surely, or asks for the .tf files", () => {
    fc.assert(
      fc.property(agentOf(), ({ override, before }) => {
        const invokes = (model: string) =>
          relationsOf(model).filter(({ kind }) => kind === "invoke");
        const full = invokes(generate([before(false)]).model);
        const { model, warnings } = generate([before(true)]);
        const alone = invokes(model);
        expect(alone.map(({ confidence }) => confidence)).toEqual(alone.map(() => "medium"));
        if (full.length > 0 && alone.length === 0)
          expect(warnings).toEqual([expect.stringContaining("with --source.")]);
        if (override === "null") expect(warnings).toEqual([]);
      }),
    );
  });

  it("INV-16: reads no .tf file of a module whose blocks are not those of the plan", () => {
    fc.assert(
      fc.property(appOf(), styleOf({ modules: [""] }), fc.boolean(), (app, style, isMore) => {
        const input = inputOf(app, style);
        const text = render(app, style)[""] as string;
        const lie = text.replaceAll(/use_(\d+) = .*/g, 'use_$1 = "arn:aws:sqs:::other"');
        const stale = isMore
          ? `${lie}resource "aws_sqs_queue" "later" {\n}\n`
          : lie.replace(/resource "\w+" "r0" \{/, 'resource "aws_sqs_queue" "former" {');
        const { model, warnings } = generate([
          { ...input, sources: new Map([["", [{ name: "main.tf", text: stale }]]]) },
        ]);
        expect(model).toBe(modelOf(app, style, { planOnly: true }));
        expect(warnings.join("\n")).toContain("the .tf files do not match the plan");
      }),
    );
  });
});
