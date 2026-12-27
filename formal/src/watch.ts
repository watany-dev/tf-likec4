// Independent finite-state abstraction of `tf-likec4 watch` (src/cli/watch.ts): a run stamps and reads
// the plan, then the .tf files, one step at a time, and people and tools change them at any step. Then
// it waits, and polls for what differs from the stamps. Each change gives a file a version that it did
// not have before, which is both what it says and how it is stamped: a new date, size or inode.
const LAST = 3;

type Phase = "start" | "plan stamped" | "plan read" | "files stamped" | "wait";
let phase: Phase = "start";

// What is on disk.
let plan = 0;
let files = 0;
// How the run stamped each, and what it then read, which is what model.c4 shows.
let planStamp = 0;
let filesStamp = 0;
let planRead = 0;
let filesRead = 0;
// What the last poll stamped.
let planPolled = 0;
let filesPolled = 0;

export const changePlan = () => {
  if (plan < LAST) plan += 1;
};

export const changeFiles = () => {
  if (files < LAST) files += 1;
};

export const stampPlan = () => {
  if (phase !== "start") return;
  planStamp = plan;
  phase = "plan stamped";
};

export const readPlan = () => {
  if (phase !== "plan stamped") return;
  planRead = plan;
  phase = "plan read";
};

export const stampFiles = () => {
  if (phase !== "plan read") return;
  filesStamp = files;
  phase = "files stamped";
};

// Reads the files, writes model.c4 and starts to wait.
export const readFiles = () => {
  if (phase !== "files stamped") return;
  filesRead = files;
  planPolled = planStamp;
  filesPolled = filesStamp;
  phase = "wait";
};

// Runs again once something differs from what the run stamped and not from the poll before.
export const poll = () => {
  if (phase !== "wait") return;
  const isChanged = plan !== planStamp || files !== filesStamp;
  const isQuiet = plan === planPolled && files === filesPolled;
  if (isChanged && isQuiet) phase = "start";
  planPolled = plan;
  filesPolled = files;
};

// Later changes start over, so that the states are finitely many and none is an end.
export const startOver = () => {
  if (phase !== "wait" || planRead !== LAST || filesRead !== LAST) return;
  plan = 0;
  files = 0;
  planStamp = 0;
  filesStamp = 0;
  planRead = 0;
  filesRead = 0;
  planPolled = 0;
  filesPolled = 0;
};

// INV-34: while it waits, what the run read is what is on disk, or else a poll sees that it is not.
export const WaitSeesEveryChange = () =>
  phase !== "wait" ||
  ((planRead === plan || planStamp !== plan) && (filesRead === files || filesStamp !== files));
