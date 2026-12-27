import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { asError, InputError } from "../core/index.js";
import { CONFIG_FILE } from "./load-config.js";
import { showPath } from "./show-path.js";

// `import type` leaves nothing for Node.js to resolve, so the file also works when npx runs tf-likec4.
const CONFIG = (out: string | undefined) => `import type { UserConfig } from "tf-likec4";

// Every setting is optional: https://github.com/watany-dev/tf-likec4#readme
export default {
  // The plans to read when the command line names none. The default is plan.json.
  // plans: {
  //   "prod/network": { plan: "plans/prod/network.json", source: "network" },
  //   "prod/app": { plan: "plans/prod/app.json", source: "app" },
  // },
${out === undefined ? '  // out: "architecture/generated",' : `  out: ${JSON.stringify(out)},`}
  // rename: { "aws_sqs_queue.jobs": "jobs" },
  // title: { "terraform.jobs": "Jobs" },
  // describe: { "terraform.jobs": "Orders to ship" },
  // kinds: { aws_iot_topic_rule: "queue" },
  // hide: ["aws_ecr_repository"],
  // foldModules: true,
} satisfies UserConfig;
`;

const VIEWS = `// Written by hand: views, people and systems outside of Terraform. tf-likec4 never changes this file.
// Refer to what it generates by id, as in generated/model.c4, and \`tf-likec4 check\` finds the ids that
// are gone.
//
// model {
//   customer = actor 'Customer'
//   customer -> terraform.apigatewayv2ApiShop 'orders'
// }
// specification {
//   element actor
// }
// views {
//   view customer of terraform.apigatewayv2ApiShop {
//     include *, customer
//   }
// }
`;

/** Writes the files that a person starts from, and leaves those that exist as they are. */
export function init(cwd: string, out: string, isOutGiven: boolean): readonly string[] {
  const files = [
    [CONFIG_FILE, CONFIG(isOutGiven ? out : undefined)],
    [showPath(out, "../views.c4"), VIEWS],
  ] as const;
  return files.map(([shown, text]) => {
    const path = resolve(cwd, shown);
    if (existsSync(path)) return `${shown} exists and is left as it is`;
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text, { flag: "wx" });
      return `Wrote ${shown}`;
    } catch (error) {
      const { code }: NodeJS.ErrnoException = asError(error);
      throw new InputError(
        `Cannot write ${shown} (${code}).`,
        "Run init in a directory that you can write to, or pass another one for model.c4 with --out.",
      );
    }
  });
}
