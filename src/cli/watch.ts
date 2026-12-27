import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const INTERVAL_MS = 300;

/** What changes when one of the files that a path is does: the file, or those with `.tf` names in a directory. */
function stampOf(path: string): string {
  if (statSync(path, { throwIfNoEntry: false })?.isDirectory() !== true) return stampOfFile(path);
  return readdirSync(path)
    .filter((name) => /\.tf(?:\.json)?$/.test(name))
    .sort()
    .map((name) => stampOfFile(join(path, name)))
    .join("\n");
}

/** A file that `mv` puts in place of another can be as old and as large; it is another inode. */
function stampOfFile(path: string): string {
  // An inode of Windows is too large for a number.
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return JSON.stringify([path, `${stat?.mtimeNs} ${stat?.size} ${stat?.ino}`]);
}

/**
 * Calls `run`, and again after each change to the files and directories that it reads, until `signal`
 * aborts. `run` calls `onRead` with each before it reads it, so that a change that comes too late for
 * the run is one to what is stamped here (formal/src/watch.ts). It asks the file system rather than
 * listening to it: that works alike on every OS and in containers, and a plan is written anew, not in
 * place, by most tools.
 */
export async function watch(
  run: (time: number, onRead: (path: string) => void) => Promise<void>,
  signal: AbortSignal | undefined,
): Promise<void> {
  for (let time = 0; signal?.aborted !== true; time++) {
    const read = new Map<string, string>();
    await run(time, (path) => {
      if (!read.has(path)) read.set(path, stampOf(path));
    });
    const first = [...read.values()].join("\n");
    let last = first;
    for (;;) {
      try {
        await setTimeout(INTERVAL_MS, undefined, { signal });
      } catch {
        return;
      }
      const now = [...read.keys()].map(stampOf).join("\n");
      // Once a change is there, wait until nothing changes any more: the file may still be written.
      if (now !== first && now === last) break;
      last = now;
    }
  }
}
