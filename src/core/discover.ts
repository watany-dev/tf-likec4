import { compare } from "./compare.js";
import { InputError, jsonProblem } from "./errors.js";
import type { Json } from "./ir.js";
import { isJsonObject, jsonOf } from "./ir.js";
import { maskAccountIds } from "./mask.js";

/** The name that the search finds a plan by. */
export const PLAN_FILE = "plan.json";

/**
 * A directory entry as `lstat` sees it, never the kind a symbolic link points to: `link` is a symbolic
 * link to a directory that holds a plan.json, and any other link is `other`.
 */
export interface Entry {
  readonly name: string;
  readonly kind: "directory" | "file" | "link" | "other";
}

/** Read access to the tree under `--root`. Paths are relative to it, joined with `/`, and `.` is the root itself. */
export interface Tree {
  readonly list: (dir: string) => readonly Entry[];
  readonly read: (file: string) => string;
  /** The path as messages name it. */
  readonly shown: (path: string) => string;
}

/** A directory that `gen` can run in: one with a config file, or with a plan that no config file is above. */
export interface App {
  /** Relative to the root, `.` for the root itself. */
  readonly dir: string;
  /** Its plans, relative to `dir`, sorted; none for a config file alone. */
  readonly plans: readonly string[];
}

export interface Discovery {
  /** Sorted by directory. */
  readonly apps: readonly App[];
  /** Sorted by path; for stderr. */
  readonly warnings: readonly string[];
}

/** Whether JSON is of a Terraform plan, and not another tool's `plan.json`. */
export const isPlan = (json: Json): boolean =>
  isJsonObject(json) &&
  typeof json.format_version === "string" &&
  isJsonObject(json.configuration) &&
  isJsonObject(json.planned_values);

/** Whether an entry may lead to a plan: not node_modules, not a dot directory such as `.terraform`. */
const searched = ({ name }: Entry) => name !== "node_modules" && !name.startsWith(".");

const child = (dir: string, name: string) => (dir === "." ? name : `${dir}/${name}`);

/** The JSON of a text, or why it is none. */
function read(text: string): { readonly json: Json } | { readonly reason: string } {
  try {
    return { json: jsonOf(text) };
  } catch (error) {
    return { reason: jsonProblem(error) };
  }
}

/**
 * Every app under the root: a plan belongs to the nearest directory at or above it that has the config
 * file, else to its own. A plan.json that is not JSON next to
 * `.tf` files is an `InputError`, since it is then a broken plan and no other tool's file; the error
 * names every one. The walk follows no symbolic link, and warns of one that leads to a plan.json.
 */
export function findPlans(tree: Tree, configFile: string): Discovery {
  const apps = new Map<string, string[]>();
  const links: string[] = [];
  const broken: string[] = [];
  const walk = (dir: string, above: string | undefined) => {
    // Sorted so that the first unreadable directory, and so the error, does not depend on readdir order.
    const entries = [...tree.list(dir)].sort((a, b) => compare(a.name, b.name));
    const has = (file: string) =>
      entries.some(({ kind, name }) => kind === "file" && name === file);
    const configured = has(configFile) ? dir : above;
    if (configured === dir) apps.set(dir, []);
    if (has(PLAN_FILE)) {
      const file = child(dir, PLAN_FILE);
      const found = read(tree.read(file));
      if ("json" in found) {
        if (isPlan(found.json)) {
          const app = configured ?? dir;
          const inApp = app === "." ? file : file.slice(app.length + 1);
          apps.set(app, [...(apps.get(app) ?? []), inApp]);
        }
      } else if (entries.some(({ kind, name }) => kind === "file" && name.endsWith(".tf")))
        broken.push(`${tree.shown(file)} is not valid JSON (${found.reason}).`);
    }
    for (const { name, kind } of entries.filter(searched))
      if (kind === "directory") walk(child(dir, name), configured);
      else if (kind === "link") links.push(child(dir, name));
  };
  walk(".", undefined);
  if (broken.length > 0)
    throw new InputError(
      broken.sort(compare).join("\n"),
      "Run `terraform show -json <plan file> > plan.json` again in each directory.",
    );
  return {
    apps: [...apps]
      .sort(([a], [b]) => compare(a, b))
      .map(([dir, plans]) => ({ dir, plans: plans.sort(compare) })),
    warnings: links
      .sort(compare)
      .map((link) =>
        maskAccountIds(
          `${tree.shown(link)} is a symbolic link, which the search for plans does not follow; pass ` +
            "the plan in it with --plan.",
        ),
      ),
  };
}
