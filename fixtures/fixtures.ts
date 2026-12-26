import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** A plan of a fixture, with paths relative to its directory. */
export interface FixturePlan {
  /** The directory of the root module. */
  readonly dir: string;
  readonly plan: string;
  readonly variables: Readonly<Record<string, string>>;
}

const SINGLE: readonly FixturePlan[] = [{ dir: ".", plan: "plan.json", variables: {} }];

/** Fixtures with more than the plan of one root module, as their config files name them. */
const PLANS: Readonly<Record<string, readonly FixturePlan[]>> = {
  "multi-root": ["prod", "staging"].flatMap((environment) =>
    ["app", "network"].map((dir) => ({
      dir,
      plan: `plans/${environment}/${dir}.json`,
      variables: { environment },
    })),
  ),
};

/** Every `fixtures/<name>`, sorted. */
export const FIXTURE_NAMES = readdirSync("fixtures", { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => name)
  .sort();

export const fixtureDir = (name: string) => join("fixtures", name);

export const plansOf = (name: string): readonly FixturePlan[] => PLANS[name] ?? SINGLE;

export const hasConfig = (name: string) =>
  existsSync(join(fixtureDir(name), "tf-likec4.config.ts"));
