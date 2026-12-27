import { compare } from "./compare.js";
import type { Expr } from "./hcl.js";
import type { Json } from "./ir.js";
import { isJsonObject } from "./ir.js";
import { must } from "./must.js";
import {
  fails,
  isKnown,
  isNull,
  jsonencode,
  known,
  MISSING,
  partsOf,
  textOf,
  toJson,
  truth,
  tuple,
  UNKNOWN,
} from "./value.js";
import type { Value } from "./value.js";

/**
 * What Terraform converts when it wants values of one type, or of the type of a variable. It shows in
 * `jsonencode`, in the keys of a `for` and in the order of the items. A number or a boolean that may
 * have become text, or may not, comes out as unknown.
 */

type List = Extract<Value, { type: "list" }>;
type Obj = Extract<Value, { type: "object" }>;

const isScalar = (value: Value): boolean =>
  value.type === "known" && (typeof value.value === "number" || typeof value.value === "boolean");

const isText = (value: Value): boolean =>
  (value.type === "known" && typeof value.value === "string") ||
  value.type === "text" ||
  value.type === "json";

/** The type of a value that is certain and has no parts. */
const typeOf = (value: Value): string | undefined =>
  value.type === "known" && value.value !== null ? typeof value.value : undefined;

/** The type of a value as far as it is certain, without that of its parts. */
const shapeOf = (value: Value): string | undefined => {
  if (isText(value)) return "string";
  return value.type === "list" || value.type === "object" ? value.type : typeOf(value);
};

const asText = (value: Value): Value => (isScalar(value) ? known(textOf(value) ?? null) : value);

/** The value with nothing in it that its type decides. */
function weakened(value: Value): Value {
  if (isScalar(value)) return UNKNOWN;
  if (value.type === "list") return { ...value, kind: undefined, items: value.items.map(weakened) };
  if (value.type === "object")
    return { ...value, kind: undefined, entries: mapped(value.entries, weakened) };
  return value;
}

/** `weakened` for a type that text may become a number or a boolean of. */
function hazy(value: Value): Value {
  const text = value.type === "known" ? value.value : "";
  return typeof text === "string" && /^(?:-?\d.*|true|false)$/s.test(text)
    ? UNKNOWN
    : weakened(value);
}

/**
 * Whether Terraform certainly has no one type for the values: text beside a list, a list beside an
 * object, a number beside a boolean with no text, or collections of such items.
 */
export function clash(values: readonly Value[]): boolean {
  const given = values.filter((value) => !isNull(value));
  const kinds = new Set(given.map(shapeOf));
  if (kinds.has(undefined)) return false;
  if (kinds.has("list") || kinds.has("object"))
    return kinds.size > 1 || clashInside(given.map(partsByKey));
  return kinds.has("number") && kinds.has("boolean") && !kinds.has("string");
}

interface Parts {
  /** Whether each part has its own type, as in a tuple or an object; undefined when it is not known. */
  readonly isStructural: boolean | undefined;
  readonly parts: ReadonlyMap<string, Value>;
}

function partsByKey(value: Value): Parts {
  const kind = value.type === "list" || value.type === "object" ? value.kind : undefined;
  return {
    isStructural: kind && (kind === "tuple" || kind === "object"),
    parts:
      value.type === "object"
        ? value.entries
        : new Map(partsOf(value).map((item, index) => [String(index), item])),
  };
}

function clashInside(collections: readonly Parts[]): boolean {
  if (collections.some(({ isStructural }) => isStructural === undefined)) return false;
  const keys = [...new Set(collections.flatMap(({ parts }) => [...parts.keys()]))];
  const isByKey = collections.every(
    ({ isStructural, parts }) => isStructural === true && parts.size === keys.length,
  );
  // An empty list or map that has a type does not show it.
  if (collections.some(({ isStructural, parts }) => !isStructural && parts.size === 0))
    return false;
  return isByKey
    ? keys.some((key) => clash(collections.flatMap(({ parts }) => parts.get(key) ?? [])))
    : clash(collections.flatMap(({ parts }) => [...parts.values()]));
}

const mapped = (entries: ReadonlyMap<string, Value>, by: (value: Value, key: string) => Value) =>
  new Map([...entries].map(([key, value]) => [key, by(value, key)] as const));

/** Each group of values with its part of what `unify` makes of all of them together. */
function jointly(groups: readonly (readonly Value[])[], isTyped: boolean): (readonly Value[])[] {
  // The type of an empty list or map that has one is not in its items.
  const hidden = isTyped && groups.some((group) => group.length === 0) ? [UNKNOWN] : [];
  const all = unify([...groups.flat(), ...hidden]);
  let at = 0;
  return groups.map((group) => all.slice(at, (at += group.length)));
}

function unifyLists(lists: readonly List[]): readonly Value[] {
  const kinds = new Set(lists.map(({ kind }) => kind));
  const lengths = new Set(lists.map(({ items }) => items.length));
  if (kinds.has(undefined)) return lists.map(weakened);
  if (kinds.size === 1 && kinds.has("tuple") && lengths.size === 1) {
    const [length = 0] = lengths;
    const columns = Array.from({ length }, (_, index) =>
      unify(lists.map(({ items }) => items[index] ?? UNKNOWN)),
    );
    return lists.map((list, row) => ({
      ...list,
      items: columns.map((column) => column[row] ?? UNKNOWN),
    }));
  }
  // For a set beside another list, Terraform takes the type of one of them, even numbers for text.
  const types = new Set(
    lists.flatMap(({ items }) => items.map((item) => (isText(item) ? "string" : typeOf(item)))),
  );
  if (kinds.has("set") && kinds.size > 1 && (types.size > 1 || types.has(undefined)))
    return lists.map((list) => ({
      ...list,
      kind: undefined,
      unordered: true,
      items: list.items.map(hazy),
    }));
  const kind = kinds.has("set") && !kinds.has("list") ? "set" : "list";
  const isTyped = lists.some((list) => list.kind !== "tuple" && list.items.length === 0);
  return jointly(
    lists.map(({ items }) => items),
    isTyped,
  ).map((items, index) => (kind === "set" ? asSet(items) : { ...must(lists[index]), kind, items }));
}

function unifyObjects(objects: readonly Obj[]): readonly Value[] {
  const kinds = new Set(objects.map(({ kind }) => kind));
  if (kinds.has(undefined)) return objects.map(weakened);
  const keys = [...new Set(objects.flatMap(({ entries }) => [...entries.keys()]))];
  if (!kinds.has("map") && objects.every(({ entries }) => entries.size === keys.length)) {
    const columns = new Map(
      keys.map((key) => [key, unify(objects.map(({ entries }) => entries.get(key) ?? UNKNOWN))]),
    );
    return objects.map((object, row) => ({
      ...object,
      entries: mapped(object.entries, (value, key) => columns.get(key)?.[row] ?? value),
    }));
  }
  const isTyped = objects.some(({ kind, entries }) => kind === "map" && entries.size === 0);
  return jointly(
    objects.map(({ entries }) => [...entries.values()]),
    isTyped,
  ).map((values, index) => {
    const names = [...must(objects[index]).entries.keys()];
    return {
      type: "object",
      kind: "map",
      entries: new Map(values.map((value, at) => [names[at] ?? "", value])),
    };
  });
}

/** The values as Terraform converts them to the one type that it finds for all of them. */
export function unify(values: readonly Value[]): readonly Value[] {
  const given = values.filter((value) => !isNull(value));
  if (given.length < 2) return values;
  const lists = given.flatMap((value) => (value.type === "list" ? [value] : []));
  const objects = given.flatMap((value) => (value.type === "object" ? [value] : []));
  const made = ((): readonly Value[] => {
    if (lists.length === given.length) return unifyLists(lists);
    if (objects.length === given.length) return unifyObjects(objects);
    if (lists.length + objects.length > 0) return given.map(weakened);
    if (given.some(isText)) return given.map(asText);
    return given.every(isScalar) ? given : given.map(weakened);
  })();
  let at = 0;
  return values.map((value) => (isNull(value) ? value : (made[at++] ?? UNKNOWN)));
}

/** A value before and after Terraform converts it, where it is not certain that it does. */
function perhaps(value: Value, made: Value): Value {
  if (value.type === "list" && made.type === "list") {
    const isSame = value.kind === made.kind && value.items.length === made.items.length;
    return isSame
      ? { ...value, items: value.items.map((item, at) => perhaps(item, must(made.items[at]))) }
      : weakened(value);
  }
  if (value.type === "object" && made.type === "object")
    return {
      ...value,
      kind: value.kind === made.kind ? value.kind : undefined,
      entries: mapped(value.entries, (each, key) => perhaps(each, must(made.entries.get(key)))),
    };
  const isSame = value.type === "known" && made.type === "known" && value.value === made.value;
  return isSame ? value : weakened(value);
}

/**
 * The value that a condition takes, in the type that Terraform gives it together with the other. That
 * is certain only when the other is known, since one that fails can have any type.
 */
export function taken(value: Value, other: Value): Value {
  if (clash([value, other])) return { type: "some", of: [value] };
  const made = must(unify([value, other])[0]);
  return isKnown(other) ? made : perhaps(value, made);
}

/** Each distinct known item once; the others stay. */
export function distinct(items: readonly Value[]): readonly Value[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const json = toJson(item);
    if (json === undefined) return true;
    const text = jsonencode(json);
    if (seen.has(text)) return false;
    seen.add(text);
    return true;
  });
}

/**
 * The set of the items, which have one type: in the order that Terraform gives strings and numbers when
 * all are known. For others it promises none.
 */
export function asSet(items: readonly Value[]): Value {
  const unique = distinct(items);
  const scalars = unique.flatMap((item) => {
    const scalar = item.type === "known" ? item.value : textOf(item);
    return scalar === undefined || scalar === null ? [] : [[item, scalar] as const];
  });
  if (scalars.length < unique.length)
    return {
      type: "list",
      kind: "set",
      items: unique,
      ...(unique.length > 1 ? { unordered: true } : {}),
    };
  const isNumbers = scalars.every(([, value]) => typeof value === "number");
  return {
    type: "list",
    kind: "set",
    items: scalars
      .sort(([, a], [, b]) => (isNumbers ? Number(a) - Number(b) : compare(String(a), String(b))))
      .map(([item]) => item),
  };
}

/** A number as Terraform reads the text of one. */
export function numberOf(value: Value): Value {
  const text = textOf(value) ?? "";
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return known(Number(text) + 0);
  // Terraform also reads `1p3` and `Inf`.
  return /^[+-]?(?:inf|[\d.]+p[+-]?\d+)$/i.test(text) ? UNKNOWN : MISSING;
}

/** A string, a number or a boolean as another of these, or undefined when it certainly is none. */
function scalarAs(value: Value, type: string | undefined): Value | undefined {
  if (!isScalar(value) && !isText(value)) return undefined;
  const text = textOf(value);
  if (type === "string") return asText(value);
  const flag = type === "bool" ? truth(value) : undefined;
  if (flag !== undefined) return known(flag);
  if (type !== "number" || text === undefined) return undefined;
  const number = numberOf(value);
  return fails(number) ? undefined : number;
}

/** What `lookup` gives for a key that a map of the items does not have. */
export function fallbackOf(items: readonly Value[], fallback: Value): Value {
  const types = new Set(items.filter((item) => !isNull(item)).map(shapeOf));
  const [type] = types;
  // An empty map does not show the type of its items.
  if (types.size !== 1 || type === undefined) return hazy(fallback);
  if (isNull(fallback) || shapeOf(fallback) === undefined) return fallback;
  if (type === "list" || type === "object")
    return shapeOf(fallback) === type ? { type: "some", of: [fallback] } : MISSING;
  return scalarAs(fallback, type === "boolean" ? "bool" : type) ?? MISSING;
}

/** The type that an `optional(…)` of an object type has, and its default. */
const optionOf = (type: Expr): readonly [type: Expr | undefined, fallback: Expr | undefined] =>
  type.type === "call" && type.name === "optional"
    ? [type.args[0], type.args[1]]
    : [type, undefined];

/** The value of a variable of the type: what its `type` argument says, which `evaluate` reads defaults of. */
export function convert(
  value: Value,
  type: Expr | undefined,
  evaluate: (expression: Expr) => Value,
): Value {
  if (type === undefined || isNull(value)) return value;
  // `"string"`, `list` and `map` are how Terraform 0.11 wrote types.
  const name =
    type.type === "variable" || type.type === "call"
      ? type.name
      : type.type === "literal"
        ? String(type.value)
        : "";
  const [inner] = type.type === "call" ? type.args : [];
  const each = (items: readonly Value[]): readonly Value[] =>
    inner === undefined || (inner.type === "variable" && inner.name === "any")
      ? unify(items)
      : items.map((item) => convert(item, inner, evaluate));
  if (name === "any") return value;
  const scalar = scalarAs(value, name);
  if (scalar !== undefined) return scalar;
  if (value.type === "list") {
    if (name === "set") return asSet(each(value.items));
    if (name === "tuple" && inner?.type === "list" && inner.items.length === value.items.length)
      return tuple(value.items.map((item, at) => convert(item, inner.items[at], evaluate)));
    if (name === "list") return { ...value, kind: "list", items: each(value.items) };
  }
  if (value.type === "object") {
    if (name === "map") {
      const names = [...value.entries.keys()];
      return {
        type: "object",
        kind: "map",
        entries: new Map(
          each([...value.entries.values()]).map((item, at) => [names[at] ?? "", item]),
        ),
      };
    }
    if (name === "object" && inner?.type === "object")
      return {
        type: "object",
        kind: "object",
        entries: new Map(
          inner.entries.map(([key, wanted]) => {
            const attribute = textOf(evaluate(key)) ?? "";
            const [own, fallback] = optionOf(wanted);
            const given = value.entries.get(attribute);
            if (given !== undefined && !(isNull(given) && fallback !== undefined))
              return [attribute, convert(given, own, evaluate)];
            if (fallback !== undefined)
              return [attribute, convert(evaluate(fallback), own, evaluate)];
            return [attribute, own === wanted ? UNKNOWN : known(null)];
          }),
        ),
      };
  }
  return weakened(value);
}

/** Whether the collections in both certainly have the same types, so that their JSON tells if they are equal. */
export function sameTypes(a: Value, b: Value): boolean {
  if (a.type === "list" && b.type === "list")
    return (
      a.kind !== undefined &&
      a.kind === b.kind &&
      (a.items.length !== b.items.length ||
        // Two empty lists do not show the type of their items.
        ((a.kind === "tuple" || a.items.length > 0) &&
          a.items.every((item, index) => sameTypes(item, b.items[index] ?? UNKNOWN))))
    );
  if (a.type === "object" && b.type === "object")
    return (
      a.kind !== undefined &&
      a.kind === b.kind &&
      !(a.kind === "map" && a.entries.size + b.entries.size === 0) &&
      [...a.entries].every(([key, value]) => {
        const other = b.entries.get(key);
        return other === undefined || sameTypes(value, other);
      })
    );
  return true;
}

/** JSON with every number and boolean as the text of it. */
function loosened(json: Json): Json {
  if (Array.isArray(json)) return json.map(loosened);
  if (isJsonObject(json))
    return Object.fromEntries(Object.entries(json).map(([key, each]) => [key, loosened(each)]));
  return json === null ? null : String(json);
}

/** Whether the values are equal to Terraform, or undefined when that is not certain. */
export function areEqual(a: Value, b: Value): boolean | undefined {
  const [left, right] = [toJson(a), toJson(b)];
  if (left === undefined || right === undefined || !sameTypes(a, b)) return undefined;
  if (jsonencode(left) === jsonencode(right)) return true;
  // `1` and `"1"` differ, but the type of a variable can have made one the other.
  return jsonencode(loosened(left)) === jsonencode(loosened(right)) ? undefined : false;
}
