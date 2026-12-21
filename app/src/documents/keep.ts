// Saving a document without touching what was not edited (1.0, spec "ИИ-агенты", 3.1–3.2). Agents and scripts
// write documents too, in their own Markdown style; HErPlan used to write the whole file in its own style on every
// save, so a document opened in HErPlan changed everywhere (escapes, list markers, tables). Now the text the
// document was read from is cut into its top-level blocks; on save, a block that reads as the same block it was
// is written back exactly as it stood in the file, with the same blank lines around it, and only edited blocks are
// written anew. The result is read back and compared with the editor's document, like every save (F5-10).

import type { JSONContent } from '@tiptap/core';
import { blockKey, fewerEscapes, lexBlocks, parseMarkdown, readBlocks, sameBlocks, writeMarkdown } from './markdown';

/** A piece of the source: one or more top-level blocks as they stand in the file, without blank lines around. */
interface Piece {
  start: number;
  end: number;
  /** Keys of the blocks the piece reads as (see blockKey). */
  keys: string[];
}

/** The source cut into pieces; `gaps[i]` is the text before `pieces[i]` (`gaps[n]`: after the last one). */
interface SourceModel {
  text: string;
  pieces: Piece[];
  gaps: string[];
  /** How many empty paragraphs each gap reads as (blank lines beyond one make empty paragraphs). */
  gapEmpties: number[];
  /** The document the whole source reads as, block keys. */
  whole: string[];
  /** The pieces and gaps read as the whole document does; when not, only an unchanged document is kept. */
  reliable: boolean;
}

const EMPTY_KEY = blockKey({ type: 'paragraph' });

/**
 * Empty paragraphs a run of blank lines makes (blank lines beyond one make empty paragraphs). How many depends on
 * the blocks around it (a list keeps its blank lines, a paragraph swallows one), so it is measured by reading the
 * run with its neighbours. A single blank line makes none.
 */
function emptiesIn(before: string, gap: string, after: string, read: (text: string) => string[]): number {
  if (!gap.includes('\n\n\n')) return 0;
  const all = read(before + gap + after).length;
  return Math.max(0, all - (before ? read(before).length : 0) - (after ? read(after).length : 0));
}

const pieceCache = new Map<string, string[]>();
function keysOf(text: string): string[] {
  const known = pieceCache.get(text);
  if (known) return known;
  const keys = readBlocks(text).map(blockKey);
  if (pieceCache.size > 4000) pieceCache.clear();
  pieceCache.set(text, keys);
  return keys;
}

let lastModel: SourceModel | null = null;

/** The source cut into its blocks (the last one is remembered: saves come one after another). */
export function modelOf(text: string): SourceModel {
  if (lastModel?.text === text) return lastModel;
  const whole = (parseMarkdown(text).content ?? []).map(blockKey);
  const model: SourceModel = { text, pieces: [], gaps: [], gapEmpties: [], whole, reliable: false };
  lastModel = model;
  // Where each token stands in the text.
  const spans: { start: number; end: number; type: string }[] = [];
  let at = 0;
  for (const token of lexBlocks(text)) {
    if (!token.raw) continue;
    let start = at;
    if (!text.startsWith(token.raw, at)) {
      const found = text.indexOf(token.raw, at);
      if (found < 0 || text.slice(at, found).trim()) return model;
      start = found;
    }
    at = start + token.raw.length;
    if (token.type === 'space') continue;
    const content = token.raw.replace(/\s+$/, '');
    if (content) spans.push({ start, end: start + content.length, type: token.type });
  }
  if (text.slice(at).trim()) return model;
  // Definitions of reference links ("[1]: url") make no block but change how others read: they are read with
  // every piece and stay glued to the piece before them.
  const defs = spans.filter((s) => s.type === 'def').map((s) => text.slice(s.start, s.end));
  // A definition given twice reads as text, so only those the piece does not hold are added.
  const read = (piece: string) => {
    const missing = defs.filter((d) => !piece.includes(d));
    return keysOf(missing.length ? `${missing.join('\n')}\n\n${piece}` : piece);
  };
  for (const span of spans) {
    const own = text.slice(span.start, span.end);
    let keys = span.type === 'def' ? [] : read(own);
    // Read alone, a comment or a definition makes only an empty paragraph; an empty paragraph of its own is
    // written as a no-break space.
    if (keys.every((k) => k === EMPTY_KEY) && !/&#160;|&nbsp;|\u00a0/.test(own)) keys = [];
    const prev = model.pieces.at(-1);
    if (!keys.length && prev) {
      // A piece that reads as nothing (a definition, a comment) goes with the one before it.
      prev.end = span.end;
      prev.keys = read(text.slice(prev.start, prev.end));
      continue;
    }
    model.pieces.push({ start: span.start, end: span.end, keys });
  }
  // A first piece that reads as nothing goes with the next one.
  while (model.pieces.length > 1 && !model.pieces[0].keys.length) {
    const [first, next] = model.pieces;
    model.pieces.splice(0, 2, {
      start: first.start,
      end: next.end,
      keys: read(text.slice(first.start, next.end)),
    });
  }
  let prevEnd = 0;
  const own = (i: number) => (model.pieces[i] ? text.slice(model.pieces[i].start, model.pieces[i].end) : '');
  model.pieces.forEach((p, i) => {
    model.gaps.push(text.slice(prevEnd, p.start));
    model.gapEmpties.push(emptiesIn(own(i - 1), model.gaps[i], own(i), read));
    prevEnd = p.end;
  });
  model.gaps.push(text.slice(prevEnd));
  model.gapEmpties.push(emptiesIn(own(model.pieces.length - 1), model.gaps.at(-1)!, '', read));
  const expected: string[] = [];
  model.pieces.forEach((p, i) => {
    for (let k = 0; k < model.gapEmpties[i]; k++) expected.push(EMPTY_KEY);
    expected.push(...p.keys);
  });
  for (let k = 0; k < (model.gapEmpties.at(-1) ?? 0); k++) expected.push(EMPTY_KEY);
  model.reliable = expected.length === whole.length && expected.every((k, i) => k === whole[i]);
  return model;
}

/** Pairs of equal items of two lists in order (a longest common subsequence), after equal heads and tails. */
function match(a: string[], b: string[]): Map<number, number> {
  const out = new Map<number, number>();
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) {
    out.set(head, head);
    head++;
  }
  let ta = a.length;
  let tb = b.length;
  while (ta > head && tb > head && a[ta - 1] === b[tb - 1]) out.set(--ta, --tb);
  const n = ta - head;
  const m = tb - head;
  if (!n || !m) return out;
  // The middle: dynamic programming, fine for the few thousand blocks of a long document.
  const len = new Uint32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      len[at(i, j)] =
        a[head + i] === b[head + j] ? len[at(i + 1, j + 1)] + 1 : Math.max(len[at(i + 1, j)], len[at(i, j + 1)]);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[head + i] === b[head + j]) out.set(head + i++, head + j++);
    else if (len[at(i + 1, j)] >= len[at(i, j + 1)]) i++;
    else j++;
  }
  return out;
}

export interface KeptWrite {
  text: string;
  /** Reading `text` back gives the editor's document. */
  exact: boolean;
  /** Blocks taken from the source as they stood. */
  kept: number;
}

/**
 * The editor's document → Markdown, keeping the source (the text the document was read from, or last written)
 * wherever its blocks were not edited. Without a source, or when nothing is left to keep, everything is written.
 */
export function writeKeeping(input: JSONContent, source: string | null): KeptWrite {
  const doc = withoutTrailingEmpties(input);
  const blocks = doc.content ?? [];
  if (source === null) {
    const w = writeMarkdown(doc);
    return { text: w.text, exact: w.exact, kept: 0 };
  }
  const model = modelOf(source);
  const keys = blocks.map(blockKey);
  // Nothing was edited: the file stays as it is, byte for byte (3.2).
  if (keys.length === model.whole.length && keys.every((k, i) => k === model.whole[i])) {
    return { text: source, exact: true, kept: keys.length };
  }
  const full = (): KeptWrite => {
    const w = writeMarkdown(doc);
    return { text: w.text, exact: w.exact, kept: 0 };
  };
  if (!model.reliable || !model.pieces.length) return full();

  // Expected blocks of the source in order: empties of gaps and blocks of pieces.
  const expected: { key: string; piece: number; gap: number }[] = [];
  const n = model.pieces.length;
  model.pieces.forEach((p, i) => {
    for (let k = 0; k < model.gapEmpties[i]; k++) expected.push({ key: EMPTY_KEY, piece: -1, gap: i });
    p.keys.forEach((key) => expected.push({ key, piece: i, gap: -1 }));
  });
  for (let k = 0; k < model.gapEmpties[n]; k++) expected.push({ key: EMPTY_KEY, piece: -1, gap: n });
  const pairs = match(
    keys,
    expected.map((e) => e.key),
  );
  const docOf = new Map<number, number>();
  for (const [d, x] of pairs) docOf.set(x, d);

  // A piece is kept when all its blocks are matched, one after another in the editor.
  const startOf = new Map<number, number>();
  let x = 0;
  model.pieces.forEach((p, i) => {
    x += model.gapEmpties[i];
    const d0 = docOf.get(x);
    if (d0 !== undefined && p.keys.every((_, k) => pairs.get(d0 + k) === x + k)) startOf.set(i, d0);
    x += p.keys.length;
  });
  const pieceAt = new Map<number, number>();
  for (const [i, d] of startOf) pieceAt.set(d, i);
  const written = new Map<number, string>();
  const fresh = (d: number) => {
    let t = written.get(d);
    if (t === undefined) {
      t = writeMarkdown({ type: 'doc', content: [blocks[d]] }).text.replace(/\n+$/, '');
      written.set(d, t);
    }
    return t;
  };
  const inGap = (g: number, from: number) =>
    from >= 0 &&
    from + model.gapEmpties[g] <= blocks.length &&
    Array.from({ length: model.gapEmpties[g] }, (_, k) => from + k).every(
      (d) => expected[pairs.get(d) ?? -1]?.gap === g,
    );

  /**
   * Strict: a gap keeps its blank lines only between two kept pieces (or a kept piece and an edge). Loose: also
   * next to an edited block, so the empty lines an agent left around a paragraph stay when the paragraph is edited.
   */
  const attempt = (loose: boolean): KeptWrite | null => {
    // Where each kept gap stands in the editor's blocks.
    const gapAt = new Map<number, number>();
    for (let g = 0; g <= n; g++) {
      const left = g === 0 ? 0 : startOf.has(g - 1) ? startOf.get(g - 1)! + model.pieces[g - 1].keys.length : -1;
      const right = g === n ? blocks.length : startOf.has(g) ? startOf.get(g)! : -1;
      const e = model.gapEmpties[g];
      if (left >= 0 && right >= 0 && right - left === e && inGap(g, left)) gapAt.set(left, g);
      else if (loose && e > 0 && left >= 0 && inGap(g, left)) gapAt.set(left, g);
      else if (loose && e > 0 && right >= 0 && inGap(g, right - e)) gapAt.set(right - e, g);
    }
    type Part = { text: string; piece: number } | { gap: number };
    const parts: Part[] = [];
    let kept = 0;
    for (let d = 0; d < blocks.length;) {
      const g = gapAt.get(d);
      if (g !== undefined && model.gapEmpties[g] > 0) {
        parts.push({ gap: g });
        d += model.gapEmpties[g];
        continue;
      }
      const piece = pieceAt.get(d);
      if (piece !== undefined) {
        const p = model.pieces[piece];
        parts.push({ text: source.slice(p.start, p.end), piece });
        kept += p.keys.length;
        d += p.keys.length;
        continue;
      }
      parts.push({ text: fresh(d), piece: -1 });
      d++;
    }
    const gapEnd = gapAt.get(blocks.length);
    if (gapEnd !== undefined && model.gapEmpties[gapEnd] > 0) parts.push({ gap: gapEnd });
    // Text before the first block (blank lines without empty paragraphs) stays when that block was kept.
    const first = parts[0];
    if (first && !('gap' in first) && first.piece === 0 && model.gapEmpties[0] === 0 && model.gaps[0])
      parts.unshift({ gap: 0 });
    // Pieces joined by their own blank lines where those were kept, otherwise by one blank line.
    const keptGaps = new Set(gapAt.values());
    let text = '';
    parts.forEach((p, i) => {
      if ('gap' in p) {
        text += model.gaps[p.gap];
        return;
      }
      const prev = parts[i - 1];
      if (prev && !('gap' in prev)) {
        const own = prev.piece >= 0 && p.piece === prev.piece + 1 && keptGaps.has(p.piece);
        text += own ? model.gaps[p.piece] : '\n\n';
      }
      text += p.text;
    });
    const last = parts.at(-1);
    if (last && !('gap' in last) && last.piece === n - 1 && model.gapEmpties[n] === 0 && keptGaps.has(n))
      text += model.gaps[n];
    if (!text.endsWith('\n')) text += '\n';
    // Read back: anything kept that reads differently next to the new blocks (two lists becoming one) fails.
    return sameBlocks(readBlocks(text), blocks) ? { text, exact: true, kept } : null;
  };
  return attempt(true) ?? attempt(false) ?? full();
}

/**
 * The escapes HErPlan wrote before 1.0 that change nothing, taken out of a document's text (the one-time tidy of
 * 3.1). Each block of the text is tidied on its own and must read the same afterwards; so must the whole.
 */
/**
 * The editor puts an empty paragraph after a table, a list or code at the end of a document, so that there is
 * somewhere to type; it is not part of the text and is not written.
 */
function withoutTrailingEmpties(doc: JSONContent): JSONContent {
  const blocks = doc.content ?? [];
  let end = blocks.length;
  while (end > 0 && blocks[end - 1].type === 'paragraph' && !blocks[end - 1].content?.length) end--;
  return end === blocks.length ? doc : { ...doc, content: blocks.slice(0, end) };
}

export function tidyEscapes(source: string): string {
  const model = modelOf(source);
  if (!model.reliable) {
    const whole = readBlocks(source);
    const out = fewerEscapes(source, (t) => sameBlocks(readBlocks(t), whole));
    return out;
  }
  let text = '';
  model.pieces.forEach((p, i) => {
    const own = source.slice(p.start, p.end);
    const blocks = readBlocks(own);
    text += model.gaps[i] + fewerEscapes(own, (t) => sameBlocks(readBlocks(t), blocks));
  });
  text += model.gaps.at(-1) ?? '';
  return sameBlocks(readBlocks(text), readBlocks(source)) ? text : source;
}
