import { describe, expect, it } from "vite-plus/test";
import type { Edge, ResourcePath } from "../src/core/ir.js";
import { onePerDirection } from "../src/core/relations.js";

const path = (name: string) => name as ResourcePath;
const edge = (
  kind: Edge["kind"],
  via: Edge["via"],
  confidence: Edge["confidence"],
  evidence: string,
  to = "b",
): Edge => ({ from: path("a"), to: path(to), kind, via, confidence, evidence: [evidence] });
const told = (...edges: readonly Edge[]) =>
  onePerDirection(edges).map(
    ({ from, to, kind, via, confidence, evidence }) =>
      `${from} ${kind} ${to} (${via}, ${confidence}): ${evidence.join(" + ")}`,
  );

describe("one relation of each direction", () => {
  it("is the first of the highest confidence, whatever the order of the confidences", () => {
    expect(
      told(
        edge("uses", "env", "low", "1"),
        edge("read", "ref", "medium", "2"),
        edge("write", "integration", "high", "3"),
        edge("trigger", "event-source", "high", "4"),
      ),
    ).toEqual(["a write b (integration, high): 3"]);
    expect(told(edge("uses", "env", "low", "1"), edge("read", "ref", "medium", "2"))).toEqual([
      "a read b (ref, medium): 2",
    ]);
    expect(told(edge("read", "ref", "high", "1"), edge("read", "ref", "high", "2", "c"))).toEqual([
      "a read b (ref, high): 1",
      "a read c (ref, high): 2",
    ]);
  });

  it("has what a build uses last, and what else a pipeline does by its confidence", () => {
    expect(told(edge("uses", "pipeline", "high", "1"), edge("uses", "env", "low", "2"))).toEqual([
      "a uses b (env, low): 2",
    ]);
    expect(told(edge("write", "pipeline", "high", "1"), edge("uses", "env", "low", "2"))).toEqual([
      "a write b (pipeline, high): 1",
    ]);
  });

  it("has the evidence of the later ones of its kind and via, sorted, each once", () => {
    expect(
      told(
        edge("read", "ref", "high", "z"),
        edge("read", "ref", "low", "a"),
        edge("read", "ref", "low", "z"),
        edge("read", "env", "high", "other via"),
        edge("write", "ref", "high", "other kind"),
      ),
    ).toEqual(["a read b (ref, high): a + z"]);
    // An attribute says no more than a part of it.
    expect(
      told(edge("read", "ref", "high", "x: a"), edge("read", "ref", "high", "x: a.b")),
    ).toEqual(["a read b (ref, high): x: a.b"]);
  });

  it("joins the kinds of IAM alone, and of one confidence alone", () => {
    expect(told(edge("read", "iam", "high", "1"), edge("write", "iam", "high", "2"))).toEqual([
      "a readwrite b (iam, high): 1 + 2",
    ]);
    expect(told(edge("read", "iam", "high", "1"), edge("write", "iam", "medium", "2"))).toEqual([
      "a read b (iam, high): 1",
    ]);
    expect(told(edge("read", "ref", "high", "1"), edge("write", "ref", "high", "2"))).toEqual([
      "a read b (ref, high): 1",
    ]);
  });
});
