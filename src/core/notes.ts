import { maskAccountIds } from "./mask.js";
import type { ConfigBlock } from "./plan.js";

/** What a summary line counts, instead of a warning for each. */
type Category = keyof typeof SUMMARIES;

const SUMMARIES = {
  outside: (count: number) =>
    `Resources that a policy or a setting names and that no plan has are not listed (${count}).`,
  roles: (count: number) =>
    `IAM policies whose roles no resource of the plans has are not listed (${count}).`,
  unowned: (count: number) =>
    `Settings of resources that no plan has are not drawn and not listed (${count}).`,
  wildcard: (count: number) =>
    `IAM statements that name no specific resource are not listed (${count}).`,
};

const isCategory = (key: string): key is Category => key in SUMMARIES;

/** What a run has to say beside the model. */
export class Notes {
  private readonly warnings = new Set<string>();
  /** The warnings of each category by what they count, which may be a value and is not told. */
  private readonly unlisted = new Map<Category, Map<string, string>>();

  /** Whether the plans are of several root modules, which an address alone does not tell apart. */
  private readonly several: boolean;

  constructor(several: boolean) {
    this.several = several;
  }

  /** How a warning names a block: `<root>/<address>`, as in `rename`, or the address in a sole root. */
  nameOf({ root, address }: Pick<ConfigBlock, "root" | "address">): string {
    return this.several ? `${root}/${address}` : address;
  }

  warn(warning: string): void {
    this.warnings.add(maskAccountIds(warning));
  }

  unlist(category: Category, warning: string, counted = warning): void {
    const notes = this.unlisted.get(category) ?? new Map<string, string>();
    this.unlisted.set(category, notes.set(maskAccountIds(counted), maskAccountIds(warning)));
  }

  /** Sorted and distinct: the warnings with a line for each category, and what those lines count. */
  result(): { readonly warnings: readonly string[]; readonly unlisted: readonly string[] } {
    return {
      warnings: [
        ...this.warnings,
        ...Object.entries(SUMMARIES).flatMap(([category, summary]) => {
          const count = isCategory(category) ? (this.unlisted.get(category)?.size ?? 0) : 0;
          return count === 0 ? [] : [`${summary(count)} Run with --verbose to list them.`];
        }),
      ].sort(),
      unlisted: [
        ...new Set([...this.unlisted.values()].flatMap((each) => [...each.values()])),
      ].sort(),
    };
  }
}
