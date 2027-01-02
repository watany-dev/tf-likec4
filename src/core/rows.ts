import { compare } from "./compare.js";
import { must } from "./must.js";

/**
 * The arrows of a view, by the full ids of the boxes that it draws for their ends. None of these boxes
 * has another drawn box inside; both ends can be in one.
 */
export type Arrows = readonly (readonly [from: string, to: string])[];

/** Boxes that a `rank` rule moves out of their row: to the bottom (`sink`) or the top (`source`). */
export interface RowSplit {
  readonly rank: "sink" | "source";
  readonly ids: readonly string[];
}

/** The fewest boxes in a row that `splitRow` splits in two. */
export const MIN_ROW = 5;

/**
 * Rows by the longest path of arrows into each box, with the boxes of a cycle in one row; a box with
 * no arrow is in none. When the top or the bottom row, below a top row, has MIN_ROW or more boxes,
 * the latter half of the larger one (the top one on a tie) by id moves to the other end.
 */
export function splitRow(drawn: Arrows): RowSplit | undefined {
  const next = new Map<string, Set<string>>();
  const arrows = drawn.filter(([from, to]) => from !== to);
  for (const [from, to] of arrows) {
    next.set(from, (next.get(from) ?? new Set()).add(to));
    next.set(to, next.get(to) ?? new Set());
  }
  const reach = new Map<string, ReadonlySet<string>>();
  for (const id of next.keys()) {
    const seen = new Set([id]);
    for (const at of seen) for (const to of must(next.get(at))) seen.add(to);
    reach.set(id, seen);
  }
  const rows = new Map<string, number>();
  const rowOf = (id: string): number => {
    const known = rows.get(id);
    if (known !== undefined) return known;
    const cycle = [...must(reach.get(id))].filter((other) => must(reach.get(other)).has(id));
    const row = Math.max(
      0,
      ...arrows
        .filter(([from, to]) => cycle.includes(to) && !cycle.includes(from))
        .map(([from]) => rowOf(from) + 1),
    );
    for (const member of cycle) rows.set(member, row);
    return row;
  };
  const ids = [...next.keys()].sort(compare);
  const bottom = Math.max(0, ...ids.map(rowOf));
  if (bottom === 0) return undefined;
  const top = ids.filter((id) => rowOf(id) === 0);
  const low = ids.filter((id) => rowOf(id) === bottom);
  const [rank, row] =
    low.length > top.length ? (["source", low] as const) : (["sink", top] as const);
  return row.length < MIN_ROW ? undefined : { rank, ids: row.slice(Math.ceil(row.length / 2)) };
}
