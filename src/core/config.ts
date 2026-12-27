import { byKey } from "./compare.js";
import { InputError } from "./errors.js";
import type { Edge } from "./ir.js";
import { must } from "./must.js";
import { CONTROL_CHARACTERS, RESERVED_IDS } from "./naming.js";
import { keyLines, nearest } from "./nearest.js";
import { KIND_STYLES } from "./registry.js";
import type { ElementKind } from "./registry.js";

export type Confidence = Edge["confidence"];

export const CONFIDENCES: readonly Confidence[] = ["low", "medium", "high"];

/** Where a plan is, relative to the config file, and the directory of its root module's `.tf` files. */
export type UserPlan = string | { readonly plan: string; readonly source?: string };

/** The default export of `tf-likec4.config.ts`, as its author writes it. */
export interface UserConfig {
  /**
   * The plans to read when the command line names none: one, or each by its root module's name, with
   * `<environment>/` before the name when an environment has a plan of its own.
   */
  readonly plans?: UserPlan | Readonly<Record<string, UserPlan>>;
  /**
   * New LikeC4 ids by the address that `tfAddress` shows, after `<root>/` when there are several root
   * modules, or by the name of a root module: `<module>.<id>` or `<id>`, and `<id>` for a root module.
   */
  readonly rename?: Readonly<Record<string, string>>;
  /** Titles by LikeC4 id after `rename`: `<module>` or `<module>.<element>`. */
  readonly title?: Readonly<Record<string, string>>;
  /** Descriptions by LikeC4 id after `rename`: `<module>` or `<module>.<element>`. */
  readonly describe?: Readonly<Record<string, string>>;
  /** Kinds by Terraform type, such as `aws_iot_topic_rule`, or by address as in `rename`, which wins. */
  readonly kinds?: Readonly<Record<string, ElementKind>>;
  /** Boxes to leave out with their relations, by Terraform type or by address as in `rename`. */
  readonly hide?: readonly string[];
  /**
   * Whether each module call with two or more boxes is a box with a view of its own (`true`) or a
   * frame (`false`). Default: a box in a root module with more than 50 boxes, else a frame.
   */
  readonly foldModules?: boolean;
  /** The directory of model.c4 when the command line names none, relative to the config file. */
  readonly out?: string;
  readonly relations?: {
    /** Relations below this confidence stay out of model.c4. Default `"medium"`. */
    readonly minConfidence?: Confidence;
  };
}

export interface Rename {
  readonly module: string | undefined;
  readonly id: string;
}

/** What a plan is of. */
export interface PlanName {
  readonly environment: string | undefined;
  readonly root: string;
}

export interface PlanSetting {
  /** Undefined for one plan with no name. */
  readonly name: PlanName | undefined;
  readonly plan: string;
  readonly source: string | undefined;
}

export interface Config {
  readonly file: string;
  readonly plans: readonly PlanSetting[];
  readonly rename: ReadonlyMap<string, Rename>;
  readonly title: ReadonlyMap<string, string>;
  readonly describe: ReadonlyMap<string, string>;
  readonly kinds: ReadonlyMap<string, ElementKind>;
  readonly hide: ReadonlySet<string>;
  /** Undefined to fold the module calls of large root modules only. */
  readonly foldModules: boolean | undefined;
  /** As the config file has it. */
  readonly out: string | undefined;
  readonly minConfidence: Confidence;
}

export const DEFAULT_CONFIG: Config = {
  file: "tf-likec4.config.ts",
  plans: [],
  rename: new Map(),
  title: new Map(),
  describe: new Map(),
  kinds: new Map(),
  hide: new Set(),
  foldModules: undefined,
  out: undefined,
  minConfidence: "medium",
};

const KEYS = [
  "plans",
  "rename",
  "title",
  "describe",
  "kinds",
  "hide",
  "foldModules",
  "out",
  "relations",
] as const;
const RELATIONS_KEYS = ["minConfidence"];
// LikeC4's IdTerminal reads _ before a digit too, but not after a dot, so a relation from another
// module or an instanceOf could not reference such an id: a letter, or _ before a letter, then letters,
// digits and _.
const ID = "(?:[A-Za-z]|_+[A-Za-z])[A-Za-z0-9_]*";
const RENAME = new RegExp(`^(?:(${ID})\\.)?(${ID})$`);

function what(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  if (typeof value === "object") return "an object that is not a plain object";
  return typeof value === "undefined" ? "undefined" : `a ${typeof value}`;
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function unknownKeys(
  file: string,
  where: string,
  value: Readonly<Record<string, unknown>>,
  known: readonly string[],
): void {
  const unknown = Object.keys(value).filter((key) => !known.includes(key));
  if (unknown.length > 0)
    throw new InputError(
      [`${file} has unknown keys${where}:`, ...keyLines("", unknown, known)].join("\n"),
      `Use only ${known.join(", ")}${where}.`,
    );
}

function strings(file: string, key: string, value: unknown): Map<string, string> {
  if (value === undefined) return new Map();
  if (!isPlainObject(value))
    throw new InputError(
      `${file} sets ${key} to ${what(value)}.`,
      `Set ${key} to an object whose values are strings, or leave it out.`,
    );
  const found = new Map<string, string>();
  const bad: string[] = [];
  for (const [name, each] of Object.entries(value))
    if (typeof each === "string") found.set(name, each);
    else bad.push(name);
  if (bad.length > 0)
    throw new InputError(
      `${file} sets ${key} ${bad
        .sort()
        .map((name) => `${JSON.stringify(name)} to ${what(value[name])}`)
        .join(", ")}.`,
      `Give each key of ${key} a string.`,
    );
  return found;
}

/** Title or description text: LikeC4 drops one that is blank once control characters are spaces. */
function texts(file: string, key: string, value: unknown): Map<string, string> {
  const map = strings(file, key, value);
  const blank = [...map]
    .filter(([, text]) => text.replace(CONTROL_CHARACTERS, " ").trim() === "")
    .map(([name]) => JSON.stringify(name))
    .sort();
  if (blank.length > 0)
    throw new InputError(
      `${file} sets ${key} ${blank.join(", ")} to a blank string, which LikeC4 does not show.`,
      `Give each key of ${key} text with a visible character, or leave the key out.`,
    );
  return map;
}

function parseRename(file: string, key: string, value: string): Rename {
  const match = RENAME.exec(value);
  if (match === null)
    throw new InputError(
      `${file} renames ${JSON.stringify(key)} to ${JSON.stringify(value)}, which is no LikeC4 id ` +
        "that relations and instanceOf can reference.",
      "Give an id of letters, digits and _ that starts with a letter, or with _ before a letter, " +
        "or <module>.<id> for an element.",
    );
  const module = match[1];
  const id = must(match[2]);
  const reserved = [module, id].find((part) => part !== undefined && RESERVED_IDS.has(part));
  if (reserved !== undefined)
    throw new InputError(
      `${file} renames ${JSON.stringify(key)} to ${JSON.stringify(value)}, but LikeC4 ` +
        `reserves ${reserved}.`,
      "Choose another id; LikeC4 does not accept its keywords as ids.",
    );
  return { module, id };
}

const isKind = (value: string): value is ElementKind => Object.hasOwn(KIND_STYLES, value);

function parseKinds(file: string, value: unknown): ReadonlyMap<string, ElementKind> {
  const kinds = new Map<string, ElementKind>();
  for (const [key, kind] of [...strings(file, "kinds", value)].sort(byKey)) {
    if (!isKind(kind)) {
      const known = Object.keys(KIND_STYLES).sort();
      const [near] = nearest(kind, known);
      throw new InputError(
        `${file} sets kinds ${JSON.stringify(key)} to ${JSON.stringify(kind)}, which is no kind` +
          `${near === undefined ? "" : ` (did you mean: ${near}?)`}.`,
        `Set it to one of ${known.join(", ")}.`,
      );
    }
    kinds.set(key, kind);
  }
  return kinds;
}

function parseHide(file: string, value: unknown): ReadonlySet<string> {
  if (value === undefined) return new Set();
  if (!Array.isArray(value) || !value.every((each): each is string => typeof each === "string"))
    throw new InputError(
      `${file} sets hide to ${Array.isArray(value) ? "an array with something else than strings" : what(value)}.`,
      'Set hide to an array of Terraform types and addresses, such as ["aws_ecr_repository"].',
    );
  return new Set(value);
}

function parseFoldModules(file: string, value: unknown): boolean | undefined {
  if (value === undefined || typeof value === "boolean") return value;
  throw new InputError(
    `${file} sets foldModules to ${what(value)}.`,
    "Set foldModules to true or false, or leave it out to fold the module calls of large root modules only.",
  );
}

function parseOut(file: string, value: unknown): string | undefined {
  if (value === undefined || (typeof value === "string" && value !== "")) return value;
  throw new InputError(
    `${file} sets out to ${value === "" ? "an empty string" : what(value)}.`,
    'Set out to the directory of model.c4, such as "architecture/generated", or leave it out.',
  );
}

function parseMinConfidence(file: string, value: unknown): Confidence {
  if (value === undefined) return DEFAULT_CONFIG.minConfidence;
  if (!isPlainObject(value))
    throw new InputError(
      `${file} sets relations to ${what(value)}.`,
      'Set relations to an object such as { minConfidence: "medium" }, or leave it out.',
    );
  unknownKeys(file, " in relations", value, RELATIONS_KEYS);
  const { minConfidence } = value;
  if (minConfidence === undefined) return DEFAULT_CONFIG.minConfidence;
  const found = CONFIDENCES.find((confidence) => confidence === minConfidence);
  if (found === undefined)
    throw new InputError(
      `${file} sets relations.minConfidence to ${typeof minConfidence === "string" ? JSON.stringify(minConfidence) : what(minConfidence)}.`,
      `Set it to one of ${CONFIDENCES.map((each) => JSON.stringify(each)).join(", ")}.`,
    );
  return found;
}

const NAME = "[A-Za-z0-9][A-Za-z0-9_.-]*";
const PLAN_NAME = new RegExp(`^(?:(${NAME})/)?(${NAME})$`);

/** `[<environment>/]<root>`, or undefined for text that is no such name. */
export function parsePlanName(text: string): PlanName | undefined {
  const match = PLAN_NAME.exec(text);
  return match === null ? undefined : { environment: match[1], root: must(match[2]) };
}

function parsePlans(file: string, value: unknown): readonly PlanSetting[] {
  if (value === undefined) return [];
  const one = (what: string, setting: unknown, name: PlanName | undefined): PlanSetting => {
    const { plan, source } = isPlainObject(setting)
      ? setting
      : { plan: setting, source: undefined };
    if (typeof plan !== "string" || (source !== undefined && typeof source !== "string"))
      throw new InputError(
        `${file} sets ${what} to something else than a file or { plan, source }.`,
        'Write a path, such as "plan.json", or { plan: "plan.json", source: "infra" }.',
      );
    if (isPlainObject(setting)) unknownKeys(file, ` in ${what}`, setting, ["plan", "source"]);
    return { name, plan, source };
  };
  if (!isPlainObject(value) || typeof value.plan === "string")
    return [one("plans", value, undefined)];
  return Object.entries(value)
    .sort(byKey)
    .map(([key, setting]) => {
      const name = parsePlanName(key);
      if (name === undefined)
        throw new InputError(
          `${file} names a plan ${JSON.stringify(key)}.`,
          "Name it [<environment>/]<root>, each of letters, digits, _, - and dots.",
        );
      return one(`plans ${JSON.stringify(key)}`, setting, name);
    });
}

export function parseConfig(value: unknown, file: string): Config {
  if (!isPlainObject(value))
    throw new InputError(
      `${file} exports ${what(value)} as its default export.`,
      "Export the settings as an object: export default defineConfig({ ... }).",
    );
  unknownKeys(file, "", value, KEYS);
  return {
    file,
    plans: parsePlans(file, value.plans),
    rename: new Map(
      [...strings(file, "rename", value.rename)]
        .sort(byKey)
        .map(([key, to]) => [key, parseRename(file, key, to)]),
    ),
    title: texts(file, "title", value.title),
    describe: texts(file, "describe", value.describe),
    kinds: parseKinds(file, value.kinds),
    hide: parseHide(file, value.hide),
    foldModules: parseFoldModules(file, value.foldModules),
    out: parseOut(file, value.out),
    minConfidence: parseMinConfidence(file, value.relations),
  };
}
