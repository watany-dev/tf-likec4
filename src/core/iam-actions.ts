import type { EdgeKind } from "./ir.js";

type ActionClass = "read" | "write" | "publish" | "invoke";

/** What an action does to its resource, by its name without the service. The first match wins. */
export const ACTION_RULES: readonly (readonly [
  pattern: string,
  classes: readonly ActionClass[],
])[] = [
  ["publish*", ["publish"]],
  ["putevents", ["publish"]],
  ["invoke*", ["invoke"]],
  ["startexecution", ["invoke"]],
  ["startsyncexecution", ["invoke"]],
  // Metadata lookups that come next to data actions; they read no data.
  ["describe*", []],
  ["getqueueurl", []],
  ["getqueueattributes", []],
  ["getbucketlocation", []],
  // OpenSearch allows HTTP methods, and searches with POST too.
  ["eshttpget", ["read"]],
  ["eshttphead", ["read"]],
  ["eshttppost", ["read", "write"]],
  ["eshttp*", ["write"]],
  ["get*", ["read"]],
  ["batchget*", ["read"]],
  ["conditioncheckitem", ["read"]],
  ["list*", ["read"]],
  ["query", ["read"]],
  ["scan", ["read"]],
  ["receive*", ["read"]],
  ["put*", ["write"]],
  ["batchwrite*", ["write"]],
  ["update*", ["write"]],
  ["delete*", ["write"]],
  ["send*", ["write"]],
];

/** The actions that the poller of an event source takes with the receiver's role. */
const POLL_ACTIONS: ReadonlySet<string> = new Set([
  // SQS
  "sqs:changemessagevisibility",
  "sqs:deletemessage",
  "sqs:getqueueattributes",
  "sqs:getqueueurl",
  "sqs:receivemessage",
  // DynamoDB Streams
  "dynamodb:describestream",
  "dynamodb:getrecords",
  "dynamodb:getsharditerator",
  "dynamodb:liststreams",
  // Kinesis Data Streams, with enhanced fan-out consumers
  "kinesis:describestream",
  "kinesis:describestreamconsumer",
  "kinesis:describestreamsummary",
  "kinesis:getrecords",
  "kinesis:getsharditerator",
  "kinesis:listshards",
  "kinesis:liststreams",
  "kinesis:subscribetoshard",
]);

export const isPolling = (action: string): boolean => POLL_ACTIONS.has(action.toLowerCase());

export function classify(action: string): readonly ActionClass[] {
  const name = action.slice(action.indexOf(":") + 1).toLowerCase();
  if (name === "*") return ["read", "write"];
  return (
    ACTION_RULES.find(([pattern]) =>
      pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern,
    )?.[1] ?? []
  );
}

function kindOfClasses(classes: ReadonlySet<ActionClass>): EdgeKind {
  if (classes.has("invoke")) return "invoke";
  if (classes.has("publish")) return "publish";
  if (classes.has("read") && classes.has("write")) return "readwrite";
  if (classes.has("read")) return "read";
  if (classes.has("write")) return "write";
  return "uses";
}

export const kindFor = (actions: Iterable<string>): EdgeKind =>
  kindOfClasses(new Set([...actions].flatMap(classify)));

const CLASSES_OF_KIND: Readonly<Partial<Record<EdgeKind, readonly ActionClass[]>>> = {
  invoke: ["invoke"],
  publish: ["publish"],
  readwrite: ["read", "write"],
  read: ["read"],
  write: ["write"],
};

/** The kind of one IAM relation whose actions are those of both, as `kindFor` of all of them. */
export const joinKinds = (a: EdgeKind, b: EdgeKind): EdgeKind =>
  kindOfClasses(new Set([a, b].flatMap((kind) => CLASSES_OF_KIND[kind] ?? [])));
