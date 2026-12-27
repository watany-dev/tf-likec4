import { compare } from "./compare.js";
import { jsonOf } from "./ir.js";
import { must } from "./must.js";
import {
  fails,
  fromJson,
  isBinary,
  isKnown,
  isNull,
  known,
  MISSING,
  objectOf,
  parsedJson,
  textOf,
  textValue,
  truth,
  tuple,
  UNKNOWN,
  unknownFrom,
} from "./value.js";
import type { Scalar, Value } from "./value.js";
import { trimEnd, trimStart } from "./white-space.js";
import { areEqual, asSet, clash, distinct, fallbackOf, numberOf, unify } from "./types.js";

type Items = readonly (readonly [key: Value, item: Value])[];
type ItemsOf = (value: Value) => Items | undefined;

/**
 * The keys and items of a list, of a set, whose items are their own keys, or of an object by its keys;
 * undefined for what is not known to be one.
 */
export function iterate(value: Value): Items | undefined {
  if (value.type === "list") {
    const { kind, unordered } = value;
    return value.items.map((item, index) => [
      kind === "set" ? item : kind === undefined || unordered === true ? UNKNOWN : known(index),
      item,
    ]);
  }
  if (value.type === "object")
    return [...value.entries]
      .sort(([a], [b]) => compare(a, b))
      .map(([key, item]) => [known(key), item]);
  return undefined;
}

const isBlank = (value: Value) => isNull(value) || textOf(value) === "";

const list = (items: readonly Value[]): Value => ({ type: "list", kind: "list", items });

/** The items as text, which some functions give whatever they get. */
const texts = (items: readonly Value[]) =>
  items.map((item) => (isKnown(item) ? toText(item) : item));
const toText = (value: Value): Value => (isNull(value) ? value : textValue([value]));

/** The items in a collection of the kind of `like`, a set in its order as a list. */
const listLike = (like: Value, items: readonly Value[]): Value =>
  like.type !== "list"
    ? tuple(items)
    : { ...like, kind: like.kind === "set" ? "list" : like.kind, items };

const isUnordered = (value: Value): boolean =>
  value.type === "list" && (value.unordered === true || value.items.some(isUnordered));

/** What any function may give: something made from its arguments. */
const madeFrom = (args: readonly Value[]): Value =>
  args.length === 0 ? UNKNOWN : { type: "some", of: args };

const isCollection = ({ type }: Value): boolean => type === "list" || type === "object";

/**
 * Runs `apply` on the texts of the arguments, one for each of its own, when all of them are known;
 * `made` is what it gives of those that are not.
 */
const onTexts =
  (apply: (...texts: string[]) => Scalar | undefined, made = textValue) =>
  (args: readonly Value[]): Value => {
    // Terraform fails without an argument, with one too many, and on null or a collection.
    if (args.length !== apply.length) return MISSING;
    const texts = args.map(textOf);
    if (
      args.some((arg, index) => isCollection(arg) || (isKnown(arg) && texts[index] === undefined))
    )
      return MISSING;
    if (!texts.every((text) => text !== undefined))
      return made(args.filter((arg) => !isKnown(arg)));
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
  const text = textOf(arg);
  if (!verb.endsWith("d") || text === undefined)
    return /^%[sdv]$/.test(verb) ? arg : madeFrom([arg]);
  if (!/^-?\d+$/.test(text))
    return fails(numberOf(arg)) || !Number.isInteger(Number(text)) ? MISSING : madeFrom([arg]);
  // The number that the text says: `007` is 7.
  const digits = String(BigInt(text));
  if (verb === "%d") return known(digits);
  const [, zeros] = /^%0(\d+)d$/.exec(verb) ?? [];
  return zeros !== undefined && !digits.startsWith("-")
    ? known(digits.padStart(Number(zeros), "0"))
    : madeFrom([arg]);
}

function format([pattern = UNKNOWN, ...args]: readonly Value[]): Value {
  const text = textOf(pattern);
  const pieces = text?.split(VERB) ?? [];
  // `%[1]s` and `%*d` are not read.
  if (text === undefined || pieces.some((piece, index) => index % 2 === 0 && piece.includes("%")))
    return madeFrom([pattern, ...args]);
  let next = 0;
  const parts = pieces.map((part, index) => {
    if (index % 2 === 0) return known(part);
    return part.endsWith("%") ? known("%") : formatted(part, args[next++] ?? MISSING);
  });
  return next < args.length ? MISSING : textValue(parts);
}

/** `format` for each item of the lists, which the arguments that are none have in every one. */
function formatlist([pattern = UNKNOWN, ...args]: readonly Value[]): Value {
  const lengths = args.flatMap((arg) => (arg.type === "list" ? [arg.items.length] : []));
  const [length] = lengths;
  if (new Set(lengths).size > 1) return MISSING;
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

/** The items of every argument, one after the other, or undefined when one is no known collection. */
function joined(args: readonly Value[], itemsOf: ItemsOf): Value[] | undefined {
  const all = args.map(itemsOf);
  return all.every((items) => items !== undefined)
    ? all.flatMap((items) => items.map(([, item]) => item))
    : undefined;
}

const onItems =
  (apply: (items: readonly Value[], args: readonly Value[]) => Value) =>
  (args: readonly Value[], itemsOf: ItemsOf): Value => {
    const items = joined(args, itemsOf);
    return items === undefined ? madeFrom(args) : apply(items, args);
  };

/** An item for the type of an empty list that has one, which its items do not tell. */
const untold = (args: readonly Value[]): readonly Value[] =>
  args.some((arg) => arg.type === "list" && arg.kind !== "tuple" && arg.items.length === 0)
    ? [UNKNOWN]
    : [];

/** Runs `apply` on the items as Terraform converts them to one type, which it fails without. */
const ofOneType = (apply: (items: readonly Value[]) => Value) =>
  onItems((items) => {
    if (clash(items)) return MISSING;
    // Beside a collection, a null with no type fails and one with a type does not.
    return items.some(isNull) && items.some(isCollection) ? madeFrom(items) : apply(unify(items));
  });

/** A known value as what `read` makes of it, but null as itself. */
const converting =
  (read: (value: Value) => Value): Fn =>
  ([of = UNKNOWN]) =>
    isNull(of) || !isKnown(of) ? of : read(of);

/** `apply`, but null for null. */
const orNull =
  (apply: Fn): Fn =>
  (args, itemsOf) =>
    args.length === 1 && args.every(isNull) ? known(null) : apply(args, itemsOf);

function flagOf(value: Value): Value {
  const flag = truth(value);
  return flag === undefined ? MISSING : known(flag);
}

const same: Fn = ([value = UNKNOWN]) => value;

function merge(args: readonly Value[]): Value {
  const objects = args.filter((arg) => !isNull(arg));
  const entries = new Map<string, Value>();
  for (const each of objects) {
    if (each.type !== "object") return madeFrom(objects);
    for (const [key, value] of each.entries) entries.set(key, value);
  }
  const kinds = new Set(objects.map((each) => each.type === "object" && each.kind));
  return kinds.has(undefined) || (kinds.size === 1 && kinds.has("map"))
    ? { type: "object", entries }
    : objectOf(entries);
}

/** The first argument that `skips` does not skip, without which Terraform fails, when it is certain. */
const first =
  (skips: (value: Value) => boolean, unsure: (value: Value) => boolean): Fn =>
  (args) => {
    const left = args.filter((arg) => !skips(arg));
    const [chosen] = left;
    if (chosen === undefined) return MISSING;
    return unsure(chosen) ? madeFrom(left) : chosen;
  };

function product(lists: readonly (readonly Value[])[]): readonly Value[] {
  return lists
    .reduce<readonly (readonly Value[])[]>(
      (rows, items) => rows.flatMap((row) => items.map((item) => [...row, item])),
      [[]],
    )
    .map(tuple);
}

/** Terraform fails on a longer one. */
const MAX_RANGE = 1024;

function range(args: readonly Value[]): Value {
  const given = args.map((arg) => (isKnown(arg) ? numberOf(arg) : arg));
  if (args.length === 0 || args.length > 3 || given.some(fails)) return MISSING;
  const numbers = given.map((arg) => Number(textOf(arg) ?? Number.NaN));
  if (!numbers.every(isBinary)) return UNKNOWN;
  const [start = 0, limit = 0, step = start <= limit ? 1 : -1] =
    numbers.length === 1 ? [0, ...numbers] : numbers;
  if (start === limit) return list([]);
  // A step of 0, or away from the limit, never gets there.
  if (step === 0 || step < 0 === start < limit) return MISSING;
  const length = Math.ceil((limit - start) / step);
  return length > MAX_RANGE
    ? MISSING
    : list(Array.from({ length }, (_, index) => known(start + index * step)));
}

/** A whole number, NaN for a value that is certainly none, or undefined when it is not known. */
function wholeOf(value: Value): number | undefined {
  if (!isKnown(value)) return undefined;
  const number = Number(textOf(numberOf(value)));
  return Number.isInteger(number) ? number : Number.NaN;
}

type Fn = (args: readonly Value[], itemsOf: ItemsOf) => Value;

/** The letters of a text as Unicode numbers them, each changed alone. */
const eachLetter = (text: string, change: (letter: string) => string) =>
  Array.from(text, change).join("");

function uppercase(text: string): string | undefined {
  // JavaScript has two letters for these, and not the one that Unicode has too.
  if (/[\u1f80-\u1fff]/.test(text)) return undefined;
  return eachLetter(text, (letter) => {
    const upper = letter.toUpperCase();
    return upper.length === letter.length ? upper : letter;
  });
}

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
  ...["sensitive", "nonsensitive", "ephemeralasnull"].map((name) => [name, same] as const),
  [
    "tomap",
    ([of = UNKNOWN]) => {
      if (of.type !== "object") return of;
      if (clash([...of.entries.values()])) return MISSING;
      const items = unify([...of.entries.values()]);
      const keys = [...of.entries.keys()];
      return {
        type: "object",
        kind: "map",
        entries: new Map(items.map((item, index) => [keys[index] ?? "", item])),
      };
    },
  ],
  [
    "tostring",
    ([of = UNKNOWN]) => (isNull(of) ? of : isCollection(of) ? MISSING : textValue([of])),
  ],
  ["tonumber", converting(numberOf)],
  ["tobool", converting(flagOf)],
  ["merge", merge],
  [
    "concat",
    onItems((items, args) => {
      const kinds = new Set(args.map((arg) => (arg.type === "list" ? arg.kind : undefined)));
      if (kinds.has("set")) return MISSING;
      if (kinds.has("tuple") || clash(items)) return tuple(items);
      const made = unify([...items, ...untold(args)]).slice(0, items.length);
      return kinds.has(undefined) ? { type: "list", items: made } : list(made);
    }),
  ],
  ["tolist", orNull(ofOneType(list))],
  ["flatten", onItems((items) => tuple(flatten(items)))],
  ["toset", orNull(ofOneType(asSet))],
  [
    "setunion",
    onItems((items, args) =>
      clash(items) ? MISSING : asSet(unify([...items, ...untold(args)]).slice(0, items.length)),
    ),
  ],
  ["distinct", ofOneType((items) => list(distinct(items)))],
  ["compact", onItems((items) => list(texts(items.filter((item) => !isBlank(item)))))],
  [
    "values",
    onItems((items, [of = UNKNOWN]) => {
      if (of.type !== "object" || of.kind === undefined) return { type: "list", items };
      return of.kind === "map" ? list(items) : tuple(items);
    }),
  ],
  [
    "keys",
    ([of = UNKNOWN], itemsOf) => {
      const items = itemsOf(of);
      if (items === undefined) return madeFrom([of]);
      const kind = of.type === "object" ? of.kind : undefined;
      return {
        type: "list",
        kind: kind && (kind === "map" ? "list" : "tuple"),
        items: items.map(([key]) => key),
      };
    },
  ],
  [
    "one",
    onItems((items) => {
      const [only] = items;
      if (only === undefined) return known(null);
      return items.length === 1 ? only : isKnown(tuple(items)) ? MISSING : madeFrom(items);
    }),
  ],
  [
    "length",
    ([of = UNKNOWN], itemsOf) => {
      if (isUnordered(of)) return UNKNOWN;
      if (of.type === "known" && typeof of.value !== "string") return MISSING;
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
      const found = of.entries.get(name);
      const [otherwise = MISSING] = fallback;
      if (of.kind === "object" || fallback.length === 0) return found ?? otherwise;
      const other = fallbackOf(of.kind === undefined ? [] : [...of.entries.values()], otherwise);
      // Terraform converts the fallback even when it does not need it.
      return fails(other) && !fails(otherwise) ? MISSING : (found ?? other);
    },
  ],
  [
    "element",
    ([of = UNKNOWN, index = UNKNOWN], itemsOf) => {
      const items = itemsOf(of);
      const at = wholeOf(index);
      if (of.type === "list" && of.kind === "set") return MISSING;
      if (items === undefined || at === undefined || isUnordered(of)) return madeFrom([of]);
      return items.length === 0 ? MISSING : must(items.at(at % items.length))[1];
    },
  ],
  [
    "coalesce",
    (args, itemsOf) =>
      clash(args) && !args.some(isCollection)
        ? // Beside a null with no type Terraform converts nothing, and gives the first.
          args.some(isNull)
          ? madeFrom(args.filter((arg) => !isBlank(arg)))
          : MISSING
        : first(
            isBlank,
            // Of collections of several types Terraform can skip the first.
            (value) => value.type === "some" || value.type === "unknown" || isCollection(value),
          )(unify(args), itemsOf),
  ],
  ["try", first(fails, (value) => value.type === "some" || value.type === "unknown")],
  [
    "contains",
    ([of = UNKNOWN, item = UNKNOWN], itemsOf) => {
      const found = itemsOf(of)?.map(([, each]) => areEqual(each, item));
      return found === undefined || found.includes(undefined)
        ? UNKNOWN
        : known(found.includes(true));
    },
  ],
  [
    "zipmap",
    ([names = UNKNOWN, values = UNKNOWN], itemsOf) => {
      const keys = itemsOf(names)?.map(([, key]) => textOf(key));
      const items = itemsOf(values);
      if (
        keys === undefined ||
        items === undefined ||
        keys.length !== items.length ||
        isUnordered(names) ||
        isUnordered(values)
      )
        return madeFrom([values]);
      const entries = new Map<string, Value>();
      for (const [index, key] of keys.entries()) {
        const item = items[index]?.[1];
        if (key === undefined || item === undefined) return madeFrom([values]);
        entries.set(key, item);
      }
      const kind = values.type === "list" ? values.kind : undefined;
      return {
        type: "object",
        kind: kind === undefined ? undefined : kind === "tuple" ? "object" : "map",
        entries,
      };
    },
  ],
  [
    "setproduct",
    (args, itemsOf) => {
      if (args.length < 2) return MISSING;
      const lists = args.map((arg) => {
        const items = itemsOf(arg)?.map(([, item]) => item);
        return items && unify(items);
      });
      if (!lists.every((items) => items !== undefined)) return madeFrom(args);
      const kinds = args.map((arg) => (arg.type === "list" ? arg.kind : undefined));
      if (kinds.includes("set")) return asSet(product(lists));
      return {
        type: "list",
        kind: kinds.includes(undefined) ? undefined : "list",
        items: product(lists),
      };
    },
  ],
  ["range", range],
  ["format", format],
  ["formatlist", formatlist],
  ["reverse", onItems((items, [of = UNKNOWN]) => listLike(of, items.toReversed()))],
  [
    "sort",
    onItems((items) =>
      items.some(isNull)
        ? MISSING
        : items.every(isKnown)
          ? list(texts(items).toSorted((a, b) => compare(textOf(a) ?? "", textOf(b) ?? "")))
          : madeFrom(items),
    ),
  ],
  [
    "slice",
    ([of = UNKNOWN, ...ends], itemsOf) => {
      const items = itemsOf(of)?.map(([, item]) => item);
      const [from, to] = ends.map(wholeOf);
      if (ends.length !== 2 || (of.type === "list" && of.kind === "set")) return MISSING;
      if (items === undefined || from === undefined || to === undefined || isUnordered(of))
        return madeFrom([of]);
      return 0 <= from && from <= to && to <= items.length
        ? listLike(of, items.slice(from, to))
        : MISSING;
    },
  ],
  [
    "join",
    ([separator = UNKNOWN, ...lists], itemsOf) => {
      const items = joined(lists, itemsOf);
      return items === undefined || lists.some(isUnordered)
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
        : list((by === "" ? Array.from(whole) : whole.split(by)).map(known));
    },
  ],
  // Terraform maps each letter alone to one: İ to i, and ß to itself.
  [
    "lower",
    onTexts((text: string) =>
      eachLetter(text, (each) => each.toLowerCase().replace("i\u0307", "i")),
    ),
  ],
  ["upper", onTexts(uppercase)],
  ["startswith", onTexts((text: string, prefix: string) => text.startsWith(prefix), madeFrom)],
  ["endswith", onTexts((text: string, suffix: string) => text.endsWith(suffix), madeFrom)],
  [
    "substr",
    onTexts((text: string, offset: string, length: string) => {
      const letters = lettersOf(text);
      const [from, count] = [Number(offset), Number(length)];
      const rest = letters.slice(from < 0 ? Math.max(0, letters.length + from) : from);
      // After an offset from the end, Terraform takes a length of 0 for all of the rest too.
      const isAll = count < 0 || (count === 0 && from < 0);
      return (isAll ? rest : rest.slice(0, count)).join("");
    }),
  ],
  ["trimspace", onTexts((text: string) => trimEnd(trimStart(text)))],
  [
    "trimprefix",
    onTexts((text: string, prefix: string) =>
      text.startsWith(prefix) ? text.slice(prefix.length) : text,
    ),
  ],
  [
    "trimsuffix",
    onTexts((text: string, suffix: string) =>
      suffix !== "" && text.endsWith(suffix) ? text.slice(0, -suffix.length) : text,
    ),
  ],
  [
    "replace",
    // A pattern between slashes is a regular expression of Go, which is not one of JavaScript.
    onTexts((text: string, from: string, to: string) => {
      if (/^\/.*\/$/s.test(from)) return undefined;
      // Around each letter, of which JavaScript would halve those past U+FFFF.
      return from === "" ? ["", ...Array.from(text), ""].join(to) : text.replaceAll(from, () => to);
    }),
  ],
]);

/**
 * The arguments of the functions that have to be lists or objects, by the position of the first and
 * the last. Terraform fails on another value there, and most fail on null too.
 */
const COLLECTIONS = new Map<string, readonly [type: "list" | "object", from: number, to: number]>(
  Object.entries({
    compact: ["list", 0, 0],
    concat: ["list", 0, Infinity],
    contains: ["list", 0, 0],
    distinct: ["list", 0, 0],
    element: ["list", 0, 0],
    flatten: ["list", 0, 0],
    join: ["list", 1, Infinity],
    keys: ["object", 0, 0],
    lookup: ["object", 0, 0],
    one: ["list", 0, 0],
    reverse: ["list", 0, 0],
    setproduct: ["list", 0, Infinity],
    setunion: ["list", 0, Infinity],
    slice: ["list", 0, 0],
    sort: ["list", 0, 0],
    values: ["object", 0, 0],
    zipmap: ["list", 0, 1],
    // These take null too.
    merge: ["object", 0, Infinity],
    tolist: ["list", 0, 0],
    tomap: ["object", 0, 0],
    toset: ["list", 0, 0],
  }),
);
const NULLABLE: ReadonlySet<string> = new Set(["merge", "tolist", "tomap", "toset"]);

/** The arguments of the functions that have to be whole numbers, by the position of the first. */
const WHOLE: ReadonlyMap<string, number> = new Map([
  ["element", 1],
  ["slice", 1],
  ["substr", 1],
]);

/** Whether an argument of the function is certainly none that Terraform takes there. */
function isMistyped(name: string, args: readonly Value[]): boolean {
  const [type, from, to] = COLLECTIONS.get(name) ?? ["list", 0, -1];
  const others = [type === "list" ? "object" : "list", "known", "text", "json"];
  return args.some(
    (arg, index) =>
      (index >= from &&
        index <= to &&
        others.includes(arg.type) &&
        !(isNull(arg) && NULLABLE.has(name))) ||
      (index >= (WHOLE.get(name) ?? Infinity) && Number.isNaN(wholeOf(arg))),
  );
}

/** The value of a call; one of a function that is not in the table is made from some of its arguments. */
export function callFunction(name: string, args: readonly Value[], itemsOf: ItemsOf): Value {
  const own = name.replace(/^core::/, "");
  if (isMistyped(own, args)) return MISSING;
  const value = (FUNCTIONS.get(own) ?? madeFrom)(args, itemsOf);
  if (own !== "try" && (isKnown(value) || value.type === "unknown") && args.some(fails))
    return MISSING;
  if (value.type === "list" && value.kind !== "set" && own !== "sort" && args.some(isUnordered))
    return { ...value, unordered: true };
  return value.type === "unknown" && !fails(value) ? unknownFrom(args) : value;
}
