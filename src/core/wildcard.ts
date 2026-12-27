/** Whether `text` is one of those that a pattern of IAM names, where `*` is any text and `?` any letter. */
export function matches(pattern: string, text: string): boolean {
  let at = 0;
  let next = 0;
  /** The last `*`, and where the text after what it holds starts. */
  let star = -1;
  let after = 0;
  while (next < text.length)
    if (pattern[at] === "*") {
      star = at++;
      after = next;
    } else if (pattern[at] === "?" || pattern[at] === text[next]) {
      at++;
      next++;
    } else if (star >= 0) {
      at = star + 1;
      next = ++after;
    } else return false;
  return /^\**$/.test(pattern.slice(at));
}
