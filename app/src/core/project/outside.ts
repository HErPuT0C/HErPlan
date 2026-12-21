// Changes made to project files from outside (1.0, spec "ИИ-агенты", 4.1–4.3): agents, git or a text editor
// write files while HErPlan has the project open. Here is what does not need the interface: taking files into
// the project data, merging a file changed on both sides (documents by blocks, graphs by node, other JSON by
// field), and the difference between two texts line by line.

import { lexBlocks } from '../../documents/markdown';
import { readDocumentFile } from '../../documents/model';
import type { ProjectSnapshot } from '../../platform/types';
import { COLLECTIONS, SINGLE_FILES } from './files';
import { loadProject } from './load';
import type { JsonObject, ProjectData } from './types';

/** A file as it is on disk now; null: deleted. */
export interface OutsideFile {
  path: string;
  text: string | null;
}

export const isProjectFile = (path: string) =>
  path === SINGLE_FILES.meta ||
  (path.startsWith('data/') && path.endsWith('.json')) ||
  (path.startsWith('documents/') && path.endsWith('.md'));

/** Where a file is in the project data. */
export type FilePlace =
  | { kind: 'single'; key: keyof typeof SINGLE_FILES }
  | { kind: 'collection'; key: keyof typeof COLLECTIONS; id: string }
  | { kind: 'document' }
  | null;

export function placeOf(path: string): FilePlace {
  for (const [key, file] of Object.entries(SINGLE_FILES)) {
    if (file === path) return { kind: 'single', key: key as keyof typeof SINGLE_FILES };
  }
  for (const [key, dir] of Object.entries(COLLECTIONS)) {
    if (path.startsWith(`${dir}/`) && path.endsWith('.json')) {
      const id = path.slice(dir.length + 1, -'.json'.length);
      if (!id.includes('/')) return { kind: 'collection', key: key as keyof typeof COLLECTIONS, id };
    }
  }
  if (path.startsWith('documents/') && path.endsWith('.md')) return { kind: 'document' };
  return null;
}

export interface TakenIn {
  /** Changes the project data to hold the files as they are on disk. */
  recipe: (d: ProjectData) => void;
  /** Documents that moved between ids or went away: id → its file now (null: none). */
  documents: Map<string, string | null>;
  /** Files that could not be read (JSON that does not parse): left as they are in HErPlan. */
  damaged: string[];
}

/**
 * Takes files changed on disk into the project data. `disk` is every text file of the project as HErPlan knows
 * it; `docPaths` the file of each document by id.
 */
export function takeIn(
  disk: ReadonlyMap<string, string>,
  docPaths: ReadonlyMap<string, string>,
  files: readonly OutsideFile[],
): TakenIn | null {
  const texts = new Map(disk);
  for (const f of files) {
    if (f.text === null) texts.delete(f.path);
    else texts.set(f.path, f.text.replace(/^\uFEFF/, ''));
  }
  const snapshot: ProjectSnapshot = {
    files: [...texts].map(([path, text]) => ({ path, text })),
    damaged: [],
    assets: [],
    removedTempFiles: 0,
  };
  const loaded = loadProject(snapshot);
  if (!loaded.ok) return null;
  const next = loaded.data;
  const damaged = new Set(loaded.issues.map((i) => i.path));
  const nextIdOf = new Map(Object.entries(loaded.documentPaths).map(([id, path]) => [path, id]));
  const oldIdOf = new Map([...docPaths].map(([id, path]) => [path, id]));
  const documents = new Map<string, string | null>();
  const steps: ((d: ProjectData) => void)[] = [];
  for (const f of files) {
    if (damaged.has(f.path)) continue;
    const place = placeOf(f.path);
    if (!place) continue;
    if (place.kind === 'single') {
      if (f.text === null) continue;
      const value = next[place.key];
      steps.push((d) => {
        (d as unknown as Record<string, unknown>)[place.key] = structuredClone(value);
      });
    } else if (place.kind === 'collection') {
      const value = next[place.key][place.id];
      steps.push((d) => {
        if (value === undefined) delete d[place.key][place.id];
        else d[place.key][place.id] = structuredClone(value);
      });
    } else {
      const oldId = oldIdOf.get(f.path);
      const newId = nextIdOf.get(f.path);
      const value = newId === undefined ? undefined : next.documents[newId];
      if (oldId !== undefined && oldId !== newId) documents.set(oldId, null);
      if (newId !== undefined) documents.set(newId, f.path);
      steps.push((d) => {
        if (oldId !== undefined && oldId !== newId) delete d.documents[oldId];
        if (newId !== undefined && value !== undefined) d.documents[newId] = structuredClone(value);
      });
    }
  }
  return {
    recipe: (d) => steps.forEach((s) => s(d)),
    documents,
    damaged: [...damaged].filter((p) => files.some((f) => f.path === p)),
  };
}

// ---------- merging a file changed on both sides ----------

export interface Merged {
  text: string;
  /** Places changed differently on both sides; both versions are kept (mine first). */
  conflicts: number;
}

/** Longest common subsequence of two lists, as pairs of indexes. */
function lcs<T>(a: readonly T[], b: readonly T[], eq: (x: T, y: T) => boolean): [number, number][] {
  const n = a.length;
  const m = b.length;
  const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] = eq(a[i], b[j]) ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const out: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (eq(a[i], b[j])) {
      out.push([i, j]);
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) i++;
    else j++;
  }
  return out;
}

/**
 * Three-way merge of lists (diff3): what only one side changed is taken from it, what both changed alike once;
 * what both changed differently keeps both, mine first.
 */
export function merge3<T>(base: readonly T[], mine: readonly T[], theirs: readonly T[], eq: (x: T, y: T) => boolean) {
  const mm = new Map(lcs(base, mine, eq));
  const tm = new Map(lcs(base, theirs, eq));
  const out: T[] = [];
  let conflicts = 0;
  let b = 0;
  let m = 0;
  let t = 0;
  // Stable points: base items kept on both sides.
  const stable = base.map((_, i) => i).filter((i) => mm.has(i) && tm.has(i));
  for (const s of [...stable, base.length]) {
    const mEnd = s === base.length ? mine.length : mm.get(s)!;
    const tEnd = s === base.length ? theirs.length : tm.get(s)!;
    const bChunk = base.slice(b, s);
    const mChunk = mine.slice(m, mEnd);
    const tChunk = theirs.slice(t, tEnd);
    const same = (x: readonly T[], y: readonly T[]) => x.length === y.length && x.every((v, i) => eq(v, y[i]));
    // One side only added blocks before or after the base ones: its additions go around the other side's edit.
    const around = (wide: readonly T[], other: readonly T[]): T[] | null => {
      for (let k = 0; k + bChunk.length <= wide.length; k++) {
        if (same(wide.slice(k, k + bChunk.length), bChunk)) {
          return [...wide.slice(0, k), ...other, ...wide.slice(k + bChunk.length)];
        }
      }
      return null;
    };
    if (same(mChunk, bChunk)) out.push(...tChunk);
    else if (same(tChunk, bChunk) || same(mChunk, tChunk)) out.push(...mChunk);
    else {
      // Blocks edited in place on both sides, each block on one side only: block by block.
      const inPlace =
        mChunk.length === bChunk.length && tChunk.length === bChunk.length
          ? bChunk.every((x, i) => eq(mChunk[i], x) || eq(tChunk[i], x) || eq(mChunk[i], tChunk[i]))
            ? bChunk.map((x, i) => (eq(mChunk[i], x) ? tChunk[i] : mChunk[i]))
            : null
          : null;
      const joined = inPlace ?? (bChunk.length ? (around(tChunk, mChunk) ?? around(mChunk, tChunk)) : null);
      if (joined) out.push(...joined);
      else {
        conflicts++;
        out.push(...mChunk, ...tChunk);
      }
    }
    if (s < base.length) out.push(mine[mEnd]);
    b = s + 1;
    m = mEnd + 1;
    t = tEnd + 1;
  }
  return { items: out, conflicts };
}

/** The top-level blocks of a Markdown text, each with the blank lines after it. */
function blocksOf(body: string): string[] {
  if (!body) return [];
  const out: string[] = [];
  for (const token of lexBlocks(body)) {
    if (token.type === 'space' && out.length) out[out.length - 1] += token.raw;
    else out.push(token.raw);
  }
  return out;
}

/** A document changed in HErPlan and outside: merged by blocks; the front matter of the outside version. */
export function mergeDocument(path: string, base: string, mine: string, theirs: string): Merged {
  const split = (text: string) => {
    const doc = readDocumentFile(path, text);
    const at = text.replace(/\r\n/g, '\n').length - doc.body.length;
    return { head: text.replace(/\r\n/g, '\n').slice(0, at), body: doc.body };
  };
  const [b, m, t] = [split(base), split(mine), split(theirs)];
  const norm = (s: string) => s.replace(/\s+$/, '');
  const baseBlocks = blocksOf(b.body);
  // Anchors HErPlan gave headings when the owner typed (1.0) are no edit of theirs: such a heading merges as
  // the base one, and gets its anchor again with the next edit.
  const baseText = new Set(baseBlocks.map(norm));
  const mineBlocks = blocksOf(m.body).map((x) => {
    const a = /^(#{1,6}[^\n]*?)[ \t]+\{#([A-Za-z0-9_-]+)\}[ \t]*(\n*)$/.exec(x);
    return a && !b.body.includes(`{#${a[2]}}`) && baseText.has(norm(a[1])) ? a[1] + a[3] : x;
  });
  const merged = merge3(baseBlocks, mineBlocks, blocksOf(t.body), (x, y) => norm(x) === norm(y));
  const blocks = merged.items.map((x, i) => (i < merged.items.length - 1 && !/\n\n$/.test(x) ? `${norm(x)}\n\n` : x));
  // The front matter line by line: "updated-by" set here and a key added outside both stay.
  const lines = (head: string) => head.split(/(?<=\n)/);
  const head = merge3(lines(b.head), lines(m.head), lines(t.head), (x, y) => x === y);
  return { text: head.items.join('') + blocks.join(''), conflicts: merged.conflicts + head.conflicts };
}

const sameJson = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);

/** Merges two objects changed from one base field by field; a field changed on both sides keeps mine. */
function mergeFields(
  base: JsonObject,
  mine: JsonObject,
  theirs: JsonObject,
  byId: boolean,
): { value: JsonObject; conflicts: number } {
  const out: JsonObject = {};
  let conflicts = 0;
  const keys = new Set([...Object.keys(mine), ...Object.keys(theirs), ...Object.keys(base)]);
  for (const key of keys) {
    const [b, m, t] = [base[key], mine[key], theirs[key]];
    let value: unknown;
    if (sameJson(m, b)) value = t;
    else if (sameJson(t, b) || sameJson(m, t)) value = m;
    else if (byId && Array.isArray(b) && Array.isArray(m) && Array.isArray(t) && [b, m, t].every(hasIds)) {
      const r = mergeById(b as JsonObject[], m as JsonObject[], t as JsonObject[]);
      value = r.items;
      conflicts += r.conflicts;
    } else {
      value = m;
      conflicts++;
    }
    if (value !== undefined) out[key] = value;
  }
  return { value: out, conflicts };
}

const hasIds = (list: unknown[]) =>
  list.every((x) => x !== null && typeof x === 'object' && typeof (x as JsonObject).id === 'string');

/** Lists of objects with ids (nodes, edges): merged by id; an object changed on both sides keeps mine. */
function mergeById(base: JsonObject[], mine: JsonObject[], theirs: JsonObject[]) {
  const byId = (l: JsonObject[]) => new Map(l.map((x) => [String(x.id), x]));
  const [b, m, t] = [byId(base), byId(mine), byId(theirs)];
  let conflicts = 0;
  const pick = (id: string): JsonObject | undefined => {
    const [bx, mx, tx] = [b.get(id), m.get(id), t.get(id)];
    if (sameJson(mx, bx)) return tx;
    if (sameJson(tx, bx) || sameJson(mx, tx)) return mx;
    if (!mx || !tx) return mx ?? tx; // deleted on one side, changed on the other: the change stays
    conflicts++;
    return mx;
  };
  // Order: mine, then what is new in theirs.
  const ids = [...m.keys(), ...[...t.keys()].filter((id) => !m.has(id) && !b.has(id))];
  for (const id of b.keys()) if (!m.has(id) && t.has(id) && !ids.includes(id)) ids.push(id);
  const items = ids.map(pick).filter((x): x is JsonObject => x !== undefined);
  return { items, conflicts };
}

/** A JSON file changed in HErPlan and outside: graphs by node and edge, other objects by field. */
export function mergeJsonFile(base: string, mine: string, theirs: string): Merged | null {
  const parse = (s: string): JsonObject | null => {
    try {
      const v: unknown = JSON.parse(s.replace(/^\uFEFF/, ''));
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : null;
    } catch {
      return null;
    }
  };
  const [b, m, t] = [parse(base), parse(mine), parse(theirs)];
  if (!b || !m || !t) return null;
  const r = mergeFields(b, m, t, true);
  return { text: `${JSON.stringify(r.value, null, 2)}\n`, conflicts: r.conflicts };
}

/** Merges a file changed on both sides; null when it cannot be merged (a damaged JSON). */
export function mergeFile(path: string, base: string, mine: string, theirs: string): Merged | null {
  if (path.endsWith('.md')) return mergeDocument(path, base, mine, theirs);
  if (path.endsWith('.json')) return mergeJsonFile(base, mine, theirs);
  return null;
}

// ---------- the difference between two texts ----------

export interface DiffLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

/** Line by line: what was removed from `before` and added in `after`. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n/g, '\n').split('\n');
  const b = after.replace(/\r\n/g, '\n').split('\n');
  // Common head and tail first: the table of the rest stays small for long files.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const am = a.slice(head, a.length - tail);
  const bm = b.slice(head, b.length - tail);
  const out: DiffLine[] = a.slice(0, head).map((text) => ({ kind: 'same', text }));
  if (am.length * bm.length > 4_000_000) {
    out.push(
      ...am.map((text) => ({ kind: 'removed' as const, text })),
      ...bm.map((text) => ({ kind: 'added' as const, text })),
    );
  } else {
    let i = 0;
    let j = 0;
    for (const [x, y] of lcs(am, bm, (p, q) => p === q)) {
      while (i < x) out.push({ kind: 'removed', text: am[i++] });
      while (j < y) out.push({ kind: 'added', text: bm[j++] });
      out.push({ kind: 'same', text: am[i] });
      i++;
      j++;
    }
    while (i < am.length) out.push({ kind: 'removed', text: am[i++] });
    while (j < bm.length) out.push({ kind: 'added', text: bm[j++] });
  }
  out.push(...a.slice(a.length - tail).map((text) => ({ kind: 'same' as const, text })));
  return out;
}
