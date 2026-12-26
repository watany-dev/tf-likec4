import { compare } from "./compare.js";
import { jsonOf } from "./ir.js";
import {
  fromJson,
  isKnown,
  known,
  parsedJson,
  textOf,
  textValue,
  toJson,
  UNKNOWN,
  unknownFrom,
} from "./value.js";
import type { Scalar, Value } from "./value.js";

type Items = readonly (readonly [key: Value, item: Value])[];
type ItemsOf = (value: Value) => Items | undefined;

/** The keys and items of a list, or of an object by its keys; undefined for what is not known to be one. */
export function iterate(value: Value): Items | undefined {
  if (value.type === "list") return value.items.map((item, index) => [known(index), item]);
  if (value.type === "object")
    return [...value.entries]
      .sort(([a], [b]) => compare(a, b))
      .map(([key, item]) => [known(key), item]);
  return undefined;
}

/** A condition: a boolean, or text of one. */
export function truth(value: Value): boolean | undefined {
  const text = textOf(value);
  return text === "true" ? true : text === "false" ? false : undefined;
}

const isNull = (value: Value | undefined) => value?.type === "known" && value.value === null;
const isBlank = (value: Value) => isNull(value) || textOf(value) === "";

const list = (items: readonly Value[]): Value => ({ type: "list", items });

/** What any function may give: something made from its arguments. */
const madeFrom = (args: readonly Value[]): Value =>
  args.length === 0 ? UNKNOWN : { type: "some", of: args };

/** Runs `apply` on the texts of the arguments when all of them are known. */
const onTexts =
  (apply: (...texts: string[]) => Scalar | undefined) =>
  (args: readonly Value[]): Value => {
    const texts = args.map(textOf);
    if (!texts.every((text) => text !== undefined))
      return textValue(args.filter((arg) => !isKnown(arg)));
    const result = apply(...texts);
    return result === undefined ? UNKNOWN : known(result);
  };

/** The letters of a text as Terraform counts them: with the marks that combine with each. */
const lettersOf = (text: string): readonly string[] =>
  Array.from(
    new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text),
    ({ segment }) => segment,
  );

const VERB = /(%[-+ #0]*\d*(?:\.\d+)?[a-zA-Z%])/;

/** What a verb of `format` makes of an argument: all of its text, or else something of it. */
function formatted(verb: string, arg: Value): Value {
  if (/^%[sdv]$/.test(verb)) return arg;
  const [, zeros] = /^%0(\d+)d$/.exec(verb) ?? [];
  const text = textOf(arg);
  return zeros !== undefined && text !== undefined && /^\d+$/.test(text)
    ? known(text.padStart(Number(zeros), "0"))
    : madeFrom([arg]);
}

function format([pattern = UNKNOWN, ...args]: readonly Value[]): Value {
  const text = textOf(pattern);
  if (text === undefined) return madeFrom([pattern, ...args]);
  let next = 0;
  return textValue(
    text.split(VERB).map((part, index) => {
      if (index % 2 === 0) return known(part);
      return part.endsWith("%") ? known("%") : formatted(part, args[next++] ?? UNKNOWN);
    }),
  );
}

/** `format` for each item of the lists, which the arguments that are none have in every one. */
function formatlist([pattern = UNKNOWN, ...args]: readonly Value[]): Value {
  const lengths = args.flatMap((arg) => (arg.type === "list" ? [arg.items.length] : []));
  const [length] = lengths;
  const isScalar = (arg: Value) => arg.type === "known" || arg.type === "text";
  return length === undefined || !args.every((arg) => arg.type === "list" || isScalar(arg))
    ? madeFrom([pattern, ...args])
    : list(
        Array.from({ length }, (_, index) =>
          format([
            pattern,
            ...args.map((arg) => (arg.type === "list" ? (arg.items[index] ?? UNKNOWN) : arg)),
          ]),
        ),
      );
}

function flatten(items: readonly Value[]): readonly Value[] {
  return items.flatMap((item) => (item.type === "list" ? flatten(item.items) : [item]));
}

/** Each distinct known item once, as in a set; the others stay. */
function distinct(items: readonly Value[]): readonly Value[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const json = toJson(item);
    if (json === undefined) return true;
    const text = JSON.stringify(json);
    if (seen.has(text)) return false;
    seen.add(text);
    return true;
  });
}

/** As a set: in the order that Terraform gives strings and numbers, when all are known. */
function asSet(items: readonly Value[]): readonly Value[] {
  const unique = distinct(items);
  const scalars = unique.flatMap((item) => {
    const scalar = item.type === "known" ? item.value : textOf(item);
    return scalar === undefined || scalar === null ? [] : [[item, scalar] as const];
  });
  if (scalars.length < unique.length) return unique;
  const isNumbers = scalars.every(([, value]) => typeof value === "number");
  return scalars
    .sort(([, a], [, b]) => (isNumbers ? Number(a) - Number(b) : compare(String(a), String(b))))
    .map(([item]) => item);
}

/** The items of every argument, one after the other, or undefined when one is no known collection. */
function joined(args: readonly Value[], itemsOf: ItemsOf): Value[] | undefined {
  const all = args.map(itemsOf);
  return all.every((items) => items !== undefined)
    ? all.flatMap((items) => items.map(([, item]) => item))
    : undefined;
}

const onItems =
  (apply: (items: readonly Value[]) => Value) =>
  (args: readonly Value[], itemsOf: ItemsOf): Value => {
    const items = joined(args, itemsOf);
    return items === undefined ? madeFrom(args) : apply(items);
  };

/** A known value as `as`, but null as itself. */
const converted = (value: Value, as: Scalar | undefined): Value =>
  isNull(value) ? value : as === undefined || Number.isNaN(as) ? UNKNOWN : known(as);

const same: Fn = ([value = UNKNOWN]) => value;

function merge(args: readonly Value[]): Value {
  const objects = args.filter((arg) => !isNull(arg));
  const entries = new Map<string, Value>();
  for (const each of objects) {
    if (each.type !== "object") return madeFrom(objects);
    for (const [key, value] of each.entries) entries.set(key, value);
  }
  return { type: "object", entries };
}

/** The first argument that `skips` does not skip, when nothing before it may be the one. */
const first =
  (skips: (value: Value) => boolean, unsure: (value: Value) => boolean): Fn =>
  (args) => {
    const left = args.filter((arg) => !skips(arg));
    const [chosen] = left;
    return chosen === undefined || unsure(chosen) ? madeFrom(left) : chosen;
  };

function product(lists: readonly (readonly Value[])[]): readonly Value[] {
  return lists
    .reduce<readonly (readonly Value[])[]>(
      (rows, items) => rows.flatMap((row) => items.map((item) => [...row, item])),
      [[]],
    )
    .map(list);
}

/** Larger than any use, so that a wrong number does not fill the memory. */
const MAX_RANGE = 1024;

function range(args: readonly Value[]): Value {
  const numbers = args.map((arg) => Number(textOf(arg) ?? Number.NaN));
  const [start = 0, limit = 0, step = start <= limit ? 1 : -1] =
    numbers.length === 1 ? [0, ...numbers] : numbers;
  const length = Math.max(0, Math.ceil((limit - start) / step));
  return Number.isFinite(length) && length <= MAX_RANGE
    ? list(Array.from({ length }, (_, index) => known(start + index * step)))
    : UNKNOWN;
}

type Fn = (args: readonly Value[], itemsOf: ItemsOf) => Value;

/** The functions that keep apart what each part of a value refers to, or that names are made with. */
const FUNCTIONS: ReadonlyMap<string, Fn> = new Map<string, Fn>([
  ["jsonencode", ([of = UNKNOWN]) => ({ type: "json", of })],
  [
    "jsondecode",
    ([text = UNKNOWN]) => {
      const value = parsedJson(text);
      if (value !== undefined) return value;
      const json = textOf(text);
      if (json === undefined) return madeFrom([text]);
      try {
        return fromJson(jsonOf(json));
      } catch {
        return UNKNOWN;
      }
    },
  ],
  ...["sensitive", "nonsensitive", "ephemeralasnull", "tomap", "toobject"].map(
    (name) => [name, same] as const,
  ),
  ["tostring", ([of = UNKNOWN]) => (isNull(of) ? of : textValue([of]))],
  ["tonumber", ([of = UNKNOWN]) => (isKnown(of) ? converted(of, Number(textOf(of))) : of)],
  ["tobool", ([of = UNKNOWN]) => (isKnown(of) ? converted(of, truth(of)) : of)],
  ["merge", merge],
  ["concat", onItems(list)],
  ["tolist", onItems(list)],
  ["flatten", onItems((items) => list(flatten(items)))],
  ["toset", onItems((items) => list(asSet(items)))],
  ["setunion", onItems((items) => list(asSet(items)))],
  ["distinct", onItems((items) => list(distinct(items)))],
  ["compact", onItems((items) => list(items.filter((item) => !isBlank(item))))],
  ["values", onItems(list)],
  [
    "keys",
    ([of = UNKNOWN], itemsOf) => {
      const items = itemsOf(of);
      return items === undefined ? madeFrom([of]) : list(items.map(([key]) => key));
    },
  ],
  [
    "one",
    onItems((items) => {
      const [only] = items;
      return only === undefined ? known(null) : items.length === 1 ? only : madeFrom(items);
    }),
  ],
  [
    "length",
    ([of = UNKNOWN], itemsOf) => {
      const text = textOf(of);
      const length = text === undefined ? itemsOf(of)?.length : lettersOf(text).length;
      return length === undefined ? UNKNOWN : known(length);
    },
  ],
  [
    "lookup",
    ([of = UNKNOWN, key = UNKNOWN, ...fallback]) => {
      const name = textOf(key);
      if (of.type !== "object" || name === undefined) return madeFrom([of, ...fallback]);
      return of.entries.get(name) ?? fallback[0] ?? UNKNOWN;
    },
  ],
  [
    "element",
    ([of = UNKNOWN, index = UNKNOWN], itemsOf) => {
      const items = itemsOf(of);
      const at = Number(textOf(index) ?? Number.NaN);
      return items === undefined || items.length === 0 || !Number.isInteger(at)
        ? madeFrom([of])
        : (items.at(at % items.length)?.[1] ?? UNKNOWN);
    },
  ],
  ["coalesce", first(isBlank, (value) => value.type === "some" || value.type === "unknown")],
  [
    "try",
    first(
      (value) => value.type === "unknown",
      (value) => value.type === "some",
    ),
  ],
  [
    "contains",
    ([of = UNKNOWN, item = UNKNOWN], itemsOf) => {
      const items = itemsOf(of)?.map(([, each]) => toJson(each));
      const wanted = toJson(item);
      return items === undefined || wanted === undefined || items.includes(undefined)
        ? UNKNOWN
        : known(items.some((each) => JSON.stringify(each) === JSON.stringify(wanted)));
    },
  ],
  [
    "zipmap",
    ([names = UNKNOWN, values = UNKNOWN], itemsOf) => {
      const keys = itemsOf(names)?.map(([, key]) => textOf(key));
      const items = itemsOf(values);
      if (keys === undefined || items === undefined || keys.length !== items.length)
        return madeFrom([values]);
      const entries = new Map<string, Value>();
      for (const [index, key] of keys.entries()) {
        const item = items[index]?.[1];
        if (key === undefined || item === undefined) return madeFrom([values]);
        entries.set(key, item);
      }
      return { type: "object", entries };
    },
  ],
  [
    "setproduct",
    (args, itemsOf) => {
      const lists = args.map((arg) => itemsOf(arg)?.map(([, item]) => item));
      return lists.every((items) => items !== undefined) ? list(product(lists)) : madeFrom(args);
    },
  ],
  ["range", range],
  ["format", format],
  ["formatlist", formatlist],
  ["reverse", onItems((items) => list(items.toReversed()))],
  [
    "sort",
    onItems((items) =>
      items.every(isKnown)
        ? list(items.toSorted((a, b) => compare(textOf(a) ?? "", textOf(b) ?? "")))
        : madeFrom(items),
    ),
  ],
  [
    "slice",
    ([of = UNKNOWN, ...ends], itemsOf) => {
      const items = itemsOf(of)?.map(([, item]) => item);
      const [from, to] = ends.map(textOf);
      return items === undefined || from === undefined || to === undefined
        ? madeFrom([of])
        : list(items.slice(Number(from), Number(to)));
    },
  ],
  [
    "join",
    ([separator = UNKNOWN, ...lists], itemsOf) => {
      const items = joined(lists, itemsOf);
      return items === undefined
        ? madeFrom(lists)
        : textValue(items.flatMap((item, index) => (index === 0 ? [item] : [separator, item])));
    },
  ],
  [
    "split",
    ([separator = UNKNOWN, text = UNKNOWN]) => {
      const [by, whole] = [textOf(separator), textOf(text)];
      return by === undefined || whole === undefined
        ? madeFrom([text])
        : list(whole.split(by).map(known));
    },
  ],
  ["lower", onTexts((text = "") => text.toLowerCase())],
  ["upper", onTexts((text = "") => text.toUpperCase())],
  ["startswith", onTexts((text = "", prefix = "") => text.startsWith(prefix))],
  ["endswith", onTexts((text = "", suffix = "") => text.endsWith(suffix))],
  [
    "substr",
    onTexts((text = "", offset = "", length = "") => {
      const letters = lettersOf(text);
      const start = Number(offset) < 0 ? letters.length + Number(offset) : Number(offset);
      const end = Number(length) < 0 ? letters.length : start + Number(length);
      return letters.slice(start, end).join("");
    }),
  ],
  ["trimspace", onTexts((text = "") => text.trim())],
  [
    "trimprefix",
    onTexts((text = "", prefix = "") =>
      text.startsWith(prefix) ? text.slice(prefix.length) : text,
    ),
  ],
  [
    "trimsuffix",
    onTexts((text = "", suffix = "") =>
      suffix !== "" && text.endsWith(suffix) ? text.slice(0, -suffix.length) : text,
    ),
  ],
  [
    "replace",
    // A pattern between slashes is a regular expression of Go, which is not one of JavaScript.
    onTexts((text = "", from = "", to = "") =>
      /^\/.*\/$/s.test(from) ? undefined : text.replaceAll(from, () => to),
    ),
  ],
]);

/** The value of a call; one of a function that is not in the table is made from some of its arguments. */
export function callFunction(name: string, args: readonly Value[], itemsOf: ItemsOf): Value {
  const value = (FUNCTIONS.get(name.replace(/^core::/, "")) ?? madeFrom)(args, itemsOf);
  return value.type === "unknown" ? unknownFrom(args) : value;
}
