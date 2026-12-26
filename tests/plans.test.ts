import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { FIXTURE_NAMES, fixtureDir, plansOf } from "../fixtures/fixtures.js";
import { jsonOf } from "../src/core/ir.js";
import type { Json } from "../src/core/ir.js";
import { planJson } from "./plans.js";

/** What `mentioned` reads of an expression: its references in any order, or its value. */
function normalized(json: unknown): unknown {
  if (Array.isArray(json)) return json.map(normalized);
  if (typeof json !== "object" || json === null) return json;
  return Object.fromEntries(
    Object.entries(json)
      // The schema version is the provider's, and what depends_on names is no reference.
      .filter(([key]) => !["schema_version", "depends_on", "version_constraint"].includes(key))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, each]) => [
        key,
        key === "references" && Array.isArray(each)
          ? [...new Set(each as string[])].sort()
          : key === "resources" && Array.isArray(each)
            ? inOrder(each as Resource[]).map(normalized)
            : normalized(each),
      ]),
  );
}

interface Resource {
  readonly address: string;
}

const inOrder = (resources: readonly Resource[]) =>
  resources.toSorted((a, b) => (a.address < b.address ? -1 : 1));

describe("the plans that tests make are those of Terraform", () => {
  const names = FIXTURE_NAMES.filter((name) => name !== "multi-root");
  it.each(names)("%s: planJson has the configuration that Terraform has", (name) => {
    const dir = fixtureDir(name);
    const modules: Record<string, string> = { "": readFileSync(join(dir, "main.tf"), "utf8") };
    if (name === "orders")
      for (const module of readdirSync(join(dir, "modules")))
        modules[module] = readFileSync(join(dir, "modules", module, "main.tf"), "utf8");
    const [plan] = plansOf(name);
    const root = (json: Json) =>
      normalized((json as { configuration: { root_module: Json } }).configuration.root_module);
    const real = root(jsonOf(readFileSync(join(dir, plan?.plan ?? ""), "utf8")));
    expect(root(planJson({ modules }))).toEqual(real);
  });
});
