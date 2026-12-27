/** What a `catch` caught, as an Error. Anything else is no failure of the code in the `try`, so it is thrown again. */
export function asError(error: unknown): Error {
  if (error instanceof Error) return error;
  throw error;
}

/**
 * What `JSON.parse` says is wrong with a text, without its words: those quote the text, and a plan has
 * passwords in it.
 */
export function jsonProblem(error: unknown): string {
  const { message } = asError(error);
  if (message === "Unexpected end of JSON input") return "it ends too early";
  const [, line, column] =
    /^[^"]* at position \d+ \(line (\d+) column (\d+)\)$/.exec(message) ?? [];
  return line === undefined
    ? "a character that JSON does not allow"
    : `line ${line}, column ${column}`;
}

/** An input problem the user can fix. The CLI maps it to exit code 2. */
export class InputError extends Error {
  override readonly name = "InputError";

  constructor(cause: string, fix: string) {
    super(`${cause}\nFix: ${fix}`);
  }
}
