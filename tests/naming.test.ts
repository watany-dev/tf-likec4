import { describe, expect, it } from "vite-plus/test";
import { parseConfig } from "../src/core/config.js";
import type { UserConfig } from "../src/core/config.js";
import { InputError } from "../src/core/errors.js";
import { names, titleOf, toId } from "../src/core/naming.js";
import type { NamedRoot } from "../src/core/naming.js";
import { emitText, rootWith } from "./diagrams.js";

const FILE = "tf-likec4.config.ts";

function failure(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof InputError) return error.message;
    throw error;
  }
  throw new Error("did not fail");
}

/** The names that a config gives to `app` with a queue `jobs` and a function `api` in `module.shop`. */
const APP = rootWith("app", { jobs: "queue", "shop/api": "function" });
const DATA = rootWith("data", { jobs: "queue" });
const named = (config: UserConfig, roots: readonly NamedRoot[] = [APP]) => {
  const { modules, elements } = names(roots, parseConfig(config, FILE));
  return [
    ...[...modules].map(([path, { id, title, description }]) => [path, id, title, description]),
    ...[...elements].map(([path, { id, title, description }]) => [path, id, title, description]),
  ].map((each) => each.filter((part) => part !== undefined).join(" | "));
};

describe("toId", () => {
  it.each([
    ["sqs_queue.jobs", "sqsQueueJobs"],
    ["my-app", "myApp"],
    ["API Gateway", "apiGateway"],
    ["HTTPServer", "httpServer"],
    ["S3bucket", "s3bucket"],
    ["XMLa", "xmLa"],
    ["1st", "n1st"],
    ["view", "_view"],
    ["a.注文.b", "aB"],
    ["x1234-5678-9012", "x"],
  ])("%s: %s", (text, id) => {
    expect(toId(text)).toBe(id);
  });

  it("fails on text with nothing for an id", () => {
    expect(failure(() => toId("注文"))).toBe(
      '"注文" has no letters or digits to build a LikeC4 id from.\n' +
        "Fix: Give it an id with rename in tf-likec4.config.ts, or a name with a letter or digit.",
    );
  });
});

describe("titleOf", () => {
  const block = (modules: readonly string[], name: string) =>
    titleOf({
      ...(APP.elements[0] as NamedRoot["elements"][number]),
      modules,
      name,
      type: "aws_lb",
    });
  it("is the name, or for one that says nothing the module's or the type's", () => {
    expect(block([], "jobs")).toBe("jobs");
    expect(block(["shop", "queue"], "jobs")).toBe("jobs");
    for (const generic of ["this", "main", "default"]) {
      expect(block(["shop", "queue"], generic)).toBe("queue");
      expect(block([], generic)).toBe("lb");
    }
  });
});

describe("names", () => {
  it("gives ids by the module calls, the type and the name", () => {
    expect(named({})).toEqual([
      "app | app",
      "app/aws_t.jobs | tJobs",
      "app/shop/aws_t.api | shopTApi",
    ]);
  });

  it("renames a block by its address, with or without the module's id, and a root module", () => {
    expect(
      named({
        rename: { "app/aws_t.jobs": "jobs", "module.shop.aws_t.api": "shop.api", app: "shop" },
        title: { "shop.jobs": "仕事 123456789012", shop: "Shop" },
        describe: { "shop.api": "two\nlines" },
      }),
    ).toEqual([
      "app | shop | Shop",
      "app/aws_t.jobs | jobs | 仕事 ************",
      "app/shop/aws_t.api | api | two lines",
    ]);
  });

  it("needs the root module before the address when there are several", () => {
    expect(named({ rename: { "data/aws_t.jobs": "x" } }, [APP, DATA])).toContain(
      "data/aws_t.jobs | x",
    );
    expect(failure(() => named({ rename: { "aws_t.jobs": "x" } }, [APP, DATA]))).toBe(
      [
        `${FILE} has keys that name nothing in the diagram:`,
        '  rename "aws_t.jobs" (did you mean: app/aws_t.jobs, data/aws_t.jobs?)',
        "Fix: Key rename by a tfAddress of model.c4, with <root>/ before it when there are several " +
          "root modules, or by the name of a root module; and title and describe by a LikeC4 id " +
          "after rename: <module> or <module>.<element>.",
      ].join("\n"),
    );
  });

  it("names every key that names nothing, each with the nearest", () => {
    const message = failure(() =>
      named({
        rename: { "aws_t.job": "x", jobs: "x" },
        title: { "app.jobs": "x" },
        describe: { ap: "x" },
      }),
    );
    expect(message.split("\n").slice(1, -1)).toEqual([
      expect.stringMatching(/^ {2}rename "aws_t\.job" \(did you mean: aws_t\.jobs/),
      expect.stringMatching(/^ {2}rename "jobs"/),
      expect.stringMatching(/^ {2}title "app\.jobs" \(did you mean: app\.tJobs/),
      expect.stringMatching(/^ {2}describe "ap" \(did you mean: app/),
    ]);
  });

  it("rejects two keys of one block, and a module that a block is not in", () => {
    expect(failure(() => named({ rename: { "aws_t.jobs": "a", "app/aws_t.jobs": "b" } }))).toBe(
      `${FILE} renames one resource twice, as "app/aws_t.jobs" and as "aws_t.jobs".\n` +
        "Fix: Keep one of the two keys.",
    );
    expect(failure(() => named({ rename: { "aws_t.jobs": "data.jobs" } }))).toBe(
      `${FILE} renames "aws_t.jobs" to "data.jobs", but the resource is in the module app.\n` +
        "Fix: Write app.jobs, or the element id alone.",
    );
    expect(failure(() => named({ rename: { app: "app.x" } }))).toBe(
      `${FILE} renames the root module "app" to "app.x", but a module id has no dot.\n` +
        "Fix: Give it a module id alone; <module>.<id> is for a resource.",
    );
  });
});

describe("ids that several have", () => {
  it("INV-3: are an error that names each, for elements and for root modules", () => {
    expect(failure(() => emitText([rootWith("app", { "a-b": "queue", a_b: "queue" })]))).toContain(
      "aws_t.a-b and aws_t.a_b both get the LikeC4 id tAB.",
    );
    expect(failure(() => emitText([rootWith("a-b", {}), rootWith("a_b", {})]))).toContain(
      "The root modules a-b and a_b both get the LikeC4 module id aB.",
    );
  });
});
