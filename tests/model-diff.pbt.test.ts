import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { diffModels, parseConfig } from "../src/core/index.js";
import { appOf, render, styleOf } from "./apps.js";
import type { App } from "./apps.js";
import { generate } from "./output-contract.js";
import { elementsOf, planOf, relationsOf } from "./plans.js";

/** The model of an app, where `describe` gives the elements whose place in it is below its length a text. */
function modelOf(app: App, describe: readonly string[]): string {
  const inputs = [planOf({ modules: render(app) })];
  const { model } = generate(inputs);
  const texts = elementsOf(model).flatMap(({ id }, at) =>
    describe[at] === undefined ? [] : [[`terraform.${id}`, describe[at]]],
  );
  return generate(inputs, parseConfig({ describe: Object.fromEntries(texts) }, "c.ts")).model;
}

/** What the lines of a side say, in order: `+` or `-`, and the id or the ends. */
const saidBy = (diff: string, sign: "+" | "-") =>
  diff
    .split("\n")
    .filter((line) => line.startsWith(`${sign} `))
    .map((line) => line.slice(2));

/** The same lines, as the two models have them. */
function shownIn(model: string): readonly string[] {
  return [
    ...elementsOf(model).map(
      ({ id, kind, title, address, description }) =>
        `terraform.${id}: ${kind} ${JSON.stringify(title)}, ${address}` +
        (address.endsWith(description) ? "" : `, ${JSON.stringify(description)}`),
    ),
    ...relationsOf(model).map(
      ({ from, to, kind, via, confidence }) =>
        `terraform.${from} -> terraform.${to}: ${kind}, ${via}, ${confidence}`,
    ),
  ];
}

describe("diffModels", () => {
  it("INV-31: says each element and relation that only one side has or that differs, and nothing else", () => {
    const texts = fc.array(fc.constantFrom("Orders", 'It\'s \\ "x"', "a, b"), { maxLength: 3 });
    const twice = appOf().map((app) => [app, app] as const);
    fc.assert(
      fc.property(fc.oneof(twice, fc.tuple(appOf(), appOf())), texts, texts, ([one, two], a, b) => {
        const [before, after] = [modelOf(one, a), modelOf(two, b)];
        const [old, now] = [shownIn(before), shownIn(after)];
        const diff = diffModels(before, after);
        expect(saidBy(diff, "-").toSorted()).toEqual(
          old.filter((line) => !now.includes(line)).toSorted(),
        );
        expect(saidBy(diff, "+").toSorted()).toEqual(
          now.filter((line) => !old.includes(line)).toSorted(),
        );
      }),
    );
  });

  it("INV-31: says that nothing changes from a diagram to itself, and that all of it does from an empty text and to one", () => {
    fc.assert(
      fc.property(appOf(), styleOf(), (app, style) => {
        const { model } = generate([planOf({ modules: render(app, style) })]);
        const all = shownIn(model).toSorted();
        expect(diffModels(model, model)).toBe("The diagram does not change.");
        expect(saidBy(diffModels("", model), "+").toSorted()).toEqual(all);
        expect(saidBy(diffModels("", model), "-")).toEqual([]);
        expect(saidBy(diffModels(model, ""), "-").toSorted()).toEqual(all);
      }),
    );
  });
});
