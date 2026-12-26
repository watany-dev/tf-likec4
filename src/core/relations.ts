import { compare } from "./compare.js";
import { joinKinds } from "./iam-actions.js";
import type { Edge } from "./ir.js";

const RANK: Readonly<Record<Edge["confidence"], number>> = { high: 0, medium: 1, low: 2 };

/** A pipeline's build says less of a target than any other relation. */
const rank = (edge: Edge) =>
  edge.via === "pipeline" && edge.kind === "uses" ? 3 : RANK[edge.confidence];

/** Evidence sorted and distinct, without an attribute that another names a part of. */
const evidenceOf = (evidence: readonly string[]): readonly string[] => {
  const distinct = [...new Set(evidence)];
  return distinct
    .filter((each) => !distinct.some((other) => other.startsWith(`${each}.`)))
    .sort(compare);
};

/**
 * Edges in priority order. Of each direction the first edge of the highest confidence wins, and later
 * edges of the same kind and `via` add their evidence to it. IAM edges of the same confidence from
 * different environments join their kinds too, as the actions of one policy set would.
 */
export function onePerDirection(edges: readonly Edge[]): readonly Edge[] {
  const taken = new Map<string, Edge>();
  for (const edge of [...edges].sort((a, b) => rank(a) - rank(b))) {
    const key = JSON.stringify([edge.from, edge.to]);
    const kept = taken.get(key);
    if (kept === undefined) taken.set(key, { ...edge, evidence: evidenceOf(edge.evidence) });
    else if (
      kept.via === edge.via &&
      (kept.kind === edge.kind || (edge.via === "iam" && kept.confidence === edge.confidence))
    )
      taken.set(key, {
        ...kept,
        kind: kept.kind === edge.kind ? kept.kind : joinKinds(kept.kind, edge.kind),
        evidence: evidenceOf([...kept.evidence, ...edge.evidence]),
      });
  }
  return [...taken.values()];
}
