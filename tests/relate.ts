import { DEFAULT_CONFIG } from "../src/core/config.js";
import type { Config } from "../src/core/config.js";
import { generate } from "./output-contract.js";
import { planOf, relationsOf } from "./plans.js";
import type { TestPlan } from "./plans.js";

export interface Told {
  /** Each relation as `<from> <kind> <to> (<via>, <confidence>)`. */
  readonly relations: readonly string[];
  readonly evidence: readonly (readonly string[])[];
  readonly warnings: readonly string[];
  readonly unlisted: readonly string[];
  readonly model: string;
}

/** What the generator tells of a configuration, or of several plans together. */
export function tell(
  given: string | TestPlan | readonly TestPlan[],
  config: Partial<Config> = {},
): Told {
  const plans = Array.isArray(given)
    ? (given as readonly TestPlan[])
    : [given as string | TestPlan];
  const { model, warnings, unlisted } = generate(plans.map(planOf), {
    ...DEFAULT_CONFIG,
    minConfidence: "low",
    ...config,
  });
  const relations = relationsOf(model);
  return {
    relations: relations.map(
      ({ from, kind, to, via, confidence }) => `${from} ${kind} ${to} (${via}, ${confidence})`,
    ),
    evidence: relations.map(({ evidence }) => evidence),
    warnings,
    unlisted,
    model,
  };
}

/** `aws_<type>` blocks with the names, and no more arguments than a name. */
export const resources = (blocks: Readonly<Record<string, string>>): string =>
  Object.entries(blocks)
    .map(([address, body]) => {
      const [type, name] = address.split(".");
      return `resource "aws_${type}" "${name}" {\n${body}\n}\n`;
    })
    .join("");
