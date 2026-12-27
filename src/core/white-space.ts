// What Go calls white space. That of JavaScript's `trim` has U+FEFF in it, and not U+0085.
export const trimStart = (text: string): string => text.replace(/^\p{White_Space}+/u, "");
export const trimEnd = (text: string): string => text.replace(/\p{White_Space}+$/u, "");
