// Sections of documents and the links of 1.0 that lead to them (spec "ИИ-агенты" 5.4): a heading keeps an
// anchor `{#k3f9qz}` that survives renaming and renumbering; `[[<id>#<anchor>]]` and `[[Title#Section]]` lead to
// a section, `[[<id>]]` or `[[Title]]` to a document, `[[<graph>/<node>]]` to a story node. Read from the text,
// like the links of 0.5 (links.ts), so nothing has to be kept in step.

import type { ProjectData } from '../core/project/types';
import { frontValue } from './front';
import { headingAnchor } from './markdown';
import { asDocument, docName, listDocuments, type DocumentFile } from './model';

export interface Section {
  level: number;
  /** The heading as shown, without its anchor. */
  text: string;
  anchor: string | null;
  /** Line in the body, from 1. */
  line: number;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;

/** Headings of a Markdown text, outside code blocks. */
export function sectionsOf(body: string): Section[] {
  const out: Section[] = [];
  let fence: string | null = null;
  body.split(/\r?\n/).forEach((line, i) => {
    const f = FENCE.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.slice(f[0].length).trim()) fence = null;
      return;
    }
    if (f) {
      fence = f[1];
      return;
    }
    const m = ATX.exec(line);
    if (!m) return;
    const raw = (m[2] ?? '').replace(/[ \t]+#+$/, '');
    const { text, anchor } = headingAnchor(raw);
    out.push({ level: m[1].length, text: plain(text), anchor, line: i + 1 });
  });
  return out;
}

/** A heading's Markdown as it reads: without escapes, emphasis and link syntax. */
const plain = (s: string) =>
  s
    .replace(/\[\[(?:(?:ent|node|doc|asset):)?[^|\]]*\|([^|\]]*)(?:\|[^\]]*)?\]\]/g, '$1')
    .replace(/\[\[([^\]]*)\]\]/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/(\*\*|__|~~|\*|`)/g, '')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .trim();

/** Compared loosely: letter case, spaces and the numbering of sections ("4.2.") do not matter. */
export const sectionKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/^\s*(?:\d+[.)]?)+(?:\s+|$)/, '')
    .replace(/\s+/g, ' ')
    .trim();

/** The title of a document: `title` of its front matter, else its file name. */
export const docTitle = (doc: DocumentFile) => frontValue(doc.front, 'title') ?? docName(doc.path);

export type WikiTarget =
  | { kind: 'doc'; id: string; section: Section | null; anchor: string | null }
  | { kind: 'node'; ref: string }
  | { kind: 'other'; ref: string };

/** A document by id, title or path ("Квесты/Келья"), not in the trash. */
export function findDocument(data: Pick<ProjectData, 'documents'>, name: string): DocumentFile | null {
  const own = asDocument(data.documents[name]);
  if (own && !own.trashedAt) return own;
  const key = name.trim().toLowerCase();
  const all = listDocuments(data);
  return (
    all.find((d) => d.path.toLowerCase() === key) ??
    all.find((d) => docTitle(d).toLowerCase() === key) ??
    all.find((d) => docName(d.path).toLowerCase() === key) ??
    null
  );
}

/** A section by its anchor or by its heading. */
export function findSection(doc: DocumentFile, wanted: string): Section | null {
  const sections = sectionsOf(doc.body);
  const key = sectionKey(wanted);
  return (
    sections.find((s) => s.anchor === wanted) ??
    sections.find((s) => sectionKey(s.text) === key) ??
    (key ? (sections.find((s) => sectionKey(s.text).startsWith(key)) ?? null) : null)
  );
}

/** Where a link `[[target]]` leads, by the documents alone (a node or a card is told by its ids). */
export function resolveWiki(data: Pick<ProjectData, 'documents'>, target: string): WikiTarget {
  const hash = target.indexOf('#');
  const name = (hash < 0 ? target : target.slice(0, hash)).trim();
  const part = hash < 0 ? null : target.slice(hash + 1).trim();
  const doc = name ? findDocument(data, name) : null;
  if (doc) {
    const section = part ? findSection(doc, part) : null;
    return { kind: 'doc', id: doc.id, section, anchor: part ? (section?.anchor ?? part) : null };
  }
  if (hash < 0 && /^[^/\s]+\/[^/\s]+$/.test(name)) return { kind: 'node', ref: name };
  return { kind: 'other', ref: name };
}

const WIKI = /\[\[(?!(?:ent|node|doc|asset):)([^[\]|\n\\]+?)(?:\\?\|[^[\]\n]*?)?\]\]/g;
const HTML_WIKI = /data-wiki="([^"]+)"/g;

/** Targets of the links `[[…]]` of 1.0 in a text, in order. */
export function wikiTargetsIn(body: string): string[] {
  const unattr = (s: string) =>
    s
      .replace(/&lt;/g, '<')
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&');
  return [...[...body.matchAll(WIKI)].map((m) => m[1]), ...[...body.matchAll(HTML_WIKI)].map((m) => unattr(m[1]))];
}

export interface SectionLink {
  from: DocumentFile;
  /** The section linked to, or null: the whole document. */
  section: Section | null;
}

/** Links of other documents (and of this one, to its sections) to a document and its sections. */
export function linksToDocument(data: Pick<ProjectData, 'documents'>, id: string): SectionLink[] {
  const out: SectionLink[] = [];
  for (const from of listDocuments(data)) {
    const seen = new Set<string>();
    for (const target of wikiTargetsIn(from.body)) {
      const to = resolveWiki(data, target);
      if (to.kind !== 'doc' || to.id !== id) continue;
      if (from.id === id && !to.section) continue;
      const key = to.section?.anchor ?? to.section?.text ?? '';
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ from, section: to.section });
    }
  }
  return out;
}
