// Editing one section of a document as text (1.0, spec "ИИ-агенты" 6.5, `write_doc`): a section runs from its
// heading to the next heading of the same or a higher level. Anchors stay: a section replaced by text whose
// first heading has none keeps the anchor it had; other new headings get new anchors, as when HErPlan saves.

import { ANCHOR_RE } from '../documents/anchor';
import { newAnchor } from '../documents/model';
import { findSection, sectionsOf, type Section } from '../documents/sections';

export type WriteMode = 'replace' | 'append' | 'insert_after';

export interface SectionSpan {
  section: Section;
  /** Lines [from, to) of the body, from 0: the heading line and everything up to the next section. */
  from: number;
  to: number;
}

const lines = (body: string) => body.split('\n');

/** Where a section is in the body, by its anchor or its heading. */
export function sectionSpan(body: string, wanted: string): SectionSpan | null {
  const section = findSection({ id: '', path: '', body, front: [], trashedAt: null }, wanted);
  if (!section) return null;
  const all = sectionsOf(body);
  const next = all.find((s) => s.line > section.line && s.level <= section.level);
  const count = lines(body).length;
  return { section, from: section.line - 1, to: next ? next.line - 1 : count };
}

/** The text of a section, its heading included. */
export function sectionText(body: string, span: SectionSpan): string {
  return trimEnd(lines(body).slice(span.from, span.to)).join('\n');
}

const trimEnd = (list: string[]) => {
  let end = list.length;
  while (end > 0 && !list[end - 1].trim()) end--;
  return list.slice(0, end);
};

/** Headings of a text without an anchor get one; `keep` goes to the first heading if it has none. */
export function withAnchors(text: string, taken: Set<string>, keep: string | null = null): string {
  const heads = sectionsOf(text);
  if (!heads.length) return text;
  const out = lines(text);
  heads.forEach((h, i) => {
    if (h.anchor) {
      taken.add(h.anchor);
      return;
    }
    const line = out[h.line - 1].replace(/[ \t]+$/, '');
    if (ANCHOR_RE.test(line)) return;
    const anchor = i === 0 && keep && !taken.has(keep) ? keep : newAnchor(taken);
    taken.add(anchor);
    out[h.line - 1] = /^ {0,3}#{1,6}$/.test(line) ? `${line} {#${anchor}}` : `${line} {#${anchor}}`;
  });
  return out.join('\n');
}

/** Anchors used in a body. */
export const anchorsOf = (body: string) => new Set(sectionsOf(body).flatMap((s) => (s.anchor ? [s.anchor] : [])));

const block = (text: string) => trimEnd(text.replace(/\r\n?/g, '\n').split('\n'));

/**
 * The body after writing `text` into it. Without a section: `replace` replaces the whole text, `append` adds to
 * its end, `insert_after` is not possible. Returns null when the section is not there.
 */
export function writeSection(
  body: string,
  anchor: string | null,
  mode: WriteMode,
  text: string,
): { body: string; anchor: string | null } | null {
  const all = lines(body);
  if (!anchor) {
    if (mode === 'insert_after') return null;
    const taken = mode === 'append' ? anchorsOf(body) : new Set<string>();
    const added = withAnchors(block(text).join('\n'), taken);
    if (mode === 'replace') return { body: ensureEnd(added), anchor: null };
    const kept = trimEnd(all);
    return { body: ensureEnd([...kept, ...(kept.length ? [''] : []), added].join('\n')), anchor: null };
  }
  const span = sectionSpan(body, anchor);
  if (!span) return null;
  const own = span.section.anchor;
  const taken = anchorsOf(body);
  if (mode === 'replace' && own) taken.delete(own);
  const added = withAnchors(block(text).join('\n'), taken, mode === 'replace' ? own : null);
  const before = all.slice(0, span.from);
  const inside = trimEnd(all.slice(span.from, span.to));
  const after = all.slice(span.to);
  const gap = after.length && after.some((l) => l.trim()) ? [''] : [];
  let middle: string[];
  if (mode === 'replace') middle = [added];
  else if (mode === 'append') middle = [...inside, '', added];
  else middle = [...inside, '', added];
  const first = sectionsOf(added)[0];
  const result = [...before, ...middle, ...gap, ...after.slice(firstContent(after))].join('\n');
  return {
    body: ensureEnd(result),
    anchor: mode === 'append' ? own : (first?.anchor ?? own),
  };
}

const firstContent = (list: string[]) => {
  let i = 0;
  while (i < list.length && !list[i].trim()) i++;
  return i;
};

const ensureEnd = (s: string) => (s.endsWith('\n') ? s : `${s}\n`);
