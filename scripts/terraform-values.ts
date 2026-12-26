import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "../src/core/ir.js";
import { NAMES } from "../tests/expressions.js";

const FAILED = "!";

/** What Terraform says each expression is, or undefined for one that it cannot evaluate. */
export function terraformValues(
  expressions: readonly string[],
  names = NAMES,
): readonly (Json | undefined)[] {
  const dir = mkdtempSync(join(tmpdir(), "tf-likec4-values-"));
  try {
    const outputs = expressions.map(
      (expression, index) =>
        `output "e${index}" {\n  value = try(jsonencode({\n    v = ${expression}\n  }), "${FAILED}")\n}\n`,
    );
    writeFileSync(join(dir, "main.tf"), `${names}\n${outputs.join("")}`);
    const terraform = (...args: string[]) =>
      execFileSync("terraform", args, { cwd: dir, encoding: "utf8", maxBuffer: 1 << 28 });
    terraform("init", "-input=false", "-no-color");
    terraform("plan", "-input=false", "-no-color", "-lock=false", "-out=values.tfplan");
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plan format
    const plan = JSON.parse(terraform("show", "-json", "values.tfplan")) as {
      readonly planned_values: { readonly outputs: Readonly<Record<string, { value: string }>> };
    };
    return expressions.map((_, index) => {
      const text = plan.planned_values.outputs[`e${index}`]?.value ?? FAILED;
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- made by jsonencode above
      return text === FAILED ? undefined : (JSON.parse(text) as { v: Json }).v;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
