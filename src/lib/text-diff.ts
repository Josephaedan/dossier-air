// Word- and line-level differences between two texts, for showing a profile's
// value beside a resume's with what differs marked (the import preview, D2).

export type DiffPart = { text: string; changed: boolean };
export type DiffLine = { parts: DiffPart[]; changed: boolean };

/** Indexes of the items the two lists share, in order (a longest common subsequence). */
function common<T>(a: T[], b: T[]): [number, number][] {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (table[i + 1][j] >= table[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/** Joins neighbouring tokens of the same kind; a space between two changed words counts as changed. */
function parts(tokens: string[], kept: Set<number>): DiffPart[] {
  const changed = tokens.map((token, index) => !kept.has(index));
  tokens.forEach((token, index) => {
    if (/^\s+$/.test(token) && changed[index - 1] && changed[index + 1]) changed[index] = true;
  });
  const out: DiffPart[] = [];
  tokens.forEach((text, index) => {
    const last = out.at(-1);
    if (last && last.changed === changed[index]) last.text += text;
    else out.push({ text, changed: changed[index] });
  });
  return out;
}

/** A text as one part, marked; nothing for an empty one. */
const whole = (text: string): DiffPart[] => (text ? [{ text, changed: true }] : []);

/**
 * The two texts in parts, with the words that differ marked on each side.
 * When they share less than half their words, the whole of each is marked:
 * a rewrite with a few words in common ("for", "people") reads better as a
 * rewrite than as scattered marks.
 */
export function diffWords(before: string, after: string): { before: DiffPart[]; after: DiffPart[] } {
  const a = before.split(/(\s+)/).filter(Boolean);
  const b = after.split(/(\s+)/).filter(Boolean);
  const pairs = common(a, b);
  const words = (tokens: string[]) => tokens.filter((token) => !/^\s+$/.test(token)).length;
  const shared = pairs.filter(([i]) => !/^\s+$/.test(a[i])).length;
  if (shared * 2 < Math.max(words(a), words(b))) return { before: whole(before), after: whole(after) };
  return { before: parts(a, new Set(pairs.map(([i]) => i))), after: parts(b, new Set(pairs.map(([, j]) => j))) };
}

/**
 * Two texts line by line (bullets): lines both have stay unmarked, the rest are
 * marked. Where lines were dropped and added in the same place, they're paired
 * and only the words that differ in them are marked.
 */
export function diffLines(before: string, after: string): { before: DiffLine[]; after: DiffLine[] } {
  const lines = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const a = lines(before);
  const b = lines(after);
  const pairs = [...common(a, b), [a.length, b.length] as [number, number]];
  const out = { before: [] as DiffLine[], after: [] as DiffLine[] };
  let i = 0;
  let j = 0;
  for (const [nextI, nextJ] of pairs) {
    const dropped = a.slice(i, nextI);
    const added = b.slice(j, nextJ);
    dropped.forEach((line, k) => {
      const parts = k < added.length ? diffWords(line, added[k]).before : [{ text: line, changed: true }];
      out.before.push({ parts, changed: true });
    });
    added.forEach((line, k) => {
      const parts = k < dropped.length ? diffWords(dropped[k], line).after : [{ text: line, changed: true }];
      out.after.push({ parts, changed: true });
    });
    if (nextI < a.length) {
      out.before.push({ parts: [{ text: a[nextI], changed: false }], changed: false });
      out.after.push({ parts: [{ text: b[nextJ], changed: false }], changed: false });
    }
    i = nextI + 1;
    j = nextJ + 1;
  }
  return out;
}
