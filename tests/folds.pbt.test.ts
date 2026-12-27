import fc from "fast-check";
import { LikeC4 } from "likec4";
import { describe, expect, it } from "vite-plus/test";
import { compare } from "../src/core/compare.js";
import { diffModels } from "../src/core/model-diff.js";
import type { VpcPlace } from "../src/core/placement.js";
import type { ElementKind } from "../src/core/registry.js";
import { edge, emitText, pathIn, rootWith } from "./diagrams.js";
import { drawnViews } from "./likec4-rows.js";

/** LikeC4 reads two models for each run. */
const RUNS_DIVISOR = 4;

const KINDS: readonly ElementKind[] = ["function", "queue", "bucket", "alarm", "key"];
/** The kinds that leave the default views. */
const APART: readonly string[] = ["alarm", "key"];

const boxOf = fc.record({
  calls: fc.array(fc.constantFrom("a", "b", "a-b"), { maxLength: 3 }),
  kind: fc.constantFrom(...KINDS),
  inVpc: fc.constantFrom(undefined, "private" as const, "public" as const),
});
const appOf = fc.record({
  roots: fc.array(fc.array(boxOf, { minLength: 1, maxLength: 9 }), { minLength: 1, maxLength: 2 }),
  edges: fc.array(fc.tuple(fc.nat(), fc.nat()), { maxLength: 14 }),
});

const lastOf = (id: string) => id.slice(id.lastIndexOf(".") + 1);

/** The views as LikeC4 draws them. */
async function drawn(text: string) {
  const likec4 = await LikeC4.fromSource(text);
  try {
    const model = await likec4.computedModel();
    return {
      errors: likec4.getErrors(),
      views: await drawnViews(likec4),
      nodes: [...model.views()].map((view) => ({
        of: view.viewOf?.id as string | undefined,
        id: String(view.id),
        nodes: [...view.nodes()].flatMap(({ element }) =>
          element === null
            ? []
            : [{ id: String(element.id), kind: element.kind, opens: element.defaultView?.id }],
        ),
      })),
    };
  } finally {
    await likec4.dispose();
  }
}

describe("module calls as boxes with views of their own", () => {
  it("INV-32: the model and the views apart stay the same, and each box is in one view of a call", async () => {
    await fc.assert(
      fc.asyncProperty(appOf, async ({ roots, edges }) => {
        const names = roots.flatMap((boxes, root) =>
          boxes.map(({ calls }, index) => `r${root}/${[...calls, `x${index}`].join("/")}`),
        );
        const places = new Map(
          roots.flatMap((boxes, root) =>
            boxes.flatMap(({ calls, inVpc }, index) =>
              inVpc === undefined
                ? []
                : [
                    [
                      pathIn(`r${root}`, [...calls, `x${index}`].join("/")),
                      { vpc: pathIn(`r${root}`, "x0"), tier: inVpc } satisfies VpcPlace,
                    ] as const,
                  ],
            ),
          ),
        );
        const text = (foldModules: boolean) =>
          emitText(
            roots.map((boxes, root) =>
              rootWith(
                `r${root}`,
                Object.fromEntries(
                  boxes.map(({ calls, kind }, index) => [[...calls, `x${index}`].join("/"), kind]),
                ),
              ),
            ),
            [
              ...new Set(
                edges
                  .map(([from, to]) => [from % names.length, to % names.length] as const)
                  .filter(([from, to]) => from !== to)
                  .map(([from, to]) => `${names[from]} ${names[to]}`),
              ),
            ].map((each) => edge(...(each.split(" ") as [string, string]))),
            { places, foldModules },
          );
        const [framed, folded] = [text(false), text(true)];
        expect(diffModels(framed, folded)).toMatch(
          /^The (?:diagram does not change|elements and relations stay the same)/,
        );

        const [before, after] = [await drawn(framed), await drawn(folded)];
        expect(after.errors).toEqual([]);
        for (const { id, ranks, expected } of after.views)
          expect([id, ranks]).toEqual([id, expected]);

        const apart = ({ views }: typeof before) =>
          views
            .filter(({ id }) => ["alarms", "encryption"].includes(id))
            .map(({ id, leaves, arrows }) => ({
              id,
              leaves: leaves.map(lastOf).sort(compare),
              arrows: arrows.map((ends) => ends.map(lastOf).join(" ")).sort(compare),
            }));
        expect(apart(after)).toEqual(apart(before));

        const inOne = new Map<string, number>();
        for (const { id: view, of, nodes } of after.nodes) {
          if (["alarms", "encryption"].includes(view)) continue;
          expect(nodes.filter(({ kind }) => APART.includes(kind))).toEqual([]);
          for (const { id, kind, opens } of nodes) {
            if (kind === "module") expect(opens).toBeDefined();
            else if (id.slice(0, id.lastIndexOf(".")) === of)
              inOne.set(id, (inOne.get(id) ?? 0) + 1);
          }
        }
        const boxes = roots.flat().filter(({ kind }) => !APART.includes(kind));
        expect(inOne.size).toBe(boxes.length);
        expect(Math.max(1, ...inOne.values())).toBe(1);
      }),
      { numRuns: Math.ceil((fc.readConfigureGlobal().numRuns ?? 100) / RUNS_DIVISOR) },
    );
  }, 120_000);
});
