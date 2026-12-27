import { compare } from "./compare.js";
import { must } from "./must.js";

/** What is shown of each element or relation, by its name. */
type Entries = ReadonlyMap<string, string>;

interface Model {
  readonly elements: Entries;
  readonly relations: Entries;
}

const MODULE = /^ {2}(\w+) = module '/;
/** In its module, or deeper in the boxes of module calls, whose ids have a `-`. */
const ELEMENT = /^ {4,}(\w+) = (\w+) '((?:[^'\\]|\\.)*)' \{$/;
const RELATION = /^ +([\w.]+) -\[(\w+)\]-> ([\w.]+) \{$/;
const METADATA = /^ +(tfAddress|via|confidence) '((?:[^'\\]|\\.)*)'$/;
const DESCRIPTION = /^ {6,}description '((?:[^'\\]|\\.)*)'$/;

const unquoted = (text: string) => text.replaceAll(/\\(.)/g, "$1");

/** Reads what `emit` wrote, by its lines; it is no reader of LikeC4. */
function modelIn(text: string): Model {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf("model {");
  const elements = new Map<string, string>();
  const relations = new Map<string, string>();
  let module = "";
  let description = "";
  /** Adds to the element or relation that the lines are in. */
  let add: (part: string) => void = () => {};
  const open = (into: Map<string, string>, name: string, shown: string) => {
    const parts = [shown];
    add = (part) => {
      parts.push(part);
      into.set(name, parts.join(", "));
    };
  };
  for (const line of lines.slice(start, lines.indexOf("}", start))) {
    module = MODULE.exec(line)?.[1] ?? module;
    // Inside a module the ends are written without it.
    const full = (id: string) => (id.includes(".") ? id : `${module}.${id}`);
    const element = ELEMENT.exec(line);
    if (element !== null) {
      const [id, kind, title] = element.slice(1).map(unquoted);
      open(elements, full(must(id)), `${must(kind)} ${JSON.stringify(title)}`);
    }
    const relation = RELATION.exec(line);
    if (relation !== null) {
      const [from, kind, to] = relation.slice(1);
      open(relations, `${full(must(from))} -> ${full(must(to))}`, must(kind));
    }
    const described = DESCRIPTION.exec(line);
    if (described !== null) description = unquoted(must(described[1]));
    const metadata = METADATA.exec(line);
    if (metadata !== null) {
      const value = unquoted(must(metadata[2]));
      add(value);
      // One that no `describe` gives is the type and name that end the address.
      if (metadata[1] === "tfAddress" && description !== value.split(".").slice(-2).join("."))
        add(JSON.stringify(description));
    }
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
 * What a reader sees change between two texts of model.c4, as Markdown: elements by id with kind, title,
 * address and what `describe` says, and relations by their ends with kind, via and confidence. An empty
 * text is a diagram of nothing.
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
      : "The elements and relations stay the same; modules, types, icons, evidence, frames or views change.";
  return [
    sections.map(({ summary }) => summary).join(" "),
    ...sections.flatMap(({ isSame, lines }) => (isSame ? [] : lines)),
  ].join("\n");
}
