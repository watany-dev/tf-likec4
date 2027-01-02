import type { Dirent } from "node:fs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { asError, findPlans, InputError } from "../core/index.js";
import type { Discovery, Entry } from "../core/index.js";
import { CONFIG_FILE } from "./load-config.js";
import { decode } from "./load.js";
import { showPath } from "./show-path.js";

function kind(dir: string, entry: Dirent): Entry["kind"] {
  if (entry.isDirectory()) return "directory";
  if (entry.isFile()) return "file";
  return entry.isSymbolicLink() && existsSync(join(dir, entry.name, "plan.json"))
    ? "link"
    : "other";
}

/**
 * Reads the tree under `root` and finds its apps and their plans. A directory or plan.json that cannot
 * be read is an `InputError`, so a diagram is never left out without a word. `shown` is the root as the
 * user gave it, for messages.
 */
export function discoverPlans(root: string, shown: string): Discovery {
  const readable = <T>(path: string, read: (full: string) => T): T => {
    try {
      return read(join(root, path));
    } catch (error) {
      const { code }: NodeJS.ErrnoException = asError(error);
      throw new InputError(
        `Cannot read ${showPath(shown, path)} (${code}).`,
        "Pass with --root a directory whose subdirectories can all be read, or make them readable.",
      );
    }
  };
  return findPlans(
    {
      list: (dir) =>
        readable(dir, (full) =>
          readdirSync(full, { withFileTypes: true }).map((entry) => ({
            name: entry.name,
            kind: kind(full, entry),
          })),
        ),
      read: (file) => readable(file, (full) => decode(readFileSync(full))),
      shown: (path) => showPath(shown, path),
    },
    CONFIG_FILE,
  );
}
