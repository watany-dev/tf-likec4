import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  asError,
  DEFAULT_ROOT,
  diffModels,
  explainPlans,
  firstDifferentLine,
  generate,
  InputError,
  maskAccountIds,
  parsePlanName,
} from "../core/index.js";
import type { App, Config } from "../core/index.js";
import { must } from "../core/must.js";
import { discoverPlans } from "./discover.js";
import { init } from "./init.js";
import { decode, loadPlan } from "./load.js";
import type { PlanFile } from "./load.js";
import { CONFIG_FILE, loadConfig } from "./load-config.js";
import { readModel } from "./read-model.js";
import { showPath, slashed } from "./show-path.js";
import { validateWorkspace } from "./validate-workspace.js";
import { watch } from "./watch.js";
import { writeModel } from "./write.js";

export const USAGE = [
  "Usage: tf-likec4 <gen|check|watch> [--plan [[<env>/]<root>=]<file>]... [--source [<root>=]<dir>]...",
  "                                   [--out <dir>] [--config <file>] [--verbose]",
  "       tf-likec4 <gen|check> --root <dir> [--out <dir>] [--verbose]",
  "       tf-likec4 explain <id> [<to>] [--plan ...] [--source ...] [--config <file>]",
  "       tf-likec4 explain <id> [<to>] --root <dir>",
  "       tf-likec4 diff <old model.c4> [<new model.c4>] [--out <dir>]",
  "       tf-likec4 init [--out <dir>]",
  "",
  "  gen               write model.c4 from the JSON of Terraform plans",
  "  check             exit 1 if model.c4 differs from what gen would write, or if a .c4 file",
  "                    in the parent of --out has LikeC4 errors; writes nothing",
  "  watch             gen, and again after each change to a plan, a .tf file or the config file",
  "  explain <id>      print why an element, root module or resource is drawn, part of another",
  "                    box or hidden; <id> is a LikeC4 id or a Terraform address",
  "  explain <from> <to>",
  "                    print the kind, via, confidence and evidence of the relation from <from>",
  "                    to <to>; '<from> -> <to>' as one argument works too",
  "  diff <old> [<new>]",
  "                    print as Markdown the elements and relations that differ between two files",
  "                    that gen wrote; <new> is the one in --out when left out, and an empty <old>",
  "                    is a diagram of nothing",
  "  init              write a config file and views.c4 to start from; leaves existing files alone",
  "  --plan <file>     what `terraform show -json <plan file>` wrote (default: plans in the config",
  "                    file, else plan.json). Repeat it for several root modules, each with its",
  "                    name, and an environment before the name for several environments:",
  "                    --plan prod/network=network.json --plan prod/app=app.json",
  "  --source <dir>    the root module's .tf files, for what the plan leaves out (default: those",
  "                    next to the plan, if any)",
  "  -r, --root <dir>  run gen or check in each folder under <dir> with tf-likec4.config.ts, or",
  "                    with the plan.json of a Terraform plan; prefixes each line with the",
  "                    folder; exits with the highest exit code. explain takes the one such",
  "                    folder under <dir>, and prefixes no line",
  "  --out <dir>       directory for model.c4 (default: out in the config file, else",
  "                    architecture/generated)",
  "  --config <file>   config file to read (default: tf-likec4.config.ts if it exists)",
  "  --verbose         also list each warning that a summary line counts",
].join("\n");

export interface Io {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
}

const processIo: Io = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
};

const COMMANDS = ["gen", "check", "watch", "explain", "diff", "init"] as const;
type Command = (typeof COMMANDS)[number];

function usageError(io: Io, message: string): number {
  io.stderr(`tf-likec4: error: ${message}\n${USAGE}`);
  return 2;
}

function isCommand(value: string | undefined): value is Command {
  return COMMANDS.some((command) => command === value);
}

const DEFAULT_PLAN = "plan.json";
const DEFAULT_OUT = "architecture/generated";

/** `--name value` that POSIX sh splits back into the same option, a value with a leading dash as `--name=value`. */
function option(name: string, value: string): string {
  const path = slashed(value);
  const word = /^[\w./:=-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
  return `--${name}${path.startsWith("-") ? "=" : " "}${word}`;
}

/** Prints an `InputError` as exit 2, and rethrows any other error instead of hiding it. */
async function exitOnInputError(io: Io, run: () => Promise<number>): Promise<number> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    io.stderr(`tf-likec4: error: ${maskAccountIds(error.message)}`);
    return 2;
  }
}

/** `fix` is the gen command, without `tf-likec4`, that a stale model.c4 asks to run. */
async function check(
  io: Io,
  model: string,
  out: string,
  shownOut: string,
  fix: string,
): Promise<number> {
  const file = showPath(shownOut, "model.c4");
  const committed = readModel(out, shownOut);
  const generated = Buffer.from(model);
  if (committed?.equals(generated)) {
    const workspaceRoot = dirname(out);
    const shownWorkspaceRoot = showPath(shownOut, "..");
    const errors = await validateWorkspace(workspaceRoot, shownWorkspaceRoot);
    if (errors.length === 0) {
      io.stdout(`${file} is up to date`);
      return 0;
    }
    io.stderr(
      maskAccountIds(
        [
          ...errors.map((error) => `tf-likec4: ${error.file}:${error.line}: ${error.message}`),
          `Fix: Update the listed lines so the hand-written files reference only ids in ${file}.`,
        ].join("\n"),
      ),
    );
    return 1;
  }
  const cause =
    committed === undefined
      ? "does not exist."
      : `is out of date (first difference at line ${firstDifferentLine(committed.toString("latin1"), generated.toString("latin1"))}).`;
  // Without its account ID the command would not run.
  const command =
    maskAccountIds(fix) === fix
      ? `\`tf-likec4 ${fix}\``
      : "`tf-likec4 gen` with the options of this check, whose paths have an account ID,";
  io.stderr(
    `${maskAccountIds(`tf-likec4: ${file} ${cause}`)}\nFix: Run ${command} and commit the result.`,
  );
  return 1;
}

interface Run {
  readonly command: Command;
  /** The ids that explain takes. */
  readonly args: readonly string[];
  /** What --plan and --source say, or undefined for the plans of the config file, else plan.json. */
  readonly plans: readonly PlanFile[] | undefined;
  /** What --out says, or undefined for the config file's, else the default. */
  readonly out: string | undefined;
  readonly config: string | undefined;
  readonly verbose: boolean;
  /** The gen command that check names when model.c4 is stale. */
  readonly fix: string;
  /** How many times watch has run gen before. */
  readonly time?: number;
  /** Takes each file and directory that the run reads, for watch. */
  readonly onRead?: (path: string) => void;
}

/** The plans in a config file, whose paths are relative to it. */
function configuredPlans({ file, plans }: Config): readonly PlanFile[] {
  const at = (path: string) => (isAbsolute(path) ? path : showPath(dirname(file), path));
  return plans.map(({ name, plan, source }) => ({
    environment: name?.environment,
    root: name?.root ?? DEFAULT_ROOT,
    plan: at(plan),
    source: source === undefined ? undefined : at(source),
  }));
}

/** `out` of a config file, relative to it, or the default. */
const configuredOut = ({ file, out }: Config): string =>
  out === undefined || isAbsolute(out) ? (out ?? DEFAULT_OUT) : showPath(dirname(file), out);

/** One app: `cwd` resolves the relative paths of `run`, and messages show them as given. */
function runApp(io: Io, cwd: string, run: Run): Promise<number> {
  const read = (path: string) => run.onRead?.(resolve(cwd, path));
  return exitOnInputError(io, async () => {
    read(run.config ?? CONFIG_FILE);
    const config = await loadConfig(cwd, run.config, run.time);
    const configured = configuredPlans(config);
    const plans =
      run.plans ??
      (configured.length > 0
        ? configured
        : [{ environment: undefined, root: DEFAULT_ROOT, plan: DEFAULT_PLAN, source: undefined }]);
    for (const { plan, source } of plans) {
      read(plan);
      read(source ?? dirname(plan));
    }
    const inputs = plans.map((plan) => loadPlan(cwd, plan));
    for (const { sources } of inputs)
      for (const files of sources.values()) for (const { name } of files) read(dirname(name));
    if (run.command === "explain") {
      for (const line of explainPlans(inputs, run.args, config)) io.stdout(line);
      return 0;
    }
    const result = generate(inputs, config);
    const warnings = run.verbose
      ? [...result.warnings, ...result.unlisted].sort()
      : result.warnings;
    for (const warning of warnings) io.stderr(`tf-likec4: warning: ${warning}`);
    const shownOut = run.out ?? configuredOut(config);
    const out = resolve(cwd, shownOut);
    if (run.command === "check") return await check(io, result.model, out, shownOut, run.fix);
    writeModel(out, result.model, shownOut);
    io.stdout(`Wrote ${showPath(shownOut, "model.c4")}`);
    return 0;
  });
}

const prefixed = (prefix: string, write: (line: string) => void) => (text: string) =>
  write(
    text
      .split("\n")
      .map((line) => `${prefix}${line}`)
      .join("\n"),
  );

/** The apps under `root`, at least one. Prints the warnings of the search. */
function appsUnder(io: Io, cwd: string, root: string): readonly App[] {
  const { apps, warnings } = discoverPlans(resolve(cwd, root), root);
  for (const warning of warnings) io.stderr(`tf-likec4: warning: ${warning}`);
  if (apps.length === 0)
    throw new InputError(
      `Found no plan.json of a Terraform plan and no tf-likec4.config.ts under ${root}.`,
      "Run `terraform show -json <plan file> > plan.json` in each root module under it first, or pass " +
        "with --root the folder that holds them.",
    );
  return apps;
}

type RootRun = Omit<Run, "plans" | "config">;

/** Runs `run` in the folder of the app, as if run there; plans that the config file does not name need one. */
function runFound(io: Io, cwd: string, root: string, { dir, plans }: App, run: RootRun) {
  const appDir = resolve(cwd, root, dir);
  return exitOnInputError(io, async () => {
    const isNamed = (await loadConfig(appDir, undefined)).plans.length > 0;
    if (!isNamed && plans.length > 1)
      throw new InputError(
        `${showPath(root, dir)} has ${plans.length} plans: ${plans.join(", ")}.`,
        "Name each in plans in tf-likec4.config.ts, or give the folder of each a tf-likec4.config.ts.",
      );
    const [plan = DEFAULT_PLAN] = plans;
    const found = { environment: undefined, root: DEFAULT_ROOT, plan, source: undefined };
    return await runApp(io, appDir, {
      ...run,
      plans: isNamed ? undefined : [found],
      config: undefined,
    });
  });
}

/** Runs explain for the one app under `root`. Its lines name no app, as when run in the app's folder. */
function explainRoot(io: Io, cwd: string, root: string, run: RootRun): Promise<number> {
  return exitOnInputError(io, async () => {
    const apps = appsUnder(io, cwd, root);
    if (apps.length > 1)
      throw new InputError(
        `explain reads one app, but found ${apps.length} under ${root}: ${apps.map(({ dir }) => showPath(root, dir)).join(", ")}.`,
        "Pass one of those folders with --root, or the plan with --plan.",
      );
    return await runFound(io, cwd, root, must(apps[0]), run);
  });
}

/**
 * Runs `run` in the folder of each app under `root`, as if run there, and exits with the highest exit
 * code. Each line names the app, unless `root` is it.
 */
function runRoot(io: Io, cwd: string, root: string, run: RootRun): Promise<number> {
  return exitOnInputError(io, async () => {
    const apps = appsUnder(io, cwd, root);
    if (run.out !== undefined && isAbsolute(run.out) && apps.length > 1)
      throw new InputError(
        `The ${apps.length} apps under ${root} would all write ${showPath(run.out, "model.c4")}.`,
        "Pass a relative directory with --out, which each app has in its own folder.",
      );
    let code = 0;
    for (const app of apps) {
      const prefix = app.dir === "." ? "" : maskAccountIds(`${app.dir}: `);
      const appIo = { stdout: prefixed(prefix, io.stdout), stderr: prefixed(prefix, io.stderr) };
      code = Math.max(code, await runFound(appIo, cwd, root, app, run));
    }
    return code;
  });
}

/** `[<name>=]<path>`; without a name that `parsePlanName` reads, all of it is the path. */
function namedPath(text: string) {
  const [, before = "", path = ""] = /^([^=]*)=(.+)$/s.exec(text) ?? [];
  const name = parsePlanName(before);
  return name === undefined ? { name, path: text } : { name, path };
}

/** The plans of --plan with the directories of --source, or why the two do not say it. */
function planFiles(plans: readonly string[], sources: readonly string[]): PlanFile[] | string {
  const named = (plans.length === 0 ? [DEFAULT_PLAN] : plans).map(namedPath);
  if (named.length > 1 && named.some(({ name }) => name === undefined))
    return "several --plan need a name each: --plan [<env>/]<root>=<file>";
  const roots = new Set(named.map(({ name }) => name?.root ?? DEFAULT_ROOT));
  const dirs = new Map<string, string>();
  for (const { name, path } of sources.map(namedPath)) {
    const [only, ...others] = roots;
    const root = name?.root ?? (others.length === 0 ? must(only) : undefined);
    if (root === undefined || name?.environment !== undefined)
      return "several root modules need --source <root>=<dir> with the root's name";
    if (!roots.has(root)) return `--source names ${root}, which no --plan is of`;
    if (dirs.has(root)) return `several --source are of ${root}`;
    dirs.set(root, path);
  }
  return named.map(({ name, path }) => {
    const root = name?.root ?? DEFAULT_ROOT;
    return { environment: name?.environment, root, plan: path, source: dirs.get(root) };
  });
}

function readForDiff(cwd: string, shown: string): string {
  try {
    return decode(readFileSync(resolve(cwd, shown)));
  } catch (error) {
    const { code }: NodeJS.ErrnoException = asError(error);
    throw new InputError(
      `Cannot read ${slashed(shown)} (${code}).`,
      "Pass two files that `tf-likec4 gen` wrote, an empty one for a diagram that is new, such as the " +
        "output of `git show origin/main:architecture/generated/model.c4`.",
    );
  }
}

const diff = (io: Io, cwd: string, old: string, now: string | undefined, out: string | undefined) =>
  exitOnInputError(io, async () => {
    const current =
      now ?? showPath(out ?? configuredOut(await loadConfig(cwd, undefined)), "model.c4");
    io.stdout(diffModels(readForDiff(cwd, old), readForDiff(cwd, current)));
    return 0;
  });

/** How many arguments each command takes beside its options, and what to call them. */
const ARGUMENTS: Readonly<Record<Command, readonly [least: number, most: number, what: string]>> = {
  gen: [0, 0, "no arguments"],
  check: [0, 0, "no arguments"],
  watch: [0, 0, "no arguments"],
  init: [0, 0, "no arguments"],
  explain: [1, 2, "an id, or the two ends of a relation"],
  diff: [1, 2, "one or two files that gen wrote"],
};

/** `cwd` resolves relative paths; messages show them as given. `signal` ends watch. */
export async function main(
  argv: readonly string[],
  io: Io = processIo,
  cwd = process.cwd(),
  signal?: AbortSignal,
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        plan: { type: "string", multiple: true, default: [] },
        source: { type: "string", multiple: true, default: [] },
        root: { type: "string", short: "r" },
        out: { type: "string" },
        config: { type: "string" },
        verbose: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    return usageError(io, asError(error).message);
  }
  const { values, positionals } = parsed;
  if (values.help) {
    io.stdout(USAGE);
    return 0;
  }
  const [command, ...args] = positionals;
  if (!isCommand(command))
    return usageError(
      io,
      `expected a command, one of ${COMMANDS.join(", ")}, got ${JSON.stringify(positionals.join(" "))}`,
    );
  const [least, most, what] = ARGUMENTS[command];
  if (args.length < least || args.length > most)
    return usageError(io, `${command} takes ${what}, got ${JSON.stringify(args.join(" "))}`);
  const { root, plan, source, config, verbose, out } = values;
  const isGiven = {
    plan: plan.length > 0,
    source: source.length > 0,
    config: config !== undefined,
    root: root !== undefined,
    verbose,
  };
  if (command === "diff" || command === "init") {
    const other = Object.entries(isGiven).find(([, each]) => each);
    if (other !== undefined) return usageError(io, `${command} has no option --${other[0]}`);
    if (command === "diff") return diff(io, cwd, must(args[0]), args[1], out);
    return exitOnInputError(io, async () => {
      for (const line of init(cwd, out ?? DEFAULT_OUT, out !== undefined)) io.stdout(line);
      return 0;
    });
  }
  const given = (name: string, each: string | undefined) =>
    each === undefined ? [] : [option(name, each)];
  if (root === undefined) {
    const plans = isGiven.plan || isGiven.source ? planFiles(plan, source) : undefined;
    if (typeof plans === "string") return usageError(io, plans);
    const fix = [
      "gen",
      ...plan.map((each) => option("plan", each)),
      ...source.map((each) => option("source", each)),
      ...given("out", out),
      ...given("config", config),
    ].join(" ");
    const run = { command, args, plans, out, config, verbose, fix };
    if (command !== "watch") return runApp(io, cwd, run);
    await watch(async (time) => {
      const read = new Set<string>();
      await runApp(io, cwd, { ...run, time, onRead: (path) => read.add(path) });
      return read;
    }, signal);
    return 0;
  }
  if (command === "watch") return usageError(io, "watch takes one app, not --root");
  // Each app under --root has its own plans and config file.
  for (const name of ["plan", "source", "config"] as const)
    if (isGiven[name]) return usageError(io, `--root and --${name} cannot be used together`);
  const fix = ["gen", option("root", root), ...given("out", out)].join(" ");
  const run = { command, args, out, verbose, fix };
  return command === "explain" ? explainRoot(io, cwd, root, run) : runRoot(io, cwd, root, run);
}
