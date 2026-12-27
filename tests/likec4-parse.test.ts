import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { LikeC4 } from "likec4";
import { describe, expect, it } from "vite-plus/test";
import type { Element, Root } from "../src/core/emit.js";
import { resourcePath } from "../src/core/ir.js";
import type { EdgeKind } from "../src/core/ir.js";
import { toId } from "../src/core/naming.js";
import { iconOf, KIND_STYLES, RELATION_STYLES } from "../src/core/registry.js";
import type { ElementKind, Icon } from "../src/core/registry.js";
import { AWS_TYPES } from "./aws-schema.js";
import { edge, emitText, pathIn, rootWith } from "./diagrams.js";

/** The keywords of the grammar, and the names that LikeC4 calls a "Reserved word" once it has parsed them. */
function likec4Words(): { readonly keywords: string[]; readonly reserved: string[] } {
  const entry = createRequire(import.meta.url).resolve("likec4");
  const code = readFileSync(join(dirname(entry), "chunks", "node.mjs"), "utf8");
  const words = [...code.matchAll(/"\$type":"Keyword","value":"([A-Za-z][A-Za-z0-9]*)"/g)];
  const reserved =
    /=\[((?:[`"']\w+[`"'],)*[`"']this[`"'](?:,[`"']\w+[`"'])*)\]/.exec(code)?.[1] ?? "";
  return {
    keywords: [...new Set(words.map((match) => match[1] as string))].sort(),
    reserved: reserved.match(/\w+/g) ?? [],
  };
}

async function errorsOf(source: string): Promise<string[]> {
  const likec4 = await LikeC4.fromSource(source);
  try {
    return likec4.getErrors().map((error) => `line ${error.line}: ${error.message}`);
  } finally {
    await likec4.dispose();
  }
}

/** The root module with other values for its element at an index. */
const withElement = (root: Root, more: Partial<Element>): Root => ({
  ...root,
  elements: root.elements.map((each, index) => (index === 0 ? { ...each, ...more } : each)),
});

describe("emitted model.c4 is accepted by the LikeC4 parser", () => {
  const words = likec4Words();
  const keywords = [...new Set([...words.keywords, ...words.reserved])];

  it("reads the keyword list from the installed LikeC4 grammar", () => {
    expect(words.keywords).toEqual(expect.arrayContaining(["model", "title", "tag", "views"]));
    expect(words.keywords.length).toBeGreaterThan(100);
    expect(words.reserved).toEqual(expect.arrayContaining(["it", "self", "super"]));
  });

  it("for elements, relation ends and root modules with every LikeC4 keyword as their id", async () => {
    const names = Object.fromEntries(keywords.map((word) => [word, "function" as const]));
    const root = rootWith("app", names);
    const rename = new Map(
      keywords.map((word) => [`aws_t.${word}`, { module: undefined, id: toId(word) }]),
    );
    const edges = keywords.slice(1).map((to, i) => edge(`app/${keywords[i]}`, `app/${to}`));
    expect(await errorsOf(emitText([root], edges, { config: { rename } }))).toEqual([]);
    const roots = keywords.map((word) => rootWith(word, { q: "queue" }));
    const across = keywords.slice(1).map((to, i) => edge(`${keywords[i]}/q`, `${to}/q`));
    expect(await errorsOf(emitText(roots, across))).toEqual([]);
  }, 120000);

  it("for text with quotes, backslashes, braces and control characters", async () => {
    const odd = "It's a \\ {x} ${y} // \r\n\tz";
    const root = withElement(rootWith("app", { a: "function", b: "bucket" }), {
      name: odd,
      address: `aws_t.${odd}`,
      types: [odd],
    });
    const text = emitText([root], [edge("app/a", "app/b", { evidence: [`Raw: ${odd}`] })], {
      config: {
        title: new Map([["app", odd]]),
        describe: new Map([["app", odd]]),
      },
      placements: [
        { environment: undefined, root: root.path, region: "r", elements: [pathIn("app", "a")] },
      ],
    });
    expect(text).not.toMatch(/[\r\t]/);
    expect(text).toContain("= function 'It\\'s a \\\\ {x} ${y} //    z' {");
    expect(await errorsOf(text)).toEqual([]);
  }, 60000);

  it("applies the color and shape of every element kind and the label, color and line of every relationship kind", async () => {
    const kinds = Object.keys(KIND_STYLES) as ElementKind[];
    const relationKinds = Object.keys(RELATION_STYLES) as EdgeKind[];
    const root = rootWith("app", Object.fromEntries(kinds.map((kind) => [`x${kind}`, kind])));
    const edges = relationKinds.map((kind, i) =>
      edge(`app/x${kinds[i]}`, `app/x${kinds[i + 1]}`, { kind }),
    );
    const text = emitText([root], edges);
    expect(await errorsOf(text)).toEqual([]);
    const likec4 = await LikeC4.fromSource(text);
    try {
      const model = await likec4.computedModel();
      const nodes = new Map(
        [...model.views()].flatMap((view) =>
          [...view.nodes()]
            .filter((node) => !node.isGroup())
            .map((node) => [String(node.id), node]),
        ),
      );
      expect(nodes.size).toBe(kinds.length + 1);
      for (const kind of kinds) {
        const node = nodes.get(`app.tX${kind}`);
        expect(node?.title).toBe(`x${kind}`);
        const { color, shape } = KIND_STYLES[kind];
        expect([node?.color, node?.shape]).toEqual([color, shape]);
      }
      const relations = [...model.relationships()];
      expect(relations).toHaveLength(edges.length);
      for (const relation of relations) {
        const { title, color, line } = RELATION_STYLES[relation.kind as EdgeKind];
        expect([relation.technology, relation.color, relation.line]).toEqual([title, color, line]);
      }
      const titles = Object.values(RELATION_STYLES).map((style) => style.title);
      expect(new Set(titles).size).toBe(titles.length);
      expect(titles).not.toContain("");
    } finally {
      await likec4.dispose();
    }
  }, 60000);

  it("for every icon that a type of the aws provider has, and rejects one that LikeC4 does not bundle", async () => {
    const icons = [...new Set([...AWS_TYPES.keys()].flatMap((type) => iconOf(type) ?? []))];
    expect(icons.length).toBeGreaterThan(50);
    const withIcons = (list: readonly Icon[]): Root => ({
      root: "app",
      path: resourcePath("app"),
      elements: list.flatMap((icon, i) =>
        rootWith("app", { [`e${i}`]: "resource" }).elements.map((each) => ({ ...each, icon })),
      ),
    });
    expect(await errorsOf(emitText([withIcons(icons)]))).toEqual([]);
    expect(await errorsOf(emitText([withIcons(["aws:not-a-real-icon" as Icon])]))).toEqual([
      expect.stringMatching(/not-a-real-icon/),
    ]);
  }, 60000);
});
