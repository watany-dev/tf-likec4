declare const resourcePathBrand: unique symbol;

/**
 * Where a root module or a block is in the logical model: `<root>`, or
 * `<root>/<module>/…/<type>.<name>`. A block's path names no instance and no environment.
 */
export type ResourcePath = string & { readonly [resourcePathBrand]: true };

export function resourcePath(value: string): ResourcePath {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the only place that makes the brand
  return value as ResourcePath;
}

export type Json = null | boolean | number | string | Json[] | { readonly [key: string]: Json };
export type JsonObject = { readonly [key: string]: Json };

/** `JSON.parse`, typed as what it returns. Throws the SyntaxError of a text that is not JSON. */
export function jsonOf(text: string): Json {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse returns `any`, which is always a Json
  return JSON.parse(text) as Json;
}

export function isJsonObject(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type EdgeKind =
  | "invoke"
  | "read"
  | "write"
  | "readwrite"
  | "publish"
  | "trigger"
  | "route"
  | "connect"
  | "uses"
  | "monitor"
  | "deploy"
  | "hosts";

export interface Edge {
  /** Caller side. */
  readonly from: ResourcePath;
  /** Callee side. */
  readonly to: ResourcePath;
  readonly kind: EdgeKind;
  readonly via:
    | "iam"
    | "event-source"
    | "integration"
    | "pipeline"
    | "ref"
    | "metric"
    | "security-group"
    | "env";
  readonly confidence: "high" | "medium" | "low";
  readonly evidence: readonly string[];
}

/** An edge from each box of `from` to each of `to`, and none from a box to itself. */
export const between = (
  from: readonly ResourcePath[],
  to: readonly ResourcePath[],
  rest: Omit<Edge, "from" | "to">,
): readonly Edge[] =>
  from.flatMap((source) =>
    to
      .filter((target) => target !== source)
      .map((target) => ({ from: source, to: target, ...rest })),
  );
