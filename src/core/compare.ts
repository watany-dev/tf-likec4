/** The place of a UTF-16 unit among the code points: the halves of those past U+FFFF come last. */
const rank = (unit: number): number =>
  unit < 0xd800 ? unit : unit < 0xe000 ? unit + 0x2000 : unit - 0x800;

/** The order that Terraform gives strings, which is that of their code points. */
export function compare(a: string, b: string): number {
  if (a === b) return 0;
  let at = 0;
  while (a[at] === b[at]) at++;
  if (at === a.length) return -1;
  return at === b.length || rank(a.charCodeAt(at)) > rank(b.charCodeAt(at)) ? 1 : -1;
}

export function byKey([a]: readonly [string, unknown], [b]: readonly [string, unknown]): number {
  return compare(a, b);
}
