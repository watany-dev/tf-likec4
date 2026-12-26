import { fixtureDir } from "../fixtures/fixtures.js";
import { loadConfig } from "../src/cli/load-config.js";
import { loadPlan } from "../src/cli/load.js";
import type { Config, PlanInput } from "../src/core/index.js";

/** What `gen` reads in the directory of a fixture. */
export async function inputsOf(
  name: string,
): Promise<{ readonly inputs: readonly PlanInput[]; readonly config: Config }> {
  const dir = fixtureDir(name);
  const config = await loadConfig(dir, undefined);
  const plans =
    config.plans.length === 0
      ? [{ name: undefined, plan: "plan.json", source: undefined }]
      : config.plans;
  const inputs = plans.map(({ name: plan, plan: file, source }) =>
    loadPlan(dir, {
      environment: plan?.environment,
      root: plan?.root ?? "terraform",
      plan: file,
      source,
    }),
  );
  return { inputs, config };
}
