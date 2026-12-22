// .herplan/index.json (1.0, spec "ИИ-агенты" 5.2): the table of contents of a project for agents. One file tells
// what documents there are, their status and summary, their sections with anchors and line numbers, the graphs,
// boards, cards and pictures, and what was changed outside since the owner last looked. HErPlan writes it (and
// `herplan-cli index`); nobody else should. It is rebuilt from the project's data, so it is never out of step.

import { listCheckLists, listDecisions, listQuestions, pendingIn, supersededBy } from '../collab/model';
import type { ProjectData } from '../core/project/types';
import { frontFields } from '../documents/front';
import { bodyStart, documentFilePath, documentFileText, listDocuments } from '../documents/model';
import { docTitle, sectionsOf } from '../documents/sections';
import { allGraphs } from '../story/model';
import { asEntity } from '../story/entities';
import { listBoards } from '../tasks/model';

export const INDEX_FILE = '.herplan/index.json';

export interface IndexHeading {
  level: number;
  text: string;
  anchor: string | null;
  /** Line in the file, from 1 (the front matter counted). */
  line: number;
}

export interface IndexDocument {
  id: string;
  title: string;
  path: string;
  status: string | null;
  summary: string | null;
  tags: string[];
  updatedBy: string | null;
  size: number;
  headings: IndexHeading[];
}

export interface OutsideMark {
  path: string;
  change: 'created' | 'modified' | 'deleted';
  at: string;
  /** The agent that made the change through the connector. */
  by?: string;
}

export interface ProjectIndex {
  format: 'herplan-index';
  version: 1;
  generatedAt: string;
  generatedBy: string;
  project: { id: string; name: string };
  documents: IndexDocument[];
  graphs: {
    id: string;
    kind: string;
    name: string;
    parent: unknown;
    path: string;
    nodes: number;
    edges: number;
    groups: number;
  }[];
  boards: { id: string; name: string; path: string; lists: { id: string; name: string; tasks: number }[] }[];
  entities: { id: string; type: string; name: string; path: string }[];
  assets: { path: string; size: number }[];
  /** Questions to the owner (1.0, 7.1): open ones first. */
  questions: { id: string; title: string; status: string; askedBy: string; path: string }[];
  /** Decisions of the owner (7.2), the newest first. */
  decisions: { id: string; title: string; at: string; supersededBy: string | null; path: string }[];
  /** Lists of what to check in the game (7.3), with how many points are left and broken. */
  checks: { id: string; title: string; task: string | null; pending: number; broken: number; path: string }[];
  outsideChanges: (OutsideMark & { kind: string; id: string | null })[];
}

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** What a file of the project is, and the id of its object. */
export function objectOfFile(data: ProjectData, path: string): { kind: string; id: string | null } {
  let m = /^data\/(graphs|entities|boards|questions|decisions|checks)\/([^/]+)\.json$/.exec(path);
  if (m) {
    const kinds: Record<string, string> = {
      graphs: 'graph',
      entities: 'entity',
      boards: 'board',
      questions: 'question',
      decisions: 'decision',
      checks: 'checks',
    };
    return { kind: kinds[m[1]], id: m[2] };
  }
  if (path.startsWith('documents/') && path.endsWith('.md')) {
    const doc = listDocuments(data).find((d) => documentFilePath(d) === path);
    return { kind: 'document', id: doc?.id ?? null };
  }
  if (path.startsWith('assets/')) return { kind: 'asset', id: null };
  m = /^data\/(\w+)\.json$/.exec(path);
  if (m || path === 'project.json') return { kind: 'project', id: null };
  return { kind: 'other', id: null };
}

export function buildIndex(
  data: ProjectData,
  extra: { app: string; now: string; assets: { path: string; size: number }[]; outside: OutsideMark[] },
): ProjectIndex {
  const documents = listDocuments(data).map((doc): IndexDocument => {
    const text = documentFileText(doc);
    const offset = text.slice(0, bodyStart(text)).split('\n').length - 1;
    const fields = frontFields(doc.front);
    return {
      id: doc.id,
      title: docTitle(doc),
      path: documentFilePath(doc),
      status: fields.status,
      summary: fields.summary,
      tags: fields.tags,
      updatedBy: fields.updatedBy,
      size: bytes(text),
      headings: sectionsOf(doc.body).map((s) => ({
        level: s.level,
        text: s.text,
        anchor: s.anchor,
        line: s.line + offset,
      })),
    };
  });
  const graphs = allGraphs(data)
    .filter((g) => g && typeof g.id === 'string')
    .map((g) => ({
      id: g.id,
      kind: String(g.kind ?? ''),
      name: String(g.name ?? ''),
      parent: g.parent ?? null,
      path: `data/graphs/${g.id}.json`,
      nodes: Array.isArray(g.nodes) ? g.nodes.length : 0,
      edges: Array.isArray(g.edges) ? g.edges.length : 0,
      groups: Array.isArray(g.groups) ? g.groups.length : 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const boards = listBoards(data).map((b) => ({
    id: b.id,
    name: b.name,
    path: `data/boards/${b.id}.json`,
    lists: b.lists.map((l) => ({ id: l.id, name: l.name, tasks: l.tasks.length })),
  }));
  const entities = Object.values(data.entities)
    .map((raw) => asEntity(raw))
    .filter((e): e is NonNullable<typeof e> => !!e)
    .map((e) => ({ id: e.id, type: e.type, name: e.name, path: `data/entities/${e.id}.json` }))
    .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const cancelled = supersededBy(data);
  return {
    format: 'herplan-index',
    version: 1,
    generatedAt: extra.now,
    generatedBy: extra.app,
    project: { id: data.meta.id, name: data.meta.name },
    documents,
    graphs,
    boards,
    entities,
    assets: [...extra.assets].sort((a, b) => a.path.localeCompare(b.path)),
    questions: listQuestions(data).map((q) => ({
      id: q.id,
      title: q.title,
      status: q.status,
      askedBy: q.askedBy,
      path: `data/questions/${q.id}.json`,
    })),
    decisions: listDecisions(data).map((x) => ({
      id: x.id,
      title: x.title,
      at: x.at,
      supersededBy: cancelled.get(x.id)?.id ?? null,
      path: `data/decisions/${x.id}.json`,
    })),
    checks: listCheckLists(data).map((l) => ({
      id: l.id,
      title: l.title,
      task: l.task,
      pending: pendingIn(l),
      broken: l.items.filter((x) => x.status === 'broken').length,
      path: `data/checks/${l.id}.json`,
    })),
    outsideChanges: [...extra.outside]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((m) => ({ ...m, ...objectOfFile(data, m.path) })),
  };
}

/** The file's text: two spaces, a newline at the end. */
export const indexText = (index: ProjectIndex) => `${JSON.stringify(index, null, 2)}\n`;

/** Whether two indexes tell the same (the moment they were made aside). */
export const sameIndex = (a: string, b: string) =>
  a.replace(/"generatedAt": "[^"]*"/, '') === b.replace(/"generatedAt": "[^"]*"/, '');
