import { FIXTURE_NAMES, fixtureDir } from "../fixtures/fixtures.js";
import { main } from "../src/cli/main.js";

for (const name of FIXTURE_NAMES) {
  const code = await main(["gen", "--out", "expected"], undefined, fixtureDir(name));
  if (code !== 0) throw new Error(`gen failed for ${name}`);
}
