// "A task for Claude" (1.0, spec "ИИ-агенты" 7.4): a ready phrase for the chat about a task, a section of a
// document, a graph or a node — its name, id, file, anchor, and what changed since the phrase was copied last
// time. The text of the object at that time is kept (in the project's snapshot store), so the change can be told.

import { serializeJson } from '../core/project/files';
import type { ProjectData } from '../core/project/types';
import { asDocument, documentFilePath } from '../documents/model';
import { docTitle, findSection, sectionsOf } from '../documents/sections';
import { t, type MessageKey } from '../i18n';
import { graphTitle } from '../story/flow';
import { graphOf } from '../story/model';
import { findTask, taskStatus, type TaskStatus } from '../tasks/model';
import { sectionSpan, sectionText } from '../agents/docEdit';

export const STATUS_NAMES: Record<TaskStatus, MessageKey> = {
  todo: 'tasks.status.todo',
  doing: 'tasks.status.doing',
  done: 'tasks.status.done',
};

export type BriefSubject =
  | { kind: 'task'; id: string }
  | { kind: 'document'; id: string; anchor?: string | null }
  | { kind: 'graph'; id: string }
  | { kind: 'node'; graph: string; id: string };

/** The key the last copy is kept under. */
export function briefKey(s: BriefSubject): string {
  if (s.kind === 'document') return s.anchor ? `document:${s.id}#${s.anchor}` : `document:${s.id}`;
  if (s.kind === 'node') return `node:${s.graph}/${s.id}`;
  return `${s.kind}:${s.id}`;
}

/** What the object is now, as text to keep and compare with next time; null when it is gone. */
export function subjectText(data: ProjectData, s: BriefSubject): string | null {
  switch (s.kind) {
    case 'task': {
      const found = findTask(data, s.id);
      return found && !found.trashed ? serializeJson({ ...found.task, list: found.list?.name ?? null }) : null;
    }
    case 'document': {
      const doc = asDocument(data.documents[s.id]);
      if (!doc || doc.trashedAt) return null;
      if (!s.anchor) return doc.body;
      const span = sectionSpan(doc.body, s.anchor);
      return span ? sectionText(doc.body, span) : null;
    }
    case 'graph': {
      const g = graphOf(data, s.id);
      return g ? serializeJson(g) : null;
    }
    case 'node': {
      const n = graphOf(data, s.graph)?.nodes.find((x) => x.id === s.id);
      return n ? serializeJson(n) : null;
    }
  }
}

const quote = (s: string) => `«${s || t('story.untitled')}»`;
const list = (items: string[], max = 6) =>
  items.length > max
    ? `${items.slice(0, max).map(quote).join(', ')} ${t('brief.more', { count: items.length - max })}`
    : items.map(quote).join(', ');

/** What changed in a document or a section: sections changed, added, gone. */
function textChanges(before: string, now: string): string[] {
  const parts = (body: string) => {
    const out = new Map<string, { title: string; text: string }>();
    const sections = sectionsOf(body);
    sections.forEach((sec, i) => {
      const key = sec.anchor ?? `${sec.level}:${sec.text}`;
      const span = sectionSpan(body, sec.anchor ?? sec.text);
      const end = sections[i + 1]?.line ?? Number.MAX_SAFE_INTEGER;
      const text = span ? sectionText(body, span) : '';
      // Only its own lines, not those of its subsections.
      out.set(key, {
        title: sec.text,
        text: text
          .split('\n')
          .slice(0, Math.max(1, end - sec.line))
          .join('\n'),
      });
    });
    const first = sections[0]?.line ?? Number.MAX_SAFE_INTEGER;
    out.set('', {
      title: '',
      text: body
        .split('\n')
        .slice(0, first - 1)
        .join('\n')
        .trim(),
    });
    return out;
  };
  const a = parts(before);
  const b = parts(now);
  const changed = [...b].filter(([k, v]) => a.has(k) && a.get(k)!.text !== v.text).map(([, v]) => v.title);
  const added = [...b].filter(([k]) => !a.has(k)).map(([, v]) => v.title);
  const gone = [...a].filter(([k]) => !b.has(k)).map(([, v]) => v.title);
  const out: string[] = [];
  const intro = changed.includes('');
  const named = changed.filter(Boolean);
  if (intro) out.push(t('brief.change.intro'));
  if (named.length) out.push(t('brief.change.sections', { list: list(named), count: named.length }));
  if (added.length) out.push(t('brief.change.added', { list: list(added), count: added.length }));
  if (gone.length) out.push(t('brief.change.gone', { list: list(gone), count: gone.length }));
  if (!out.length && before !== now) out.push(t('brief.change.text'));
  return out;
}

type Json = Record<string, unknown>;

/** What changed in a graph: nodes added, changed, gone; edges. */
function graphChanges(before: string, now: string): string[] {
  let a: Json;
  let b: Json;
  try {
    a = JSON.parse(before) as Json;
    b = JSON.parse(now) as Json;
  } catch {
    return [t('brief.change.text')];
  }
  const nodes = (g: Json) =>
    new Map((Array.isArray(g.nodes) ? (g.nodes as Json[]) : []).map((n) => [String(n.id), n] as const));
  const title = (n: Json) => String(n.title ?? '') || String(n.text ?? '').slice(0, 40);
  const na = nodes(a);
  const nb = nodes(b);
  const added = [...nb].filter(([id]) => !na.has(id)).map(([, n]) => title(n));
  const gone = [...na].filter(([id]) => !nb.has(id)).map(([, n]) => title(n));
  const changed = [...nb]
    .filter(([id, n]) => na.has(id) && JSON.stringify(na.get(id)) !== JSON.stringify(n))
    .map(([, n]) => title(n));
  const edges = (g: Json) => (Array.isArray(g.edges) ? JSON.stringify(g.edges) : '');
  const out: string[] = [];
  if (added.length) out.push(t('brief.change.nodesAdded', { list: list(added), count: added.length }));
  if (changed.length) out.push(t('brief.change.nodesChanged', { list: list(changed), count: changed.length }));
  if (gone.length) out.push(t('brief.change.nodesGone', { list: list(gone), count: gone.length }));
  if (edges(a) !== edges(b)) out.push(t('brief.change.edges'));
  if (!out.length && before !== now) out.push(t('brief.change.other'));
  return out;
}

/** Which fields of an object changed (a task, a node). */
function fieldChanges(before: string, now: string, names: Record<string, string>): string[] {
  let a: Json;
  let b: Json;
  try {
    a = JSON.parse(before) as Json;
    b = JSON.parse(now) as Json;
  } catch {
    return [t('brief.change.text')];
  }
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (k) => !['updatedAt', 'edited', 'x', 'y', 'w', 'h'].includes(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k]),
  );
  if (!keys.length) return before !== now ? [t('brief.change.place')] : [];
  return [t('brief.change.fields', { list: keys.map((k) => names[k] ?? k).join(', ') })];
}

export interface Brief {
  /** The phrase for the chat. */
  text: string;
  /** What to keep for next time; null when the object is gone. */
  keep: string | null;
}

/**
 * The phrase. `last` — what the object was when the phrase was copied last time (its text and when), or null
 * the first time.
 */
export function briefText(
  data: ProjectData,
  s: BriefSubject,
  last: { text: string; at: string } | null,
  formatDate: (at: string) => string,
): Brief | null {
  const now = subjectText(data, s);
  if (now === null) return null;
  let changes: string[] = [];
  if (last) {
    if (s.kind === 'document') changes = textChanges(last.text, now);
    else if (s.kind === 'graph') changes = graphChanges(last.text, now);
    else
      changes = fieldChanges(last.text, now, {
        title: t('brief.field.title'),
        description: t('brief.field.description'),
        text: t('brief.field.text'),
        lines: t('brief.field.lines'),
        options: t('brief.field.options'),
        checklist: t('brief.field.checklist'),
        labels: t('brief.field.labels'),
        links: t('brief.field.links'),
        list: t('brief.field.list'),
        status: t('brief.field.status'),
        assignee: t('brief.field.assignee'),
        result: t('brief.field.result'),
      });
  }
  const what = !last
    ? t('brief.first')
    : changes.length
      ? t('brief.since', { date: formatDate(last.at), changes: changes.join('; ') })
      : t('brief.same', { date: formatDate(last.at) });
  let head = '';
  switch (s.kind) {
    case 'task': {
      const found = findTask(data, s.id)!;
      const status = taskStatus(found.list, found.task);
      head = t('brief.task', {
        title: found.task.title || t('story.untitled'),
        id: s.id,
        board: found.board.name || t('story.untitled'),
        file: `data/boards/${found.board.id}.json`,
        status: t(status ? STATUS_NAMES[status] : 'tasks.status.none'),
      });
      break;
    }
    case 'document': {
      const doc = asDocument(data.documents[s.id])!;
      const file = documentFilePath(doc);
      const section = s.anchor ? findSection(doc, s.anchor) : null;
      head = section
        ? t('brief.section', {
            title: docTitle(doc),
            id: doc.id,
            file,
            section: section.text,
            anchor: section.anchor ?? section.text,
          })
        : t('brief.document', { title: docTitle(doc), id: doc.id, file });
      break;
    }
    case 'graph':
      head = t('brief.graph', { title: graphTitle(data, s.id), id: s.id, file: `data/graphs/${s.id}.json` });
      break;
    case 'node': {
      const n = graphOf(data, s.graph)!.nodes.find((x) => x.id === s.id)!;
      head = t('brief.node', {
        title: String(n.title ?? '') || t('story.untitled'),
        id: s.id,
        graph: graphTitle(data, s.graph),
        file: `data/graphs/${s.graph}.json`,
      });
      break;
    }
  }
  return { text: `${head} ${what}`, keep: now };
}
