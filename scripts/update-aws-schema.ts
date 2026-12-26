import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Writes the names of every resource type of the AWS provider and of their attributes, which the tests
// compare the tables of src/core/registry.ts and src/core/relation-rules.ts with. Only the provider is
// downloaded; `terraform providers schema` reads no credentials.
const VERSION = "6.75.0";
const OUT = "tests/aws-schema.json";

interface Attribute {
  readonly nested_type?: { readonly attributes?: Readonly<Record<string, Attribute>> };
}

interface Block {
  readonly attributes?: Readonly<Record<string, Attribute>>;
  readonly block_types?: Readonly<Record<string, { readonly block: Block }>>;
}

interface Schemas {
  readonly provider_schemas: Readonly<
    Record<
      string,
      { readonly resource_schemas: Readonly<Record<string, { readonly block: Block }>> }
    >
  >;
}

/** `a b(c d)`: an attribute `a`, and a block `b` with the attributes `c` and `d`. */
function namesOf({ attributes = {}, block_types: blocks = {} }: Block, depth = 0): string {
  const nested = (name: string, block: Block) =>
    // Statements of a firewall hold each other to a depth that no table reads.
    depth > 6 ? name : `${name}(${namesOf(block, depth + 1)})`;
  return [
    ...Object.entries(attributes).map(([name, { nested_type: type }]) =>
      type?.attributes === undefined ? name : nested(name, { attributes: type.attributes }),
    ),
    ...Object.entries(blocks).map(([name, { block }]) => nested(name, block)),
  ]
    .sort()
    .join(" ");
}

const dir = mkdtempSync(join(tmpdir(), "tf-likec4-schema-"));
try {
  writeFileSync(
    join(dir, "main.tf"),
    `terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "${VERSION}"
    }
  }
}
`,
  );
  const terraform = (...args: string[]) =>
    execFileSync("terraform", args, { cwd: dir, encoding: "utf8", maxBuffer: 1 << 30 });
  terraform("init", "-input=false", "-no-color");
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the documented format of the command
  const schemas = JSON.parse(terraform("providers", "schema", "-json")) as Schemas;
  const [aws] = Object.values(schemas.provider_schemas);
  if (aws === undefined) throw new Error("terraform providers schema has no provider");
  const types = Object.entries(aws.resource_schemas).sort(([a], [b]) => (a < b ? -1 : 1));
  writeFileSync(
    OUT,
    `${JSON.stringify(
      {
        version: VERSION,
        types: Object.fromEntries(
          types.map(([type, { block }]) => [
            type,
            /^aws_(?:quicksight|wafv2_(?:web_acl|rule_group)|lexv2)/.test(type)
              ? namesOf(block, 4)
              : namesOf(block),
          ]),
        ),
      },
      null,
      1,
    )}\n`,
  );
  console.log(`Wrote ${OUT} (${types.length} types)`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
