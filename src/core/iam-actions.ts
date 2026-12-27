import type { EdgeKind } from "./ir.js";
import { matches } from "./wildcard.js";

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

/** The actions on the data of a service, which a wildcard is read as those that it matches of. */
const DATA_ACTIONS: readonly string[] = [
  "dynamodb:batchgetitem",
  "dynamodb:batchwriteitem",
  "dynamodb:conditioncheckitem",
  "dynamodb:deleteitem",
  "dynamodb:getitem",
  "dynamodb:putitem",
  "dynamodb:query",
  "dynamodb:scan",
  "dynamodb:updateitem",
  "ecr:batchgetimage",
  "ecr:putimage",
  "es:eshttpdelete",
  "es:eshttpget",
  "es:eshttphead",
  "es:eshttppatch",
  "es:eshttppost",
  "es:eshttpput",
  "events:putevents",
  "execute-api:invoke",
  "firehose:putrecord",
  "firehose:putrecordbatch",
  "kinesis:putrecord",
  "kinesis:putrecords",
  "lambda:invokefunction",
  "lambda:invokefunctionurl",
  "logs:getlogevents",
  "logs:putlogevents",
  "s3:deleteobject",
  "s3:getobject",
  "s3:listbucket",
  "s3:putobject",
  "secretsmanager:getsecretvalue",
  "secretsmanager:putsecretvalue",
  "secretsmanager:updatesecret",
  "sns:publish",
  "sqs:sendmessage",
  "ssm:getparameter",
  "ssm:getparameterhistory",
  "ssm:getparameters",
  "ssm:getparametersbypath",
  "ssm:putparameter",
  "states:startexecution",
  "states:startsyncexecution",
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

/** The known actions that one with a wildcard allows, or the action alone when it has none. */
function allowedBy(action: string): readonly string[] {
  const name = action.toLowerCase();
  return /[*?]/.test(name)
    ? [...DATA_ACTIONS, ...POLL_ACTIONS].filter((each) => matches(name, each))
    : [name];
}

export function isPolling(action: string): boolean {
  const allowed = allowedBy(action);
  return allowed.length > 0 && allowed.every((each) => POLL_ACTIONS.has(each));
}

export function classify(action: string): readonly ActionClass[] {
  const allowed = action === "*" ? [] : allowedBy(action);
  return allowed.length === 0
    ? classOf(action.toLowerCase())
    : [...new Set(allowed.flatMap(classOf))];
}

function classOf(action: string): readonly ActionClass[] {
  const name = action.slice(action.indexOf(":") + 1);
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
