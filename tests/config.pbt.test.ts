import fc from "fast-check";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { FIXTURE_NAMES } from "../fixtures/fixtures.js";
import { CONFIDENCES, parseConfig } from "../src/core/config.js";
import { InputError } from "../src/core/errors.js";
import type { PlanInput } from "../src/core/index.js";
import { appOf, render, styleOf } from "./apps.js";
import { explainViolations } from "./explain-contract.js";
import { inputsOf } from "./fixture-inputs.js";
import { generate } from "./output-contract.js";
import { planOf, relationsOf } from "./plans.js";

const FILE = "tf-likec4.config.ts";
type Inputs = readonly PlanInput[];

const fixtures = new Map<string, Inputs>();
beforeAll(async () => {
  for (const name of FIXTURE_NAMES) fixtures.set(name, (await inputsOf(name)).inputs);
});

/** The plans of one or two root modules. */
const appsArb: fc.Arbitrary<Inputs> = fc
  .array(fc.tuple(appOf(4), styleOf()), { minLength: 1, maxLength: 2 })
  .map((apps) =>
    apps.map(([app, style], i) =>
      planOf({ modules: render(app, style), root: ["web", "data"][i] as string }),
    ),
  );
/** Those, or the plans of a fixture. */
const inputsArb: fc.Arbitrary<Inputs> = fc.oneof(
  fc.constantFrom(...FIXTURE_NAMES).map((name) => fixtures.get(name) as Inputs),
  { weight: 2, arbitrary: appsArb },
);

interface Written {
  /** By `<root>/<address>`, or `<root>` for a root module. */
  readonly ids: ReadonlyMap<string, string>;
}

/** The ids that a model.c4 gives, read without src. */
function writtenIn(model: string): Written {
  const ids = new Map<string, string>();
  let module = "";
  let root = "";
  let element = "";
  for (const line of model.slice(0, model.indexOf("\ndeployment {")).split("\n")) {
    module = /^ {2}(\w+) = module '/.exec(line)?.[1] ?? module;
    element = /^ {4}(\w+) = \w+ '/.exec(line)?.[1] ?? element;
    const at = /^ +(tfRoot|tfAddress) '(.*)'$/.exec(line);
    if (at === null) continue;
    const path = (at[2] as string).replaceAll(/\\(.)/g, "$1");
    if (at[1] === "tfRoot") ids.set((root = path), module);
    else ids.set(`${root}/${path}`, `${module}.${element}`);
  }
  return { ids };
}

/**
 * The lines of the model, sorted, with each id as the path it stands for. Which elements split a wide
 * row (INV-24) depends on their order, which is that of the ids, so those lines are left out.
 */
function byPath(model: string): string {
  const { ids } = writtenIn(model);
  const pathOf = new Map([...ids].map(([path, id]) => [id, path]));
  let module = "";
  return model
    .slice(model.indexOf("\nmodel {"))
    .replaceAll(/^ +rank \w+ \{[^}]*\}\n/gm, "")
    .split("\n")
    .map((line) => {
      module = /^ {2}(\w+) = module '/.exec(line)?.[1] ?? module;
      const own = /^ {4}(\w+) = \w+ '/.exec(line)?.[1];
      const declared = own === undefined ? undefined : pathOf.get(`${module}.${own}`);
      if (declared !== undefined) return line.replace(own as string, `<${declared}>`);
      // A list in a view is in the order of the ids, with a comma after all but the last.
      return line.replace(/,$/, "").replaceAll(/(?<![\w'.-])\w+(?:\.\w+)*(?![\w'-])/g, (words) => {
        const path = pathOf.get(words) ?? pathOf.get(`${module}.${words}`);
        // A deployment node is `<environment>.<region>.<module>`.
        const node = words
          .split(".")
          .map((word) => (pathOf.has(word) ? `<${pathOf.get(word)}>` : word));
        return path === undefined ? node.join(".") : `<${path}>`;
      });
    })
    .sort()
    .join("\n");
}

const failure = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof InputError) return error.message;
    throw error;
  }
  throw new Error("did not fail");
};

/** A rename of some of what the plans have, and the ids that it gives. */
const renamedArb = (inputs: Inputs) => {
  const { ids } = writtenIn(generate(inputs).model);
  const several = new Set(inputs.map(({ root }) => root)).size > 1;
  return fc
    .record({ paths: fc.subarray([...ids.keys()]), dotted: fc.boolean(), short: fc.boolean() })
    .map(({ paths, dotted, short }) => {
      const rename: Record<string, string> = {};
      const expected = new Map(ids);
      const isRoot = (path: string) => !path.includes("/");
      for (const [i, path] of paths.filter(isRoot).entries()) {
        rename[path] = `zMod${i}`;
        expected.set(path, `zMod${i}`);
      }
      for (const [path, id] of ids) {
        if (isRoot(path)) continue;
        const module = expected.get(path.slice(0, path.indexOf("/"))) as string;
        const at = paths.indexOf(path);
        const own = at < 0 ? (id.split(".")[1] as string) : `zEl${at}`;
        expected.set(path, `${module}.${own}`);
        const key = short && !several ? path.slice(path.indexOf("/") + 1) : path;
        if (at >= 0) rename[key] = dotted ? `${module}.${own}` : own;
      }
      return { rename, expected };
    });
};

const textArb = fc
  .array(
    fc.oneof(
      fc.string({ maxLength: 6 }),
      fc.constantFrom(
        "It's",
        "a\\b",
        "x\ny\tz",
        "123456789012",
        "S3",
        "1234567890121",
        "注文",
        "\u0000\u007f",
      ),
    ),
    { minLength: 1, maxLength: 3 },
  )
  .map((parts) => parts.join(" "));

// The spec's rule, written apart from src: runs of 12 digits are masked and control characters are spaces.
const quoted = (text: string) => {
  const shown = text
    .replaceAll(/[0-9]{12}/g, "*".repeat(12))
    // oxlint-disable-next-line no-control-regex -- control characters are what this matches
    .replaceAll(/[\u0000-\u001f\u007f-\u009f]/g, " ");
  return `'${shown.replaceAll(/[\\']/g, "\\$&")}'`;
};
const isShown = (text: string) => quoted(text).slice(1, -1).trim() !== "";

/** The JSON with the keys of every object the other way round. */
const reversed = (json: unknown): unknown =>
  typeof json === "object" && json !== null
    ? Object.fromEntries(
        Object.entries(json)
          .reverse()
          .map(([key, each]) => [key, reversed(each)]),
      )
    : json;

describe("config invariants", () => {
  it("INV-18: rename changes the ids alone, wherever model.c4 has them", () => {
    fc.assert(
      fc.property(
        inputsArb.chain((inputs) => renamedArb(inputs).map((named) => ({ inputs, ...named }))),
        ({ inputs, rename, expected }) => {
          const config = parseConfig({ rename }, FILE);
          const plain = generate(inputs);
          const renamed = generate(inputs, config);
          expect(writtenIn(renamed.model).ids).toEqual(expected);
          expect(byPath(renamed.model)).toBe(byPath(plain.model));
          expect(renamed.warnings).toEqual(plain.warnings);
        },
      ),
    );
  });

  it("INV-27: explain says what model.c4 does after a rename", () => {
    fc.assert(
      fc.property(
        appsArb.chain((inputs) => renamedArb(inputs).map((named) => ({ inputs, ...named }))),
        ({ inputs, rename }) => {
          expect(explainViolations(inputs, parseConfig({ rename }, FILE))).toEqual([]);
        },
      ),
    );
  });

  it("INV-19: title and describe change only the title and the description of what they name", () => {
    const arb = inputsArb.chain((inputs) => {
      const id = fc.constantFrom(...writtenIn(generate(inputs).model).ids.values());
      const texts = fc.dictionary(id, textArb.filter(isShown), { maxKeys: 6 });
      return fc.record({ inputs: fc.constant(inputs), title: texts, describe: texts });
    });
    fc.assert(
      fc.property(arb, ({ inputs, title, describe }) => {
        const { model } = generate(inputs);
        const expected: string[] = [];
        const frames = new Map<string, string>();
        let part = "";
        let module = "";
        let element = "";
        let view = "";
        const lines = model.split("\n");
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i] as string;
          part = /^(\w+) \{$/.exec(line)?.[1] ?? part;
          view = /^ {2}view \w+ of (\w+) \{$/.exec(line)?.[1] ?? view;
          const head = /^( +)(\w+) = (\w+) '(.*)' \{$/.exec(line);
          const frame = /^( +)group '(.*?)(\/.*)?' \{$/.exec(line);
          if (part === "model" && head !== null) {
            const [, indent, id, kind, old] = head as unknown as string[];
            if (kind === "module") {
              module = element = id as string;
              const text = title[module];
              if (text !== undefined) frames.set(`${module} ${old}`, quoted(text).slice(1, -1));
            } else element = `${module}.${id}`;
            const text = title[element];
            expected.push(
              text === undefined ? line : `${indent}${id} = ${kind} ${quoted(text)} {`,
              lines[++i] as string,
            );
            const description = describe[element];
            if (description === undefined) continue;
            if (/^ +description '/.test(lines[i + 1] as string)) i++;
            expected.push(`${indent}  description ${quoted(description)}`);
          } else if (part === "deployment" && head?.[3] === "rootModule") {
            const [, indent, id] = head as unknown as string[];
            const text = title[id as string];
            expected.push(
              text === undefined ? line : `${indent}${id} = rootModule ${quoted(text)} {`,
            );
          } else if (part === "views" && frames.has(`${view} ${frame?.[2]}`)) {
            const [, indent, old, rest = ""] = frame as unknown as string[];
            expected.push(`${indent}group '${frames.get(`${view} ${old}`)}${rest}' {`);
          } else expected.push(line);
        }
        expect(generate(inputs, parseConfig({ title, describe }, FILE)).model.split("\n")).toEqual(
          expected,
        );
      }),
    );
  });

  it("INV-20: relations.minConfidence leaves out the relations below it, and no element", () => {
    fc.assert(
      fc.property(inputsArb, (inputs) => {
        const config = (minConfidence: string) =>
          parseConfig({ relations: { minConfidence } }, FILE);
        const all = generate(inputs, config("low"));
        const { ids } = writtenIn(all.model);
        for (const [rank, minConfidence] of CONFIDENCES.entries()) {
          const some = generate(inputs, config(minConfidence));
          const kept: readonly string[] = CONFIDENCES.slice(rank);
          expect(relationsOf(some.model)).toEqual(
            relationsOf(all.model).filter(({ confidence }) => kept.includes(confidence)),
          );
          expect(writtenIn(some.model).ids).toEqual(ids);
          expect(some.warnings).toEqual(all.warnings);
        }
      }),
    );
  });

  it("INV-21: the order of the config's keys changes neither the output nor an error, and no settings are those of no config", () => {
    const arb = inputsArb.chain((inputs) =>
      renamedArb(inputs).chain(({ rename, expected }) => {
        const id = fc.constantFrom(...expected.values(), "nope.a", "nope");
        const texts = fc.dictionary(id, fc.string({ maxLength: 4 }), { maxKeys: 4 });
        return fc.record({
          inputs: fc.constant(inputs),
          rename: fc
            .dictionary(fc.constantFrom("nope", "aws_x.y"), fc.constantFrom("a", "1"), {
              maxKeys: 1,
            })
            .map((more) => ({ ...rename, ...more })),
          title: texts,
          describe: texts,
          relations: fc.constant({ minConfidence: "low" }),
        });
      }),
    );
    fc.assert(
      fc.property(arb, ({ inputs, ...config }) => {
        const outcome = (value: unknown) => {
          try {
            return generate(inputs, parseConfig(value, FILE)).model;
          } catch (error) {
            if (error instanceof InputError) return error.message;
            throw error;
          }
        };
        expect(outcome(reversed(config))).toBe(outcome(config));
        const empty = { rename: {}, title: {}, describe: {}, relations: {}, plans: {} };
        expect(outcome(empty)).toBe(generate(inputs).model);
      }),
    );
  });

  it("INV-3: a rename to an id that something else has is an error that names both", () => {
    fc.assert(
      fc.property(
        inputsArb.filter((inputs) => writtenIn(generate(inputs).model).ids.size > 2),
        fc.nat(),
        fc.nat(),
        (inputs, a, b) => {
          const all = [...writtenIn(generate(inputs).model).ids];
          const elements = all.filter(([path]) => path.includes("/"));
          const [path, id] = elements[a % elements.length] as [string, string];
          const module = id.split(".")[0] as string;
          const others = elements.filter(
            ([, each]) => each !== id && each.startsWith(`${module}.`),
          );
          fc.pre(others.length > 0);
          const [other, taken] = others[b % others.length] as [string, string];
          const message = failure(() =>
            generate(inputs, parseConfig({ rename: { [path]: taken } }, FILE)),
          );
          const addressOf = (each: string) => each.slice(each.indexOf("/") + 1);
          expect(message).toContain(addressOf(path));
          expect(message).toContain(addressOf(other));
          expect(message).toContain(`both get the LikeC4 id ${taken.split(".")[1]}.`);
        },
      ),
    );
  });
});
