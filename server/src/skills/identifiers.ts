// Names in a query, ported from mcp-ragdown (src/indexing/identifiers.ts). An embedding blurs a name and BM25 finds it
// exactly, so a query that holds one leans on BM25.

/**
 * One alternative per shape: a backtick span; words joined by `_ . / : =` (`max_batch`, `app.ts`, `src/cli.ts`); camel
 * or Pascal case with a capital inside (`useAppForm`, `KeyError`); a flag (`--dry-run`); letters and digits in one
 * word (`k8s`, `v2`); a hyphenated word with a digit (`utf-8`). Hyphenated words without one are left out: `up-to-date`
 * is English, and a kebab-case name in prose is usually also a phrase.
 */
const SHAPE =
  /`[^`\n]+`|[\p{L}\p{N}]+(?:[_./:=][\p{L}\p{N}]+)+|(?<![\p{L}\p{N}])\p{Lu}?\p{Ll}+\p{Lu}[\p{L}\p{N}]*|(?<!\S)--?\p{L}[\p{L}\p{N}-]*|(?<![\p{L}\p{N}])[\p{L}\p{N}]*(?:\p{L}\p{N}|\p{N}\p{L})[\p{L}\p{N}]*|(?<![\p{L}\p{N}-])[\p{L}\p{N}]*\p{N}[\p{L}\p{N}]*-[\p{L}\p{N}-]+|(?<![\p{L}\p{N}-])[\p{L}\p{N}]+-[\p{L}\p{N}]*\p{N}[\p{L}\p{N}]*/gu;

/** Shapes that are prose after all: `e.g.`, `1st`, `10:30`. */
const PROSE = /^(?:(?:\p{L}\.)+\p{L}?|\d+(?:st|nd|rd|th)|\d{1,2}:\d{2})$/iu;

/**
 * Tells whether a query names something exactly, and so should be ranked mostly by BM25.
 *
 * @param query - The free-text query.
 * @returns True when it holds a name, a path, a flag or a quoted span.
 */
export function namesSomething(query: string): boolean {
  return [...query.matchAll(SHAPE)].some((match) => PROSE.test(match[0].trim().replace(/\.$/, '')) === false);
}
