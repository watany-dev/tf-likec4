// Independent finite-state abstraction of keeping a diagram in step with a Terraform configuration:
// edit the .tf files, plan them, gen the diagram from the plan and the files, check it in CI, merge,
// and apply. Three kinds of configuration are enough: what is not planned yet, what is planned, and
// what is applied can all differ. The numbers are the configuration that each thing was made from.
const LAST = 2;

// The .tf files of the branch.
let config = 0;
// The configuration that plan.json is the plan of, and whether that plan was made after an apply.
let planOf = 0;
let planAfterApply = false;
// What the committed model.c4 shows, and whether anyone edited it by hand.
let diagram = 0;
let edited = false;
// Whether the last check of the branch as it is now passed.
let checked = false;
// What main holds: its .tf files and its model.c4.
let mainConfig = 0;
let mainDiagram = 0;
// What AWS has.
let applied = 0;

/** What gen writes: what the plan is of, and nothing of whether it is applied (INV-7). */
const generated = () => planOf;

export const editConfig = () => {
  if (config >= LAST) return;
  config += 1;
  checked = false;
};

// terraform plan && terraform show -json: the configuration as it is now, against what AWS has.
export const plan = () => {
  if (planOf === config && planAfterApply === (applied === config)) return;
  planOf = config;
  planAfterApply = applied === config;
  checked = false;
};

export const gen = () => {
  if (diagram === generated() && !edited) return;
  diagram = generated();
  edited = false;
  checked = false;
};

export const editDiagram = () => {
  if (edited) return;
  edited = true;
  checked = false;
};

// CI plans the branch itself, so check sees the plan of the files that it checks.
export const check = () => {
  if (checked || planOf !== config) return;
  if (edited || diagram !== generated()) return;
  checked = true;
};

// Only a branch whose check passed merges.
export const merge = () => {
  if (!checked) return;
  if (mainConfig === config && mainDiagram === diagram) return;
  mainConfig = config;
  mainDiagram = diagram;
};

export const apply = () => {
  if (applied === mainConfig) return;
  applied = mainConfig;
};

// The next change starts over, so that the states are finitely many and none is an end.
export const startOver = () => {
  if (config !== LAST || mainConfig !== LAST || applied !== LAST) return;
  config = 0;
  planOf = 0;
  planAfterApply = false;
  diagram = 0;
  edited = false;
  checked = false;
  mainConfig = 0;
  mainDiagram = 0;
  applied = 0;
};

// INV-22: the diagram on main is always that of the configuration on main.
export const MainDiagramIsOfMainConfig = () => mainDiagram === mainConfig;

// INV-22: a check that passed is of the files and the diagram as they are, none edited by hand.
export const CheckedMeansCurrent = () => !checked || (diagram === config && !edited);

// INV-7: once main is applied, a new plan of the same files still gives the diagram on main, so
// that an apply alone never makes a check fail.
export const ApplyKeepsMainCurrent = () => planOf !== mainConfig || generated() === mainDiagram;
