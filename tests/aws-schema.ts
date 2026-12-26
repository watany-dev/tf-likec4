import { readFileSync } from "node:fs";

/** The dotted paths of the attributes of every AWS resource type, from the provider itself. */
function pathsOf(names: string): ReadonlySet<string> {
  const paths = new Set<string>();
  const parents: string[] = [];
  let name = "";
  const end = () => {
    if (name !== "") paths.add([...parents, name].join("."));
  };
  for (const char of names)
    if (char === "(") {
      end();
      parents.push(name);
      name = "";
    } else if (char === ")") {
      end();
      parents.pop();
      name = "";
    } else if (char === " ") {
      end();
      name = "";
    } else name += char;
  end();
  return paths;
}

const { types } = JSON.parse(readFileSync("tests/aws-schema.json", "utf8")) as {
  readonly types: Readonly<Record<string, string>>;
};

export const AWS_TYPES: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(types).map(([type, names]) => [type, pathsOf(names)]),
);
