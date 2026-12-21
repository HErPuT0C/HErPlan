// Where the id of an object is written in the text of the project (1.0, spec "ИИ-агенты" 5.5): conditions,
// effects, texts of nodes, lines and options, labels of edges, cards, tasks, documents. Deleting an object that
// is mentioned somewhere asks first and shows where (a condition `видел(<id реплики>)` would point nowhere).

import type { ProjectData } from '../core/project/types';
import { docName, listDocuments } from '../documents/model';
import { resolveWiki, wikiTargetsIn } from '../documents/sections';
import { asEntity } from '../story/entities';
import { allGraphs, asStory } from '../story/model';
import { listBoards } from '../tasks/model';

export type MentionPlace =
  | { view: 'node'; graph: string; node: string }
  | { view: 'document'; id: string }
  | { view: 'entity'; id: string }
  | { view: 'task'; id: string };

export interface Mention {
  place: MentionPlace;
  /** What holds it: "Условие варианта «Пощадить»", a document's name… (filled by the interface from `what`). */
  what: { kind: 'node' | 'line' | 'option' | 'edge' | 'document' | 'entity' | 'task'; name: string; field: string };
  /** The text around the id. */
  snippet: string;
  id: string;
}

/** Objects deleted with the one asked: their own text does not count. */
export interface Skip {
  graph?: string;
  nodes?: ReadonlySet<string>;
  /** Lines and options, by id (in any graph). */
  parts?: ReadonlySet<string>;
  documents?: ReadonlySet<string>;
  entities?: ReadonlySet<string>;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tokenRe = (ids: readonly string[]) =>
  new RegExp(`(?<![0-9A-Za-z_])(${ids.map(escapeRe).join('|')})(?![0-9A-Za-z_])`);

const snippetAt = (text: string, at: number, len: number) => {
  const from = Math.max(0, at - 40);
  const to = Math.min(text.length, at + len + 40);
  return `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ')}${to < text.length ? '…' : ''}`;
};

/** Keys whose strings are text a person or an agent writes. */
const TEXT_KEYS = new Set([
  'text',
  'title',
  'expr',
  'effects',
  'condition',
  'comment',
  'note',
  'when',
  'label',
  'description',
]);

/** Strings of text keys in a value, anywhere inside it (actions of the game hold them too). */
function texts(value: unknown, key: string, out: { field: string; text: string }[]): void {
  if (typeof value === 'string') {
    if (TEXT_KEYS.has(key) || key === 'args') out.push({ field: key, text: value });
  } else if (Array.isArray(value)) value.forEach((v) => texts(v, key === 'args' ? 'args' : key, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'lines' || k === 'options') continue;
      texts(v, k, out);
    }
  }
}

export function mentionsOf(data: ProjectData, ids: readonly string[], skip: Skip = {}): Mention[] {
  const wanted = ids.filter(Boolean);
  if (!wanted.length) return [];
  const re = tokenRe(wanted);
  const out: Mention[] = [];
  const look = (place: MentionPlace, what: Mention['what'], text: string) => {
    const m = re.exec(text);
    if (m) out.push({ place, what, snippet: snippetAt(text, m.index, m[0].length), id: m[1] });
  };
  for (const g of allGraphs(data)) {
    if (!g || !Array.isArray(g.nodes)) continue;
    const own = skip.graph === g.id;
    for (const raw of g.nodes) {
      if (own && skip.nodes?.has(raw.id)) continue;
      const n = asStory(raw);
      const place: MentionPlace = { view: 'node', graph: g.id, node: n.id };
      const found: { field: string; text: string }[] = [];
      texts(raw, '', found);
      for (const f of found) look(place, { kind: 'node', name: n.title, field: f.field }, f.text);
      for (const [kind, list] of [
        ['line', n.lines ?? []],
        ['option', n.options ?? []],
      ] as const) {
        for (const part of list) {
          if (skip.parts?.has(part.id)) continue;
          const partTexts: { field: string; text: string }[] = [];
          texts(part, '', partTexts);
          for (const f of partTexts) {
            look(place, { kind, name: part.text || n.title, field: f.field }, f.text);
          }
        }
      }
    }
    for (const e of Array.isArray(g.edges) ? g.edges : []) {
      if (own && (skip.nodes?.has(e.from.node) || skip.nodes?.has(e.to.node))) continue;
      const from = g.nodes.find((n) => n.id === e.from.node);
      for (const field of ['condition', 'label'] as const) {
        const text = e[field];
        if (typeof text === 'string' && text) {
          look(
            { view: 'node', graph: g.id, node: e.from.node },
            { kind: 'edge', name: from?.title ?? '', field },
            text,
          );
        }
      }
    }
  }
  for (const doc of listDocuments(data)) {
    if (skip.documents?.has(doc.id)) continue;
    const before = out.length;
    look({ view: 'document', id: doc.id }, { kind: 'document', name: docName(doc.path), field: 'body' }, doc.body);
    if (out.length > before) continue;
    // A link by title (`[[Диздок#Враги]]`) names no id but leads to the document all the same.
    const target = wikiTargetsIn(doc.body).find((x) => {
      const to = resolveWiki(data, x);
      return to.kind === 'doc' && wanted.includes(to.id);
    });
    if (target) {
      out.push({
        place: { view: 'document', id: doc.id },
        what: { kind: 'document', name: docName(doc.path), field: 'body' },
        snippet: `[[${target}]]`,
        id: target,
      });
    }
  }
  for (const raw of Object.values(data.entities)) {
    const e = asEntity(raw);
    if (!e || skip.entities?.has(e.id)) continue;
    const found: { field: string; text: string }[] = [{ field: 'description', text: e.description }];
    for (const [field, v] of Object.entries(e.values)) if (typeof v === 'string') found.push({ field, text: v });
    for (const f of found) look({ view: 'entity', id: e.id }, { kind: 'entity', name: e.name, field: f.field }, f.text);
  }
  for (const board of listBoards(data)) {
    for (const list of board.lists) {
      for (const task of list.tasks) {
        for (const field of ['title', 'description'] as const) {
          look({ view: 'task', id: task.id }, { kind: 'task', name: task.title, field }, task[field]);
        }
      }
    }
  }
  return out;
}

/** The ids gone with these nodes of a graph: the nodes, their lines and options. */
export function idsOfNodes(data: ProjectData, graph: string, nodes: Iterable<string>): string[] {
  const g = allGraphs(data).find((x) => x.id === graph);
  const out: string[] = [];
  for (const id of nodes) {
    out.push(id);
    const n = g?.nodes.find((x) => x.id === id);
    if (!n) continue;
    const s = asStory(n);
    for (const p of [...(s.lines ?? []), ...(s.options ?? [])]) out.push(p.id);
  }
  return out;
}
