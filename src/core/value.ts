import type { ModuleInstance } from "./evaluate.js";
import type { ConfigBlock, Key } from "./plan.js";
import { compare } from "./compare.js";
import type { Json } from "./ir.js";
import { isJsonObject, jsonOf } from "./ir.js";

export type Scalar = string | number | boolean | null;

/**
 * What an expression evaluates to before anything is applied: the attributes that only AWS knows stay
 * references to the block that has them.
 */
export type Value =
  | { readonly type: "known"; readonly value: Scalar }
  /**
   * An attribute of a block, or with no `path` the block. `at` and `key` are the instance that the
   * expression names; no `key` for a block with several, when it names them all or does not tell.
   */
  | {
      readonly type: "ref";
      readonly block: ConfigBlock;
      readonly at: ModuleInstance;
      readonly key: Key;
      readonly path: readonly string[];
    }
  /** A module, whose outputs are its attributes. */
  | { readonly type: "module"; readonly at: ModuleInstance }
  /** Text that has every part in it, in order. */
  | { readonly type: "text"; readonly parts: readonly Value[] }
  | {
      readonly type: "list";
      /** Terraform's type, when it is certain: `[…]` is a tuple, and `toset([…])` a set. */
      readonly kind?: "tuple" | "list" | "set" | undefined;
      /** The order or the number of the items is not known. */
      readonly unordered?: true;
      readonly items: readonly Value[];
    }
  | {
      readonly type: "object";
      /** `{…}` is an object, and `tomap({…})` a map. */
      readonly kind?: "object" | "map" | undefined;
      readonly entries: ReadonlyMap<string, Value>;
    }
  /** The JSON text of a value: `jsonencode(of)`. */
  | { readonly type: "json"; readonly of: Value }
  /**
   * Made from some of these, which ones only the plan's own evaluation knew. `unplaced` is for what the
   * plan JSON lists as references: they can be anywhere in the value, under any key.
   */
  | { readonly type: "some"; readonly of: readonly Value[]; readonly unplaced?: true }
  /**
   * Nothing is known of it. `local` is a local or an `ephemeral` block that the plan JSON names
   * and does not describe; `depends` is whether what it was made from has something in it that only AWS
   * knows, and `missing` whether Terraform fails on it, as for an attribute that an object does not have.
   */
  | {
      readonly type: "unknown";
      readonly local?: string;
      readonly depends?: true;
      readonly missing?: true;
    };

export const UNKNOWN: Value = { type: "unknown" };

/** What Terraform cannot evaluate. */
export const MISSING: Value = { type: "unknown", missing: true };

/**
 * Whether the number is the one that Terraform has, which calculates with far more digits, and
 * `String` writes it as Terraform does.
 */
function isExact(value: number): boolean {
  if (Number.isInteger(value)) return Number.isSafeInteger(value) && !Object.is(value, -0);
  // A double has 15 digits for sure; a result that is off has more, or an exponent.
  const digits = String(value).replace(/^-?0?\.?0*/, "");
  return /^[\d.]+$/.test(digits) && digits.replace(".", "").length <= 15;
}

/** Whether a binary fraction of a few digits is the number, and not only close to it. */
export const isBinary = (value: number): boolean => Number.isInteger(value * 2 ** 10);

/** Terraform normalizes every string. */
export const known = (value: Scalar): Value => {
  if (typeof value === "number" && !isExact(value)) return UNKNOWN;
  return { type: "known", value: typeof value === "string" ? value.normalize("NFC") : value };
};

export const isNull = (value: Value): boolean => value.type === "known" && value.value === null;

export const tuple = (items: readonly Value[]): Value => ({ type: "list", kind: "tuple", items });

export const objectOf = (entries: ReadonlyMap<string, Value>): Value => ({
  type: "object",
  kind: "object",
  entries,
});

/** JSON as `jsondecode` reads it. */
export function fromJson(json: Json): Value {
  if (Array.isArray(json)) return tuple(json.map(fromJson));
  if (isJsonObject(json))
    return objectOf(new Map(Object.entries(json).map(([key, value]) => [key, fromJson(value)])));
  return known(json);
}

/** JSON of a value whose collections can have any type: a list and a set look the same in it. */
export function fromTyped(json: Json): Value {
  if (Array.isArray(json)) return { type: "list", items: json.map(fromTyped) };
  if (isJsonObject(json))
    return {
      type: "object",
      entries: new Map(Object.entries(json).map(([key, value]) => [key, fromTyped(value)])),
    };
  return known(json);
}

/** Whether Terraform fails on the value, as far as is known. */
export const fails = (value: Value): boolean =>
  value.type === "unknown"
    ? value.missing === true
    : value.type !== "some" && partsOf(value).some(fails);

/** The parts of a value, one level down. */
export function partsOf(value: Value): readonly Value[] {
  switch (value.type) {
    case "text":
      return value.parts;
    case "list":
      return value.items;
    case "object":
      return [...value.entries.values()];
    case "json":
      return [value.of];
    case "some":
      return value.of;
    case "known":
    case "ref":
    case "module":
    case "unknown":
      return [];
  }
}

/** The items of a list and of the lists in it, or the value alone. */
export const itemsOf = (value: Value): readonly Value[] =>
  value.type === "list" ? value.items.flatMap(itemsOf) : [value];

/** Whether nothing in the value is left for AWS or for another evaluation to tell. */
export const isKnown = (value: Value): boolean =>
  value.type !== "ref" &&
  value.type !== "module" &&
  value.type !== "some" &&
  value.type !== "unknown" &&
  !(value.type === "list" && value.unordered === true) &&
  partsOf(value).every(isKnown);

/** Whether nothing in the value, or in what it was made from, refers to a resource or could. */
export const isClosed = (value: Value): boolean =>
  value.type !== "ref" &&
  value.type !== "module" &&
  !(value.type === "unknown" && (value.local !== undefined || value.depends === true)) &&
  partsOf(value).every(isClosed);

/** What is made from `values` in a way that tells nothing of the result. */
export const unknownFrom = (values: readonly Value[]): Value =>
  values.every(isClosed) ? UNKNOWN : { type: "unknown", depends: true };

/** A known value as JSON, or undefined when a part of it is not known. */
export function toJson(value: Value): Json | undefined {
  switch (value.type) {
    case "known":
      return value.value;
    case "list": {
      if (value.unordered === true) return undefined;
      const items = value.items.map(toJson);
      return items.every((item) => item !== undefined) ? items : undefined;
    }
    case "object": {
      const entries: (readonly [string, Json])[] = [];
      for (const [key, each] of value.entries) {
        const json = toJson(each);
        if (json === undefined) return undefined;
        entries.push([key, json]);
      }
      return Object.fromEntries(entries);
    }
    case "text":
    case "json":
      return textOf(value);
    case "ref":
    case "module":
    case "some":
    case "unknown":
      return undefined;
  }
}

/** The text of a JSON value as Terraform writes it: keys in order, and what is special in HTML escaped. */
export function jsonencode(json: Json): string {
  if (Array.isArray(json)) return `[${json.map(jsonencode).join(",")}]`;
  if (isJsonObject(json))
    return `{${Object.entries(json)
      .sort(([a], [b]) => compare(a, b))
      .map(([key, each]) => `${jsonencode(key)}:${jsonencode(each)}`)
      .join(",")}}`;
  return JSON.stringify(json).replaceAll(
    /[<>&\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** The text of a known value where Terraform puts it in a string, or undefined. */
export function textOf(value: Value): string | undefined {
  switch (value.type) {
    case "known":
      return value.value === null ? undefined : String(value.value);
    case "text": {
      const parts = value.parts.map(textOf);
      return parts.every((part) => part !== undefined) ? parts.join("") : undefined;
    }
    case "json": {
      const json = toJson(value.of);
      return json === undefined ? undefined : jsonencode(json);
    }
    case "ref":
    case "module":
    case "list":
    case "object":
    case "some":
    case "unknown":
      return undefined;
  }
}

/** A condition: a boolean, or text of one. */
export function truth(value: Value): boolean | undefined {
  const text = textOf(value);
  if (text === "true" || text === "false") return text === "true";
  // The number 1 is no boolean.
  const isText = value.type !== "known" || typeof value.value === "string";
  return isText && (text === "1" || text === "0") ? text === "1" : undefined;
}

/** Text of `parts`, joined into one known string when all of them are known. */
export function textValue(parts: readonly Value[]): Value {
  const text = textOf({ type: "text", parts });
  return text === undefined
    ? { type: "text", parts: parts.filter((part) => textOf(part) !== "") }
    : known(text);
}

export type Ref = Extract<Value, { type: "ref" }>;

export interface Mention {
  readonly ref: Ref;
  /**
   * Whether the value certainly has it: not one of several that an expression chooses from in a way
   * that the plan does not tell.
   */
  readonly certain: boolean;
}

/** What a value refers to. */
export interface Mentions {
  /** One for each instance of a block, in the order of the value. */
  readonly refs: readonly Mention[];
  /** Locals and `ephemeral` blocks that the plan JSON names and does not describe. */
  readonly locals: ReadonlySet<string>;
}

const sameTarget = (a: Ref, b: Ref) => a.block === b.block && a.at === b.at && a.key === b.key;

export function mentionsOf(value: Value): Mentions {
  const refs: Mention[] = [];
  const locals = new Set<string>();
  const add = (mention: Mention) => {
    const index = refs.findIndex(({ ref }) => sameTarget(ref, mention.ref));
    if (index < 0) refs.push(mention);
    else if (mention.certain) refs[index] = mention;
  };
  const visit = (each: Value) => {
    if (each.type === "ref") add({ ref: each, certain: true });
    else if (each.type === "unknown") {
      if (each.local !== undefined) locals.add(each.local);
    } else if (each.type === "some") {
      const inner = each.of.map(mentionsOf);
      const of = inner.flatMap((mentions) => mentions.refs);
      const sole = new Set(of.map(({ ref }) => ref.block)).size === 1;
      for (const { ref, certain } of of) add({ ref, certain: certain && sole });
      for (const mentions of inner) for (const local of mentions.locals) locals.add(local);
    } else for (const part of partsOf(each)) visit(part);
  };
  visit(value);
  return { refs, locals };
}

// Private use characters, which no configuration has a reason to hold, around the index of a part.
const [OPEN, CLOSE] = ["\uE000", "\uE001"];
const HOLE = new RegExp(`${OPEN}(\\d+)${CLOSE}`);

/** The value that a JSON text says, each part of the text that is not known in the place it has there. */
export function parsedJson(value: Value): Value | undefined {
  if (value.type === "json") return value.of;
  if (value.type === "some") {
    const of = value.of.map((each) => parsedJson(each) ?? each);
    return { type: "some", of };
  }
  if (value.type !== "text" && value.type !== "known") return undefined;
  const parts = value.type === "text" ? value.parts : [value];
  const holes: Value[] = [];
  const text = parts
    .map((part) => textOf(part) ?? `${OPEN}${holes.push(part) - 1}${CLOSE}`)
    .join("");
  const filled = (json: Json): Value => {
    if (Array.isArray(json)) return tuple(json.map(filled));
    if (isJsonObject(json))
      return objectOf(new Map(Object.entries(json).map(([key, each]) => [key, filled(each)])));
    if (typeof json !== "string") return known(json);
    const pieces = json
      .split(HOLE)
      .map((piece, index) => (index % 2 === 0 ? known(piece) : (holes[Number(piece)] ?? UNKNOWN)))
      .filter((piece) => textOf(piece) !== "");
    const [only] = pieces;
    return only !== undefined && pieces.length === 1 ? only : textValue(pieces);
  };
  try {
    const json = jsonOf(text);
    return typeof json === "object" && json !== null ? filled(json) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The attribute at a dotted path of a value, in every item of the lists on the way, and in the JSON
 * that a text on the way holds.
 */
export function valuesAt(value: Value, path: string): readonly Value[] {
  const dig = (at: Value, keys: readonly string[]): readonly Value[] => {
    const [key, ...rest] = keys;
    if (key === undefined) return [at];
    if (at.type === "list") return at.items.flatMap((item) => dig(item, keys));
    if (at.type === "object") {
      const next = at.entries.get(key);
      return next === undefined ? [] : dig(next, rest);
    }
    if (at.type === "some") {
      const of = at.of.flatMap((each) => dig(each, keys));
      return of.length === 0 ? [] : [{ type: "some", of }];
    }
    const json = parsedJson(at);
    return json === undefined ? [] : dig(json, keys);
  };
  return dig(value, path.split("."));
}

/** The text of the first value at a dotted path, or undefined when there is none or it is not known. */
export function textAt(value: Value, path: string): string | undefined {
  const [first] = valuesAt(value, path);
  return first === undefined ? undefined : textOf(first);
}

/**
 * What can be at a dotted path because the plan JSON does not tell under which key it is, each with the
 * path of the attribute that has it. What does have the key is left to `valuesAt`.
 */
export function unplacedAt(
  value: Value,
  path: string,
): readonly (readonly [attribute: string, value: Value])[] {
  const keys = path.split(".");
  const dig = (at: Value, depth: number, isUnplaced: boolean): ReturnType<typeof unplacedAt> => {
    const key = keys[depth];
    if (key === undefined) return [];
    if (at.type === "list") return at.items.flatMap((item) => dig(item, depth, isUnplaced));
    if (at.type === "some")
      return at.of.flatMap((each) => dig(each, depth, isUnplaced || at.unplaced === true));
    const next = at.type === "object" ? at.entries.get(key) : undefined;
    if (next !== undefined) return dig(next, depth + 1, false);
    return isUnplaced ? [[keys.slice(0, depth).join("."), at]] : [];
  };
  return dig(value, 0, false);
}

/** Every attribute at any depth that is no nested block, by its dotted path. */
export function* attributesOf(value: Value, path = ""): Generator<readonly [string, Value]> {
  if (value.type === "object")
    for (const [key, each] of value.entries)
      yield* attributesOf(each, path === "" ? key : `${path}.${key}`);
  else if (value.type === "list" && value.items.some(({ type }) => type === "object"))
    for (const item of value.items) yield* attributesOf(item, path);
  else yield [path, value];
}
