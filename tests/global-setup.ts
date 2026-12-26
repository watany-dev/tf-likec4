import { FIXTURE_NAMES } from "../fixtures/fixtures.js";

export default function setup() {
  if (FIXTURE_NAMES.length === 0) throw new Error("fixtures/ has no fixture");
}
