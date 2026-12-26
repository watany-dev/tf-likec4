import { foldShared } from "../src/core/fold.js";
import { FOLD_MUTANTS, foldViolations } from "../tests/fold-contract.js";
import type { Setting } from "../tests/fold-contract.js";

/**
 * Runs foldShared on every way in which shared settings can use each other, up to a size, and checks
 * INV-17 on each. The boxes are two, `b0` and `b1`: a fold only tells one user from several.
 * Then runs folds with a mistake, each of which must break INV-17 for some case.
 */

const BOXES = ["b0", "b1"];

interface Bound {
  readonly settings: number;
  /** Whether a user can be one that may not have the setting, and a setting one that stays a box. */
  readonly withFlags: boolean;
}
const BOUNDS: readonly Bound[] = [
  { settings: 1, withFlags: true },
  { settings: 2, withFlags: true },
  { settings: 3, withFlags: true },
  { settings: 4, withFlags: false },
];

/** Every setting with the name: its users among the others, and its flags. */
function everySetting(name: string, others: readonly string[], withFlags: boolean): Setting[] {
  let users: Setting["users"][] = [[]];
  for (const other of others)
    users = users.flatMap((each) => [
      each,
      [...each, [other, true] as const],
      ...(withFlags ? [[...each, [other, false] as const]] : []),
    ]);
  return (withFlags ? [false, true] : [false]).flatMap((stays) =>
    users.map((each) => ({ name, users: each, stays })),
  );
}

function* everyCase({ settings, withFlags }: Bound): Generator<readonly Setting[]> {
  const names = Array.from({ length: settings }, (_, i) => `s${i}`);
  const choices = names.map((name) =>
    everySetting(name, [...BOXES, ...names.filter((each) => each !== name)], withFlags),
  );
  const chosen: Setting[] = [];
  function* from(at: number): Generator<readonly Setting[]> {
    const setting = choices[at];
    if (setting === undefined) {
      yield chosen;
      return;
    }
    for (const each of setting) {
      chosen[at] = each;
      yield* from(at + 1);
    }
  }
  yield* from(0);
}

let total = 0;
for (const bound of BOUNDS) {
  let cases = 0;
  for (const settings of everyCase(bound)) {
    cases++;
    const violations = foldViolations(foldShared, settings);
    if (violations.length > 0) {
      console.error(`INV-17 is broken for ${JSON.stringify(settings)}:\n${violations.join("\n")}`);
      process.exit(1);
    }
  }
  total += cases;
  console.log(
    `${cases.toLocaleString("en")} cases of ${bound.settings} settings` +
      `${bound.withFlags ? "" : ", each user one that may have it"}: INV-17 holds`,
  );
}

for (const [name, fold] of Object.entries(FOLD_MUTANTS)) {
  let found: readonly Setting[] | undefined;
  for (const bound of BOUNDS) {
    for (const settings of everyCase(bound))
      if (foldViolations(fold, settings).length > 0) {
        found = structuredClone(settings);
        break;
      }
    if (found !== undefined) break;
  }
  if (found === undefined) {
    console.error(`Negative control: no case shows that a fold that ${name} breaks INV-17`);
    process.exit(1);
  }
  console.log(`Negative control: a fold that ${name} breaks INV-17 for ${JSON.stringify(found)}`);
}
console.log(`verify:fold passed on ${total.toLocaleString("en")} cases`);
