import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setImmediate, setTimeout } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { watch } from "../src/cli/watch.js";
import { directory } from "./cli-run.js";

const FILES = ["plan.json", "main.tf"] as const;
/** Far longer than watch takes to see a change. */
const GIVE_UP_MS = 15_000;
/** How a file changes: `move` puts another in its place that is as old and as large. */
const HOWS = ["write", "future", "move", "remove"] as const;

interface Change {
  readonly file: (typeof FILES)[number];
  readonly how: (typeof HOWS)[number];
  /** Which file of the first run the change comes before, or, from 2 on, when in the wait. */
  readonly at: number;
}

const changeArb: fc.Arbitrary<Change> = fc.record({
  file: fc.constantFrom(...FILES),
  how: fc.constantFrom(...HOWS),
  at: fc.nat({ max: 4 }),
});

function change(dir: string, { file, how }: Change, version: number): void {
  const path = join(dir, file);
  // As many letters in each version, so that the size tells nothing.
  const text = `version ${String(version).padStart(4, "0")}`;
  if (how === "remove") rmSync(path, { force: true });
  else if (how === "move" && existsSync(path)) {
    const { atime, mtime } = statSync(path);
    writeFileSync(`${path}.new`, text);
    utimesSync(`${path}.new`, atime, mtime);
    // The old file stays, so that no later one has its inode.
    renameSync(path, `${path}.old${version}`);
    renameSync(`${path}.new`, path);
  } else {
    writeFileSync(path, text);
    // Two writes can be in one tick of the clock of the file system: each has a time of its own.
    const from = Date.now() + (how === "future" ? 3_600_000 : -30_000);
    const time = new Date(from + version * 1000);
    utimesSync(path, time, time);
  }
}

const textOf = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);

/** What the last run of watch read of each file, and what is there once nothing changes. */
async function lastRead(changes: readonly Change[]) {
  const dir = directory({ "plan.json": "version 0000", "main.tf": "version 0000" });
  const past = new Date(Date.now() - 60_000);
  for (const file of FILES) utimesSync(join(dir, file), past, past);
  let version = 0;
  /**
   * The files that were not there for the stamp. One that comes before the read, a moment later, and
   * goes again is as before to watch: formal/README.md takes that for something that does not happen.
   */
  const missing = new Set<string>();
  const apply = (at: number) => {
    for (const each of changes)
      if (each.at === at && !(each.how === "remove" && missing.has(each.file)))
        change(dir, each, ++version);
  };
  const abort = new AbortController();
  let read: readonly (string | undefined)[] | undefined;
  const running = watch(async (time, onRead) => {
    const texts: (string | undefined)[] = [];
    for (const [at, file] of FILES.entries()) {
      const path = join(dir, file);
      // The .tf file is one of a directory, as the CLI gives it.
      onRead(file === "main.tf" ? dir : path);
      if (time === 0 && !existsSync(path)) missing.add(file);
      if (time === 0) apply(at);
      texts.push(textOf(path));
      await setImmediate();
      if (time === 0) apply(at + 2);
    }
    read = texts;
  }, abort.signal);
  while (read === undefined) await setTimeout(10);
  await setTimeout(450);
  apply(4);
  const now = FILES.map((file) => textOf(join(dir, file)));
  // On a busy computer the next runs take longer than the intervals of watch.
  const end = Date.now() + GIVE_UP_MS;
  while (!isDeepStrictEqual(read, now) && Date.now() < end) await setTimeout(50);
  abort.abort();
  await running;
  return { read, now };
}

describe("tf-likec4 watch", () => {
  it("INV-34: ends up with what is on disk, whenever and however the files change", async () => {
    // Each case waits for real time, so many go at once.
    const runs = Math.max(1, Math.ceil(Number(process.env.FC_RUNS ?? 100) / 50));
    const casesArb = fc.array(fc.array(changeArb, { minLength: 1, maxLength: 4 }), {
      minLength: 50,
      maxLength: 50,
    });
    await fc.assert(
      fc.asyncProperty(casesArb, async (cases) => {
        const ends = await Promise.all(cases.map(lastRead));
        for (const [at, { read, now }] of ends.entries())
          expect(read, JSON.stringify(cases[at])).toEqual(now);
      }),
      { numRuns: runs, endOnFailure: true },
    );
  });
});
