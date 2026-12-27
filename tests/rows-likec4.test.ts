import { join } from "node:path";
import { LikeC4 } from "likec4";
import { describe, expect, it } from "vite-plus/test";
import { FIXTURE_NAMES } from "../fixtures/fixtures.js";
import { edge, emitText, rootWith } from "./diagrams.js";
import { drawnViews } from "./likec4-rows.js";

const TIGHT = { direction: "TB", rankSep: 90, nodeSep: 50 };

async function drawn(text: string) {
  const likec4 = await LikeC4.fromSource(text);
  try {
    return { errors: likec4.getErrors(), views: await drawnViews(likec4) };
  } finally {
    await likec4.dispose();
  }
}

describe("rank rules agree with what LikeC4 draws", () => {
  it("in every element view of the fixture goldens, with tighter spacing", async () => {
    const ranked: string[] = [];
    for (const name of FIXTURE_NAMES) {
      const likec4 = await LikeC4.fromWorkspace(join("fixtures", name, "expected"));
      try {
        for (const view of await drawnViews(likec4)) {
          expect([name, view.id, view.ranks]).toEqual([name, view.id, view.expected]);
          expect(view.autoLayout).toEqual(TIGHT);
          if (view.ranks.length > 0) ranked.push(`${name}/${view.id}`);
        }
      } finally {
        await likec4.dispose();
      }
    }
    expect(ranked).toEqual(["audit-detection/index", "containers/index", "databases/index"]);
  }, 120000);

  it("moves 3 of 6 alarms into one topic below it in the alarms view", async () => {
    const alarms = ["A0", "A1", "A2", "A3", "A4", "A5"];
    const text = emitText(
      [rootWith("App", { Topic: "topic", ...Object.fromEntries(alarms.map((a) => [a, "alarm"])) })],
      alarms.map((alarm) => edge(`App/${alarm}`, "App/Topic")),
    );
    expect(text).toContain(
      [
        "  view alarms of app {",
        "    title 'Alarms'",
        "    include app.* where kind is alarm",
        "    include app.* -> * where source.kind is alarm",
        "    include * -> app.* where target.kind is alarm",
        "    rank sink {",
        "      app.tA3,",
        "      app.tA4,",
        "      app.tA5",
        "    }",
        "    autoLayout TopBottom 90 50",
        "  }",
      ].join("\n"),
    );
    const { errors, views } = await drawn(text);
    expect(errors).toEqual([]);
    const view = views.find(({ id }) => id === "alarms");
    expect(view?.ranks).toEqual([{ type: "sink", nodes: ["app.tA3", "app.tA4", "app.tA5"] }]);
    expect(view?.ranks).toEqual(view?.expected);
    expect(view?.leaves).toEqual(expect.arrayContaining(["app.tA3", "app.tA4", "app.tA5"]));
  }, 60000);

  it("moves 3 of 6 buckets that one function writes to above it in the module's view", async () => {
    const buckets = ["B0", "B1", "B2", "B3", "B4", "B5"];
    const text = emitText(
      [
        rootWith("App", {
          Fn: "function",
          ...Object.fromEntries(buckets.map((b) => [b, "bucket"])),
        }),
      ],
      buckets.map((bucket) => edge("App/Fn", `App/${bucket}`)),
    );
    const { errors, views } = await drawn(text);
    expect(errors).toEqual([]);
    expect(views.map(({ id, ranks }) => [id, ranks])).toEqual([
      ["index", [{ type: "source", nodes: ["app.tB3", "app.tB4", "app.tB5"] }]],
    ]);
    expect(views[0]?.ranks).toEqual(views[0]?.expected);
  }, 60000);

  it("moves the boxes of 5 root modules that relate to a sixth in the index view", async () => {
    const callers = ["Api", "Batch", "Cron", "Etl", "Web"];
    const text = emitText(
      [
        ...callers.map((caller) => rootWith(caller, { Fn: "function" })),
        rootWith("Data", { Table: "database" }),
      ],
      callers.map((caller) => edge(`${caller}/Fn`, "Data/Table")),
    );
    const { errors, views } = await drawn(text);
    expect(errors).toEqual([]);
    const index = views.find(({ id }) => id === "index");
    expect(index?.ranks).toEqual([{ type: "sink", nodes: ["etl", "web"] }]);
    expect(index?.ranks).toEqual(index?.expected);
  }, 60000);

  it("moves boxes in the views of calls, which draw the outermost box around what is outside", async () => {
    const text = emitText(
      [
        rootWith("App", {
          ...Object.fromEntries(
            ["0", "1", "2", "3", "4"].map((index) => [`a/b/F${index}`, "function" as const]),
          ),
          "a/c/d/T": "database",
          "a/c/d/U": "database",
          "a/c/V": "database",
          "a/W": "database",
        }),
      ],
      ["0", "1", "2", "3", "4"].map((index) => edge(`App/a/b/F${index}`, "App/a/c/d/T")),
      { foldModules: true },
    );
    const { errors, views } = await drawn(text);
    expect(errors).toEqual([]);
    for (const each of views) expect([each.id, each.ranks]).toEqual([each.id, each.expected]);
    const inner = views.find(({ id }) => id === "app--a--b");
    expect(inner?.arrows.map(([, to]) => to)).toContain("app.module-c");
    expect(inner?.ranks).toHaveLength(1);
  }, 60000);

  const callers = ["Api", "Batch", "Cron", "Etl", "Web"];
  const fives = ["F0", "F1", "F2", "F3", "F4"];
  const functions = Object.fromEntries(fives.map((f) => [f, "function" as const]));
  it.each([
    {
      rule: "a root module with only alarms draws no stack with a relation to it",
      roots: [
        ...callers.map((c) => rootWith(c, { Fn: "function" })),
        rootWith("Data", { A: "alarm" }),
      ],
      edges: callers.map((c) => edge(`${c}/Fn`, "Data/A")),
      view: "data",
      rank: [],
    },
    {
      rule: "a relation of an element of the module to another stack brings that root module in",
      roots: [
        rootWith("Hub", { Fn: "function" }),
        ...callers.map((c) => rootWith(c, { Fn: "function" })),
      ],
      edges: callers.map((c) => edge("Hub/Fn", `${c}/Fn`)),
      view: "hub",
      rank: ["rank source {", "  etl,", "  web", "}"],
    },
    {
      rule: "a module's view draws no relation between two other root modules",
      roots: [
        rootWith("Hub", { Fn: "function" }),
        ...callers.map((c) => rootWith(c, { Fn: "function" })),
      ],
      edges: [
        ...callers.map((c) => edge("Hub/Fn", `${c}/Fn`)),
        edge("Api/Fn", "Batch/Fn"),
        edge("Batch/Fn", "Cron/Fn"),
      ],
      view: "hub",
      rank: ["rank source {", "  etl,", "  web", "}"],
    },
    {
      rule: "an alarm takes its relations out of the module's view",
      roots: [rootWith("App", { ...functions, "Box/A": "alarm" })],
      edges: fives.map((f) => edge("App/Box/A", `App/${f}`)),
      view: "index",
      rank: [],
    },
    {
      rule: "the alarms view draws the relations into what feeds an alarm, and no other",
      roots: [
        rootWith("App", {
          ...functions,
          Filter: "rule",
          A: "alarm",
          ...Object.fromEntries(fives.map((f) => [`X${f}`, "function"])),
          Y: "bucket",
        }),
      ],
      edges: [
        ...fives.map((f) => edge(`App/${f}`, "App/Filter")),
        edge("App/Filter", "App/A"),
        ...fives.map((f) => edge(`App/X${f}`, "App/Y")),
      ],
      view: "alarms",
      rank: ["rank sink {", "  app.tF3,", "  app.tF4", "}"],
    },
  ])(
    "follows LikeC4: $rule",
    async ({ roots, edges, view, rank }) => {
      const text = emitText(roots, edges);
      const lines = text.split("\n");
      const start = lines.findIndex((line) => new RegExp(`^ {2}view ${view}\\b`).test(line));
      const body = lines.slice(start + 1, lines.indexOf("    autoLayout TopBottom 90 50", start));
      const at = body.findIndex((line) => line.startsWith("    rank "));
      expect(at === -1 ? [] : body.slice(at)).toEqual(rank.map((line) => `    ${line}`));
      const { errors, views } = await drawn(text);
      expect(errors).toEqual([]);
      for (const each of views) expect([each.id, each.ranks]).toEqual([each.id, each.expected]);
    },
    60000,
  );
});
