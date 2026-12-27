// Independent finite-state abstraction of two pull requests, A and B, that each change the
// configuration and its diagram, and merge into one main. A configuration is which of the changes it
// has: 0 none, 1 that of A, 2 that of B, 3 both. A diagram is the configuration that it is of.
const A = 1;
const B = 2;
const BOTH = 3;
/** Git joined the lines of two diagrams: it may be that of no configuration, so it counts as none. */
const JOINED = 4;
const NEVER = -1;

let main = 0;
let mainDiagram = 0;
// For each branch: the main that it has taken in, its diagram, and the main that its check was on.
let baseA = 0;
let baseB = 0;
let diagramA = 0;
let diagramB = 0;
let checkedA = NEVER;
let checkedB = NEVER;

const isMerged = (change: number) => main === change || main === BOTH;
/** The diagram of main after a merge: that of the branch, unless main has changed since its base. */
const merged = (base: number, diagram: number) => (base === main ? diagram : JOINED);

// Takes main into the branch, whose diagram is then joined with that of main.
export const updateA = () => {
  if (isMerged(A) || baseA === main) return;
  baseA = main;
  diagramA = JOINED;
  checkedA = NEVER;
};
export const updateB = () => {
  if (isMerged(B) || baseB === main) return;
  baseB = main;
  diagramB = JOINED;
  checkedB = NEVER;
};

// terraform plan and gen on the branch.
export const genA = () => {
  if (isMerged(A) || diagramA === baseA + A) return;
  diagramA = baseA + A;
  checkedA = NEVER;
};
export const genB = () => {
  if (isMerged(B) || diagramB === baseB + B) return;
  diagramB = baseB + B;
  checkedB = NEVER;
};

// CI checks what main would be after the merge, as GitHub checks out a pull request.
export const checkA = () => {
  if (isMerged(A) || checkedA === main) return;
  if (merged(baseA, diagramA) !== main + A) return;
  checkedA = main;
};
export const checkB = () => {
  if (isMerged(B) || checkedB === main) return;
  if (merged(baseB, diagramB) !== main + B) return;
  checkedB = main;
};

// Only a branch whose check passed on main as it is now: it is up to date, or in a merge queue.
export const mergeA = () => {
  if (isMerged(A) || checkedA !== main) return;
  mainDiagram = merged(baseA, diagramA);
  main += A;
};
export const mergeB = () => {
  if (isMerged(B) || checkedB !== main) return;
  mainDiagram = merged(baseB, diagramB);
  main += B;
};

// The next two pull requests start over, so that no state is an end.
export const startOver = () => {
  if (main !== BOTH) return;
  main = 0;
  mainDiagram = 0;
  baseA = 0;
  baseB = 0;
  diagramA = 0;
  diagramB = 0;
  checkedA = NEVER;
  checkedB = NEVER;
};

// INV-22: the diagram on main is always that of the configuration on main.
export const MainDiagramIsOfMainConfig = () => mainDiagram === main;
