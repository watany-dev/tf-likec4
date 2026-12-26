import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { foldShared } from "../src/core/fold.js";
import type { ResourcePath } from "../src/core/ir.js";
import { FOLD_MUTANTS, foldViolations } from "./fold-contract.js";
import type { Setting } from "./fold-contract.js";

/** Settings `s0`… and boxes `b0`…, and which of them use each setting. */
const settingsArb: fc.Arbitrary<readonly Setting[]> = fc
  .integer({ min: 1, max: 7 })
  .chain((count) => {
    const settings = Array.from({ length: count }, (_, i) => `s${i}`);
    return fc.tuple(
      ...settings.map((name) =>
        fc.record({
          name: fc.constant(name),
          users: fc
            .uniqueArray(fc.tuple(fc.constantFrom("b0", "b1", ...settings), fc.boolean()), {
              maxLength: 3,
              selector: ([user]) => user,
            })
            .map((users) => users.filter(([user]) => user !== name)),
          stays: fc.integer({ min: 0, max: 9 }).map((n) => n === 0),
        }),
      ),
    );
  });

describe("foldShared", () => {
  it("INV-17: folds a setting into the box of its only user, all that can and no other, in any order", () => {
    fc.assert(
      fc.property(settingsArb, (settings) => {
        expect(foldViolations(foldShared, settings)).toEqual([]);
        expect(foldViolations(foldShared, [...settings].reverse())).toEqual([]);
      }),
    );
  });
  it.each(Object.keys(FOLD_MUTANTS))("the contract finds a fold that %s", (name) => {
    const fold = FOLD_MUTANTS[name] as typeof foldShared;
    const { failed } = fc.check(
      fc.property(settingsArb, (settings) => foldViolations(fold, settings).length === 0),
      { numRuns: 2000, seed: 1 },
    );
    expect(failed).toBe(true);
  });
  it("keeps the last by path of settings that only use each other", () => {
    const path = (name: string) => name as ResourcePath;
    const users = (name: string) => new Map([[path(name), true]]);
    expect(
      foldShared([
        { path: path("b"), users: users("a"), stays: false },
        { path: path("a"), users: users("b"), stays: false },
      ]),
    ).toEqual(new Map([[path("a"), path("b")]]));
  });
});
