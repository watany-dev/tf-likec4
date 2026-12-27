import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { asError, InputError, jsonOf, jsonProblem, moduleCalls } from "../core/index.js";
import type { PlanInput, SourceFile, Sources } from "../core/index.js";
import type { Json, JsonObject } from "../core/ir.js";
import { isJsonObject } from "../core/ir.js";
import { PLAN_HINT } from "../core/plan.js";
import { showPath } from "./show-path.js";

/** A plan to read, with its paths relative to the working directory as messages show them. */
export interface PlanFile {
  readonly environment: string | undefined;
  readonly root: string;
  readonly plan: string;
  /** The directory of the root module; undefined for the one that holds the plan, if it has `.tf` files. */
  readonly source: string | undefined;
}

/** The text of a file that a shell wrote: PowerShell's `>` writes UTF-16, and other tools a mark before UTF-8. */
export function decode(bytes: Buffer): string {
  const text =
    bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString("utf16le") : bytes.toString("utf8");
  return text.replace(/^\uFEFF/, "");
}

function readPlanJson(path: string, shown: string): Json {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    const { code }: NodeJS.ErrnoException = asError(error);
    throw new InputError(`Cannot read the plan ${shown} (${code}).`, PLAN_HINT);
  }
  // A plan file is a zip archive.
  if (bytes.subarray(0, 2).toString("latin1") === "PK")
    throw new InputError(`${shown} is a plan file, not its JSON.`, PLAN_HINT);
  try {
    return jsonOf(decode(bytes));
  } catch (error) {
    throw new InputError(`${shown} is not valid JSON (${jsonProblem(error)}).`, PLAN_HINT);
  }
}

/** The `.tf` files of a directory by name, or undefined when there are none or no such directory. */
function sourceFiles(dir: string, shown: string): readonly SourceFile[] | undefined {
  try {
    const files = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => !entry.isDirectory() && /^[^.].*\.tf(?:\.json)?$/.test(entry.name))
      .map(({ name }) => name)
      .sort()
      .map((name) => ({
        name: showPath(shown, name),
        text: decode(readFileSync(join(dir, name))),
      }));
    return files.length === 0 ? undefined : files;
  } catch (error) {
    const { code }: NodeJS.ErrnoException = asError(error);
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw new InputError(
      `Cannot read the .tf files in ${shown} (${code}).`,
      "Make them readable, or pass the directory of the root module's .tf files with --source.",
    );
  }
}

/** Where `terraform init` put each module, by its key: the names of the calls to it joined by `.`. */
function installed(root: string): ReadonlyMap<string, string> {
  let manifest: Json;
  try {
    manifest = jsonOf(readFileSync(join(root, ".terraform/modules/modules.json"), "utf8"));
  } catch {
    return new Map();
  }
  const modules = isJsonObject(manifest) ? manifest.Modules : undefined;
  return new Map(
    (Array.isArray(modules) ? modules : [])
      .filter((module): module is JsonObject => isJsonObject(module))
      .flatMap(({ Key: key, Dir: dir }) =>
        typeof key === "string" && typeof dir === "string" ? [[key, dir] as const] : [],
      ),
  );
}

/** The files of the root module in `root` and of each module it calls, as far as they are on disk. */
function loadSources(
  plan: Json,
  root: string,
  shown: string,
  onRead: (path: string) => void,
): Sources {
  onRead(root);
  const files = sourceFiles(root, shown);
  if (files === undefined) return new Map();
  const manifest = installed(root);
  const byDir = new Map<string, readonly SourceFile[]>([[root, files]]);
  const dirs = new Map<string, { readonly dir: string; readonly shown: string }>([
    ["", { dir: root, shown }],
  ]);
  const sources = new Map<string, readonly SourceFile[]>([["", files]]);
  for (const { path, source } of moduleCalls(plan)) {
    const key = path.join(".");
    const caller = dirs.get(path.slice(0, -1).join("."));
    const local = /^\.\.?(?:\/|$)/.test(source) ? caller : undefined;
    const known = manifest.get(key);
    const at =
      local !== undefined
        ? { dir: resolve(local.dir, source), shown: showPath(local.shown, source) }
        : known !== undefined
          ? { dir: resolve(root, known), shown: showPath(shown, known) }
          : undefined;
    if (at === undefined) continue;
    onRead(at.dir);
    const found = byDir.get(at.dir) ?? sourceFiles(at.dir, at.shown);
    if (found === undefined) continue;
    byDir.set(at.dir, found);
    dirs.set(key, at);
    sources.set(key, found);
  }
  return sources;
}

/** Reads a plan and the `.tf` files of its modules, each file and directory after `onRead` has it. */
export function loadPlan(
  cwd: string,
  { environment, root, plan, source }: PlanFile,
  onRead: (path: string) => void = () => {},
): PlanInput {
  onRead(resolve(cwd, plan));
  const json = readPlanJson(resolve(cwd, plan), plan);
  const dir = source ?? showPath(dirname(plan));
  const sources = loadSources(json, resolve(cwd, dir), dir, onRead);
  if (source !== undefined && sources.size === 0)
    throw new InputError(
      `${source} has no .tf files.`,
      "Pass the directory of the root module's .tf files with --source, or leave it out to read the plan alone.",
    );
  return { environment, root, file: plan, plan: json, sources };
}
