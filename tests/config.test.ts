import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_CONFIG, parseConfig, parsePlanName } from "../src/core/config.js";
import { InputError } from "../src/core/errors.js";
import { defineConfig } from "../src/index.js";

const FILE = "tf-likec4.config.ts";

function failure(value: unknown): string {
  try {
    parseConfig(value, FILE);
  } catch (error) {
    if (error instanceof InputError) return error.message;
    throw error;
  }
  throw new Error(`${JSON.stringify(value)} parsed`);
}

describe("parseConfig", () => {
  it("reads plans, rename, title, describe and relations.minConfidence", () => {
    expect(
      parseConfig(
        {
          plans: { "prod/app": "app.json", network: { plan: "net.json", source: "network" } },
          rename: { "aws_sqs_queue.jobs": "app.jobs", app: "api", "module.a.aws_x.y": "_b1" },
          title: { "app.jobs": "注文キュー" },
          describe: { app: "注文 API" },
          relations: { minConfidence: "high" },
        },
        "conf/my.config.ts",
      ),
    ).toEqual({
      file: "conf/my.config.ts",
      plans: [
        { name: { environment: undefined, root: "network" }, plan: "net.json", source: "network" },
        { name: { environment: "prod", root: "app" }, plan: "app.json", source: undefined },
      ],
      rename: new Map([
        ["app", { module: undefined, id: "api" }],
        ["aws_sqs_queue.jobs", { module: "app", id: "jobs" }],
        ["module.a.aws_x.y", { module: undefined, id: "_b1" }],
      ]),
      title: new Map([["app.jobs", "注文キュー"]]),
      describe: new Map([["app", "注文 API"]]),
      kinds: new Map(),
      hide: new Set(),
      foldModules: undefined,
      out: undefined,
      minConfidence: "high",
    });
  });

  it("reads kinds, hide and out", () => {
    const { kinds, hide, out } = parseConfig(
      { kinds: { aws_iot_topic_rule: "queue", "a/b.c": "ai" }, hide: ["b", "a", "b"], out: "docs" },
      FILE,
    );
    expect({ kinds, hide, out }).toEqual({
      kinds: new Map([
        ["a/b.c", "ai"],
        ["aws_iot_topic_rule", "queue"],
      ]),
      hide: new Set(["b", "a"]),
      out: "docs",
    });
  });

  it("rejects a kind that is none, with the nearest", () => {
    expect(failure({ kinds: { aws_x: "databse" } })).toMatch(
      /^tf-likec4\.config\.ts sets kinds "aws_x" to "databse", which is no kind \(did you mean: database\?\)\.\nFix: Set it to one of ai, alarm, analytics, .*, workflow\.$/,
    );
    expect(failure({ kinds: { aws_x: "toString" } })).toContain('"toString", which is no kind.\n');
    expect(failure({ kinds: { aws_x: 1 } })).toContain('sets kinds "aws_x" to a number.');
  });

  it("rejects a hide that is no array of strings, and an out that is no directory", () => {
    expect(failure({ hide: "aws_x" })).toBe(
      `${FILE} sets hide to a string.\n` +
        'Fix: Set hide to an array of Terraform types and addresses, such as ["aws_ecr_repository"].',
    );
    expect(failure({ hide: ["a", 1] })).toContain(
      "sets hide to an array with something else than strings.",
    );
    expect(failure({ out: "" })).toBe(
      `${FILE} sets out to an empty string.\n` +
        'Fix: Set out to the directory of model.c4, such as "architecture/generated", or leave it out.',
    );
    expect(failure({ out: null })).toContain("sets out to null.");
  });

  it("takes one plan without a name", () => {
    const one = (plans: unknown) => parseConfig({ plans }, FILE).plans;
    expect(one("a.json")).toEqual([{ name: undefined, plan: "a.json", source: undefined }]);
    expect(one({ plan: "a.json", source: "infra" })).toEqual([
      { name: undefined, plan: "a.json", source: "infra" },
    ]);
    expect(one({ plan: { plan: "a.json" } })).toEqual([
      { name: { environment: undefined, root: "plan" }, plan: "a.json", source: undefined },
    ]);
    expect(one({})).toEqual([]);
  });

  it("takes from defineConfig exactly what the author wrote", () => {
    const written = { rename: { S: "s2" }, relations: { minConfidence: "low" } } as const;
    expect(defineConfig(written)).toBe(written);
    expect(parseConfig(defineConfig(written), FILE)).toEqual(parseConfig(written, FILE));
  });

  it("gives the defaults for an empty config and for empty sections", () => {
    expect(parseConfig({}, FILE)).toEqual(DEFAULT_CONFIG);
    expect(parseConfig({ rename: {}, title: {}, describe: {}, relations: {} }, "other.ts")).toEqual(
      { ...DEFAULT_CONFIG, file: "other.ts" },
    );
    expect(DEFAULT_CONFIG.minConfidence).toBe("medium");
    expect(parseConfig(Object.create(null), FILE)).toEqual(DEFAULT_CONFIG);
    for (const minConfidence of ["low", "medium", "high"] as const)
      expect(parseConfig({ relations: { minConfidence } }, FILE).minConfidence).toBe(minConfidence);
  });

  it("rejects a default export that is not a plain object", () => {
    expect(failure(undefined)).toBe(
      `${FILE} exports undefined as its default export.\n` +
        "Fix: Export the settings as an object: export default defineConfig({ ... }).",
    );
    expect(failure(null)).toMatch(/^tf-likec4\.config\.ts exports null as/);
    expect(failure([])).toMatch(/exports an array as/);
    expect(failure(() => ({}))).toMatch(/exports a function as/);
    expect(failure("x")).toMatch(/exports a string as/);
    expect(failure(new Map())).toMatch(/exports an object that is not a plain object as/);
  });

  it("names unknown keys, sorted, with the keys nearest to each", () => {
    expect(failure({ renam: {}, zzz: 1, Title: {} })).toBe(
      [
        `${FILE} has unknown keys:`,
        '  "Title" (did you mean: title?)',
        '  "renam" (did you mean: rename?)',
        '  "zzz"',
        "Fix: Use only plans, rename, title, describe, kinds, hide, foldModules, out, relations.",
      ].join("\n"),
    );
    expect(failure({ relations: { minConfidense: "high" } })).toBe(
      [
        `${FILE} has unknown keys in relations:`,
        '  "minConfidense" (did you mean: minConfidence?)',
        "Fix: Use only minConfidence in relations.",
      ].join("\n"),
    );
    expect(failure({ plans: { app: { plan: "a.json", sauce: "x" } } })).toBe(
      [
        `${FILE} has unknown keys in plans "app":`,
        '  "sauce" (did you mean: source?)',
        'Fix: Use only plan, source in plans "app".',
      ].join("\n"),
    );
  });

  it("rejects plans that name no file, or that have no name", () => {
    const fix =
      'Fix: Write a path, such as "plan.json", or { plan: "plan.json", source: "infra" }.';
    expect(failure({ plans: 1 })).toBe(
      `${FILE} sets plans to something else than a file or { plan, source }.\n${fix}`,
    );
    expect(failure({ plans: { app: null } })).toBe(
      `${FILE} sets plans "app" to something else than a file or { plan, source }.\n${fix}`,
    );
    expect(failure({ plans: { plan: "a.json", source: 1 } })).toMatch(/sets plans to something/);
    for (const name of ["", "/app", "a/b/c", "a b", "-a", "prod/"])
      expect(failure({ plans: { [name]: "a.json" } })).toBe(
        `${FILE} names a plan ${JSON.stringify(name)}.\n` +
          "Fix: Name it [<environment>/]<root>, each of letters, digits, _, - and dots.",
      );
  });

  it("rejects a title or description that LikeC4 would not show", () => {
    expect(failure({ title: { "s.q": "", s: "ok", t: " \u0085\t" } })).toBe(
      `${FILE} sets title "s.q", "t" to a blank string, which LikeC4 does not show.\n` +
        "Fix: Give each key of title text with a visible character, or leave the key out.",
    );
    expect(failure({ describe: { s: "  " } })).toMatch(/sets describe "s" to a blank string/);
  });

  it("rejects sections that are not objects of strings", () => {
    expect(failure({ title: "x" })).toBe(
      `${FILE} sets title to a string.\n` +
        "Fix: Set title to an object whose values are strings, or leave it out.",
    );
    expect(failure({ rename: [] })).toMatch(/sets rename to an array\./);
    expect(failure({ describe: { b: 1, a: null, c: "ok" } })).toBe(
      `${FILE} sets describe "a" to null, "b" to a number.\nFix: Give each key of describe a string.`,
    );
    expect(failure({ rename: { a: { id: "x" } } })).toMatch(
      /sets rename "a" to an object that is not a plain object\./,
    );
    expect(failure({ relations: "high" })).toBe(
      `${FILE} sets relations to a string.\n` +
        'Fix: Set relations to an object such as { minConfidence: "medium" }, or leave it out.',
    );
  });

  it("reads foldModules, and rejects what is neither true nor false", () => {
    for (const foldModules of [true, false])
      expect(parseConfig({ foldModules }, FILE).foldModules).toBe(foldModules);
    expect(failure({ foldModules: "yes" })).toBe(
      `${FILE} sets foldModules to a string.\nFix: Set foldModules to true or false, or leave it ` +
        "out to fold the module calls of large root modules only.",
    );
  });

  it("rejects a confidence that is not low, medium or high", () => {
    expect(failure({ relations: { minConfidence: "certain" } })).toBe(
      `${FILE} sets relations.minConfidence to "certain".\n` +
        'Fix: Set it to one of "low", "medium", "high".',
    );
    expect(failure({ relations: { minConfidence: 2 } })).toMatch(
      /sets relations\.minConfidence to a number\./,
    );
  });

  it("rejects a rename to something that is no LikeC4 id, or to a LikeC4 keyword", () => {
    for (const to of ["", "1st", "a-b", "a.b.c", ".a", "a.", "a b", "a.1", "_", "s._", "_1q"])
      expect(failure({ rename: { "aws_x.a": to } })).toBe(
        `${FILE} renames "aws_x.a" to ${JSON.stringify(to)}, which is no LikeC4 id that relations ` +
          "and instanceOf can reference.\n" +
          "Fix: Give an id of letters, digits and _ that starts with a letter, or with _ before " +
          "a letter, or <module>.<id> for an element.",
      );
    expect(failure({ rename: { "aws_x.a": "s.title" } })).toBe(
      `${FILE} renames "aws_x.a" to "s.title", but LikeC4 reserves title.\n` +
        "Fix: Choose another id; LikeC4 does not accept its keywords as ids.",
    );
    expect(failure({ rename: { S: "TopBottom" } })).toMatch(/LikeC4 reserves TopBottom\./);
    expect(failure({ rename: { S: "this.a" } })).toMatch(/LikeC4 reserves this\./);
    for (const rename of [
      { b: "1b", a: "a-b" },
      { a: "a-b", b: "1b" },
    ])
      expect(failure({ rename })).toMatch(/^tf-likec4\.config\.ts renames "a" to "a-b", /);
  });
});

describe("parsePlanName", () => {
  it("takes a root module's name, with an environment before it", () => {
    expect(parsePlanName("app")).toEqual({ environment: undefined, root: "app" });
    expect(parsePlanName("prod/app-1.x_y")).toEqual({ environment: "prod", root: "app-1.x_y" });
    expect(parsePlanName("prod/app\n")).toBeUndefined();
    expect(parsePlanName(".hidden")).toBeUndefined();
  });
});
