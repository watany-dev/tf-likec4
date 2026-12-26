import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const INTERVAL_MS = 300;
/** How far a file system may date a write from the clock, whose milliseconds are whole. */
const CLOCK_MARGIN_MS = 20;

interface Stamp {
  /** What changes when any of the files does. */
  readonly text: string;
  readonly newest: number;
}

/** The files that `paths` are, and those with `.tf` names in the directories that they are. */
function stampOf(paths: ReadonlySet<string>): Stamp {
  const parts: string[] = [];
  let newest = 0;
  const add = (path: string, isGiven: boolean) => {
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat?.isDirectory() && isGiven) {
      for (const name of readdirSync(path).sort())
        if (/\.tf(?:\.json)?$/.test(name)) add(join(path, name), false);
      return;
    }
    parts.push(JSON.stringify([path, stat?.mtimeMs, stat?.size]));
    newest = Math.max(newest, stat?.mtimeMs ?? 0);
  };
  for (const path of [...paths].sort()) add(path, true);
  return { text: parts.join("\n"), newest };
}

/**
 * Calls `run`, and again after each change to the files and directories that it gives back, until
 * `signal` aborts. It asks the file system rather than listening to it: that works alike on every OS
 * and in containers, and a plan is written anew, not in place, by most tools.
 */
export async function watch(
  run: (time: number) => Promise<ReadonlySet<string>>,
  signal: AbortSignal | undefined,
): Promise<void> {
  for (let time = 0; signal?.aborted !== true; time++) {
    const started = Date.now();
    const paths = await run(time);
    let last = stampOf(paths);
    // A write since `run` started may have come too late for it. A date in the future is no such write.
    const isRecent = last.newest >= started - CLOCK_MARGIN_MS;
    if (isRecent && last.newest <= Date.now() + CLOCK_MARGIN_MS) continue;
    const first = last.text;
    for (;;) {
      try {
        await setTimeout(INTERVAL_MS, undefined, { signal });
      } catch {
        return;
      }
      const now = stampOf(paths);
      // Once a change is there, wait until nothing changes any more: the file may still be written.
      if (now.text !== first && now.text === last.text) break;
      last = now;
    }
  }
}
