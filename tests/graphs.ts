import { Boxes } from "../src/core/boxes.js";
import { Graph } from "../src/core/graph.js";
import { Notes } from "../src/core/notes.js";
import { readPlan } from "../src/core/plan.js";
import { overlayOf } from "../src/core/source.js";
import { planOf } from "./plans.js";
import type { TestPlan } from "./plans.js";

/** The graph of each environment, of one plan each, and the boxes over all of them. */
export function graphsOf(...given: readonly (string | TestPlan)[]): {
  readonly graphs: readonly Graph[];
  readonly boxes: Boxes;
  readonly notes: Notes;
} {
  const notes = new Notes(false);
  const graphs = given.map(planOf).map(({ plan, file, root, sources }) => {
    const read = readPlan(plan, file, root, overlayOf(sources));
    return new Graph([read], notes);
  });
  return { graphs, boxes: new Boxes(graphs), notes };
}
