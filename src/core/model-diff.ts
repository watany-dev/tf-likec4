import { compare } from "./compare.js";

/** An element or relation of a model.c4, by what stays the same while the rest of it changes. */
type Entries = ReadonlyMap<string, string>;

interface Model {
  readonly elements: Entries;
  readonly relations: Entries;
}

const ELEMENT = /^ {4}(\w+) = (\w+) '((?:[^'\\]|\\.)*)' \{$/;
const RELATION = /^ +([\w.]+) -\[(\w+)\]-> ([\w.]+) \{$/;

const unquoted = (text: string) => text.replaceAll(/\\(.)/g, "$1");

/** Reads what `emit` wrote, by its lines; it is no reader of LikeC4. */
function modelIn(text: string): Model {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf("model {") + 1;
  const model = start === 0 ? [] : lines.slice(start, lines.indexOf("}", start));
  /** The quoted value after `name` in the block that opens at `at`. */
  const attribute = (at: number, name: string): string => {
    const close = `${/^ */.exec(model[at] ?? "")?.[0] ?? ""}}`;
    const body = model.slice(at, model.indexOf(close, at));
    const line = body.find((each) => each.trimStart().startsWith(`${name} '`)) ?? "";
    return unquoted(line.trim().slice(name.length + 2, -1));
  };
  const elements = new Map<string, string>();
  const relations = new Map<string, string>();
  let module = "";
  for (const [at, line] of model.entries()) {
    module = /^ {2}(\w+) = module '/.exec(line)?.[1] ?? module;
    const [, id, kind = "", title = ""] = ELEMENT.exec(line) ?? [];
    if (id !== undefined)
      elements.set(
        `${module}.${id}`,
        `${kind} ${JSON.stringify(unquoted(title))}, ${attribute(at, "tfAddress")}`,
      );
    const [, from, relation = "", to = ""] = RELATION.exec(line) ?? [];
    // Inside a module the ends are written without it.
    const full = (end: string) => (end.includes(".") ? end : `${module}.${end}`);
    if (from !== undefined)
      relations.set(
        `${full(from)} -> ${full(to)}`,
        `${relation} (${attribute(at, "via")}, ${attribute(at, "confidence")})`,
      );
  }
  return { elements, relations };
}

function section(title: string, before: Entries, after: Entries) {
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort(compare);
  const changed = keys.filter((key) => before.get(key) !== after.get(key));
  const added = changed.filter((key) => !before.has(key)).length;
  const removed = changed.filter((key) => !after.has(key)).length;
  const line = (sign: string, key: string, text: string | undefined) =>
    // A backtick could end the block that the lines are in.
    text === undefined ? [] : [`${sign} ${key}: ${text}`.replaceAll("`", "'")];
  return {
    isSame: changed.length === 0,
    summary: `${title}: ${added} added, ${removed} removed, ${changed.length - added - removed} changed.`,
    lines: [
      "",
      `### ${title}`,
      "",
      "```diff",
      ...changed.flatMap((key) => [
        ...line("-", key, before.get(key)),
        ...line("+", key, after.get(key)),
      ]),
      "```",
    ],
  };
}

/**
 * What a reader sees change between two texts of model.c4, as Markdown: elements by id with kind, title
 * and address, and relations by their ends with kind, via and confidence. An empty text is a diagram of
 * nothing.
 */
export function diffModels(before: string, after: string): string {
  const old = modelIn(before);
  const now = modelIn(after);
  const sections = [
    section("Elements", old.elements, now.elements),
    section("Relations", old.relations, now.relations),
  ];
  if (sections.every(({ isSame }) => isSame))
    return before === after
      ? "The diagram does not change."
      : "The elements and relations stay the same; evidence, frames or views change.";
  return [
    sections.map(({ summary }) => summary).join(" "),
    ...sections.flatMap(({ isSame, lines }) => (isSame ? [] : lines)),
  ].join("\n");
}
