// Checking a project without opening it (1.0, spec "ИИ-агенты" 6.2): files that do not read, missing fields,
// unknown kinds of nodes and colours, ids that repeat or have the wrong form, documents without `herplan-id`,
// edges to nodes and ports that are not there, members of groups that are gone, links and anchors that lead
// nowhere, pictures that are missing, and the story checks of the program itself (conditions and effects with
// unknown ids included). Pictures nobody uses are reported as information, not as a problem.

import { NODE_ICON_IDS } from './format';
import { findPort, kindOf } from '../canvas/kinds';
import { NODE_COLORS, type GraphDoc, type GraphNode } from '../canvas/model';
import type { LoadIssue } from '../core/project/load';
import type { ProjectData } from '../core/project/types';
import { linksIn } from '../documents/links';
import { listDocuments, readDocumentFile, documentFilePath } from '../documents/model';
import { docTitle, findSection, resolveWiki, wikiTargetsIn } from '../documents/sections';
import { t, type MessageKey } from '../i18n';
import type { FileText } from '../platform/types';
import { checkProject, type Severity } from '../story/checks';
import { checkConversation } from '../story/dialogueCheck';
import { graphKey } from '../story/gameKey';
import { allGraphs, findNode } from '../story/model';
import { PALETTE_FILE, parsePalette } from '../story/palette';
import { REF_NODE, refLabel, refOf } from '../map/model';
import { asBoard } from '../tasks/model';
import { asCheckList, asDecision, asQuestion, type CollabLink } from '../collab/model';
import { GAME_VALUES_FILE, parseGameValues, valueKeysIn } from '../collab/gameValues';
import { problemText } from '../ui/story/messages';

export type LintCode =
  | 'damaged'
  | 'invalidJson'
  | 'notObject'
  | 'missingField'
  | 'badId'
  | 'duplicateId'
  | 'idMismatch'
  | 'unknownKind'
  | 'unknownColor'
  | 'unknownIcon'
  | 'edgeNoNode'
  | 'edgeNoPort'
  | 'groupNoNode'
  | 'docNoId'
  | 'docDuplicateId'
  | 'linkNowhere'
  | 'linkNoSection'
  | 'assetMissing'
  | 'refNowhere'
  | 'linkOf'
  | 'valueUnknown'
  | 'valuesMissing'
  | 'valuesDamaged'
  | 'assetUnused';

const LINT: Record<LintCode, { key: MessageKey; severity: Severity }> = {
  damaged: { key: 'lint.damaged', severity: 'error' },
  invalidJson: { key: 'lint.invalidJson', severity: 'error' },
  notObject: { key: 'lint.notObject', severity: 'error' },
  missingField: { key: 'lint.missingField', severity: 'error' },
  badId: { key: 'lint.badId', severity: 'error' },
  duplicateId: { key: 'lint.duplicateId', severity: 'error' },
  idMismatch: { key: 'lint.idMismatch', severity: 'warning' },
  unknownKind: { key: 'lint.unknownKind', severity: 'warning' },
  unknownColor: { key: 'lint.unknownColor', severity: 'warning' },
  unknownIcon: { key: 'lint.unknownIcon', severity: 'warning' },
  edgeNoNode: { key: 'lint.edgeNoNode', severity: 'error' },
  edgeNoPort: { key: 'lint.edgeNoPort', severity: 'error' },
  groupNoNode: { key: 'lint.groupNoNode', severity: 'error' },
  docNoId: { key: 'lint.docNoId', severity: 'warning' },
  docDuplicateId: { key: 'lint.docDuplicateId', severity: 'error' },
  linkNowhere: { key: 'lint.linkNowhere', severity: 'error' },
  linkNoSection: { key: 'lint.linkNoSection', severity: 'error' },
  assetMissing: { key: 'lint.assetMissing', severity: 'error' },
  refNowhere: { key: 'lint.refNowhere', severity: 'error' },
  linkOf: { key: 'lint.linkOf', severity: 'warning' },
  valueUnknown: { key: 'lint.valueUnknown', severity: 'error' },
  valuesMissing: { key: 'lint.valuesMissing', severity: 'warning' },
  valuesDamaged: { key: 'lint.valuesDamaged', severity: 'error' },
  assetUnused: { key: 'lint.assetUnused', severity: 'info' },
};

export interface LintProblem {
  severity: Severity;
  /** A code of this check, or "story.<code>" for the story checks of the program. */
  code: string;
  /** The file, relative to the project folder. */
  file: string | null;
  /** The object: a graph, a document, a card, a board. */
  id: string | null;
  /** Inside it: a node, an edge, a group, a line or an option. */
  where?: string;
  message: string;
}

export interface CheckInput {
  data: ProjectData;
  /** The files as read (documents, to find ids that repeat). */
  files: readonly FileText[];
  issues: readonly LoadIssue[];
  assets: readonly string[];
}

const ID_RE = /^[^\s/#|[\]{}]+$/;
const COLORS = new Set(Object.keys(NODE_COLORS));
const ICONS = new Set<string>(NODE_ICON_IDS);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const graphFile = (id: string) => `data/graphs/${id}.json`;

export function checkFiles(input: CheckInput): LintProblem[] {
  const { data } = input;
  const out: LintProblem[] = [];
  const add = (
    code: LintCode,
    file: string | null,
    id: string | null,
    params: Record<string, string | number> = {},
    where?: string,
  ) =>
    out.push({
      severity: LINT[code].severity,
      code,
      file,
      id,
      ...(where ? { where } : {}),
      message: t(LINT[code].key, params),
    });

  for (const issue of input.issues) {
    const code: LintCode =
      issue.kind === 'invalid-json' ? 'invalidJson' : issue.kind === 'not-an-object' ? 'notObject' : 'damaged';
    add(code, issue.path, null, { detail: issue.detail ?? issue.kind });
  }

  // Graphs: fields, ids, kinds, colours, edges, groups.
  for (const [fileId, raw] of Object.entries(data.graphs)) {
    const file = graphFile(fileId);
    const g = raw as Partial<GraphDoc> & Record<string, unknown>;
    if (typeof g.id === 'string' && g.id !== fileId) add('idMismatch', file, fileId, { id: g.id });
    for (const field of ['nodes', 'edges', 'groups'] as const) {
      if (!Array.isArray(g[field])) add('missingField', file, fileId, { field });
    }
    const nodes = Array.isArray(g.nodes) ? g.nodes.filter(isObject) : [];
    const byId = new Map<string, GraphNode>();
    const seen = new Set<string>();
    const ids = (kind: string, id: unknown, where: string | undefined) => {
      if (typeof id !== 'string' || !id) {
        add('missingField', file, fileId, { field: `${kind}.id` }, where);
        return false;
      }
      if (!ID_RE.test(id)) add('badId', file, fileId, { id }, id);
      if (seen.has(`${kind}:${id}`)) add('duplicateId', file, fileId, { id }, id);
      seen.add(`${kind}:${id}`);
      return true;
    };
    for (const n of nodes as GraphNode[]) {
      if (!ids('node', n.id, undefined)) continue;
      byId.set(n.id, n);
      for (const field of ['x', 'y', 'w', 'h'] as const) {
        if (typeof n[field] !== 'number' || !Number.isFinite(n[field]))
          add('missingField', file, fileId, { field }, n.id);
      }
      if (typeof n.kind !== 'string') add('missingField', file, fileId, { field: 'kind' }, n.id);
      else if (kindOf(n.kind).id !== n.kind) add('unknownKind', file, fileId, { kind: n.kind }, n.id);
      if (n.color && !COLORS.has(String(n.color))) add('unknownColor', file, fileId, { color: String(n.color) }, n.id);
      if (n.icon && !ICONS.has(String(n.icon))) add('unknownIcon', file, fileId, { icon: String(n.icon) }, n.id);
      for (const [key, v] of Object.entries(n)) {
        if (key !== 'text' && typeof v === 'string' && v.startsWith('assets/') && !input.assets.includes(v))
          add('assetMissing', file, fileId, { path: v }, n.id);
      }
      // A card of the project map points at a chapter, a document, a card of the world or a picture.
      if (n.kind === REF_NODE) {
        const ref = refOf(n);
        if (!ref) add('missingField', file, fileId, { field: 'ref' }, n.id);
        else if (ref.kind === 'asset' ? !input.assets.includes(ref.id) : refLabel(data, ref) === null)
          add('refNowhere', file, fileId, { id: ref.id }, n.id);
      }
    }
    for (const e of (Array.isArray(g.edges) ? g.edges : []).filter(isObject)) {
      if (!ids('edge', e.id, undefined)) continue;
      const id = e.id as string;
      for (const end of ['from', 'to'] as const) {
        const ref = e[end];
        if (!isObject(ref) || typeof ref.node !== 'string') {
          add('missingField', file, fileId, { field: end }, id);
          continue;
        }
        const n = byId.get(ref.node);
        if (!n) add('edgeNoNode', file, fileId, { node: ref.node }, id);
        else if (typeof ref.port !== 'string' || (kindOf(n.kind).id === n.kind && !findPort(n, ref.port)))
          add('edgeNoPort', file, fileId, { node: ref.node, port: String(ref.port ?? '') }, id);
      }
      if (e.color && !COLORS.has(String(e.color))) add('unknownColor', file, fileId, { color: String(e.color) }, id);
    }
    for (const group of (Array.isArray(g.groups) ? g.groups : []).filter(isObject)) {
      if (!ids('group', group.id, undefined)) continue;
      for (const m of Array.isArray(group.members) ? group.members : []) {
        if (typeof m !== 'string' || !byId.has(m))
          add(
            'groupNoNode',
            file,
            fileId,
            { group: String(group.title || group.id), node: String(m) },
            String(group.id),
          );
      }
    }
  }

  // Cards and boards: the id in the file is its name; tasks of a board have ids of their own.
  for (const [fileId, raw] of Object.entries(data.entities)) {
    if (typeof raw.id === 'string' && raw.id !== fileId)
      add('idMismatch', `data/entities/${fileId}.json`, fileId, { id: raw.id });
  }
  for (const [fileId, raw] of Object.entries(data.boards)) {
    const file = `data/boards/${fileId}.json`;
    if (typeof raw.id === 'string' && raw.id !== fileId) add('idMismatch', file, fileId, { id: raw.id });
    const seen = new Set<string>();
    for (const task of (asBoard(raw)?.lists ?? []).flatMap((l) => l.tasks)) {
      if (seen.has(task.id)) add('duplicateId', file, fileId, { id: task.id }, task.id);
      seen.add(task.id);
    }
  }

  // Documents: every file has its own herplan-id.
  const owners = new Map<string, string>();
  for (const f of input.files) {
    if (!f.path.startsWith('documents/') || !f.path.endsWith('.md') || f.path.startsWith('documents/.trash/')) continue;
    const doc = readDocumentFile(f.path, f.text);
    if (doc.id.startsWith('path:')) {
      add('docNoId', f.path, null);
      continue;
    }
    const other = owners.get(doc.id);
    if (other) add('docDuplicateId', f.path, doc.id, { id: doc.id, other });
    else owners.set(doc.id, f.path);
  }

  // Links of documents: to documents and their sections, to nodes, to cards and graphs.
  const exists = (kind: string, ref: string) => {
    if (kind === 'ent') return !!data.entities[ref];
    if (kind === 'doc') return !!data.documents[ref];
    if (kind === 'asset') return input.assets.includes(ref);
    if (kind === 'node') {
      const [graph, node] = ref.split('/');
      return node ? !!findNode(data, { graph, node }) : !!data.graphs[graph];
    }
    return true;
  };
  for (const doc of listDocuments(data)) {
    const file = documentFilePath(doc);
    for (const link of linksIn(doc.body)) {
      if (!exists(link.kind, link.ref)) add('linkNowhere', file, doc.id, { target: `${link.kind}:${link.ref}` });
    }
    for (const target of new Set(wikiTargetsIn(doc.body))) {
      const to = resolveWiki(data, target);
      if (to.kind === 'doc') {
        const hash = target.indexOf('#');
        const wanted = hash < 0 ? '' : target.slice(hash + 1).trim();
        const linked = listDocuments(data).find((d) => d.id === to.id);
        if (wanted && linked && !findSection(linked, wanted))
          add('linkNoSection', file, doc.id, { doc: docTitle(linked), section: wanted, target });
      } else if (to.kind === 'node') {
        if (!exists('node', to.ref)) add('linkNowhere', file, doc.id, { target });
      } else if (!data.entities[to.ref] && !data.graphs[to.ref] && !taskExists(data, to.ref)) {
        add('linkNowhere', file, doc.id, { target });
      }
    }
  }

  // Questions, decisions, lists of what to check (1.0, 7.1–7.3): the id is the file's name; what they point at exists.
  const linked = (l: CollabLink): boolean => {
    switch (l.kind) {
      case 'document': {
        const d = listDocuments(data).find((x) => x.id === l.id);
        return !!d && (!l.anchor || !!findSection(d, l.anchor));
      }
      case 'graph':
        return !!data.graphs[l.id];
      case 'node':
        return exists('node', l.id);
      case 'entity':
        return !!data.entities[l.id];
      case 'task':
        return taskExists(data, l.id);
      case 'asset':
        return input.assets.includes(l.id);
      case 'question':
        return !!data.questions[l.id];
      case 'decision':
        return !!data.decisions[l.id];
    }
  };
  for (const [key, folder, as] of [
    ['questions', 'data/questions', asQuestion],
    ['decisions', 'data/decisions', asDecision],
    ['checks', 'data/checks', asCheckList],
  ] as const) {
    for (const [fileId, raw] of Object.entries(data[key])) {
      const file = `${folder}/${fileId}.json`;
      if (typeof raw.id !== 'string') {
        add('missingField', file, fileId, { field: 'id' });
        continue;
      }
      if (raw.id !== fileId) add('idMismatch', file, fileId, { id: raw.id });
      const x = as(raw);
      const links = x && 'links' in x ? (x.links as CollabLink[]) : [];
      for (const l of links) {
        if (!linked(l)) add('linkOf', file, fileId, { target: `${l.kind}:${l.id}${l.anchor ? `#${l.anchor}` : ''}` });
      }
      if (x && 'supersedes' in x && x.supersedes && !data.decisions[x.supersedes as string])
        add('linkOf', file, fileId, { target: `decision:${x.supersedes}` });
      if (x && 'task' in x && x.task && !taskExists(data, x.task as string))
        add('linkOf', file, fileId, { target: `task:${x.task}` });
    }
  }

  // Numbers from the game in documents (7.5): every {{key}} is in data/game_values.json.
  const valuesText = input.files.find((f) => f.path === GAME_VALUES_FILE)?.text ?? null;
  const values = parseGameValues(valuesText);
  if (!values.ok) add('valuesDamaged', GAME_VALUES_FILE, null);
  let valuesTold = false;
  for (const doc of listDocuments(data)) {
    const keys = valueKeysIn(doc.body);
    if (!keys.length || !values.ok) continue;
    if (!values.values) {
      if (!valuesTold) add('valuesMissing', documentFilePath(doc), doc.id);
      valuesTold = true;
      continue;
    }
    for (const key of keys)
      if (!(key in values.values.values)) add('valueUnknown', documentFilePath(doc), doc.id, { key }, key);
  }

  // The story checks of the program, and the checks of a dialogue carried over into the game.
  for (const p of checkProject(data)) {
    out.push({
      severity: p.severity,
      code: `story.${p.code}`,
      file: p.graph ? graphFile(p.graph) : null,
      id: p.graph ?? p.variable ?? null,
      ...(p.node || p.edge ? { where: p.line ?? p.option ?? p.node ?? p.edge } : {}),
      message: problemText(p, data),
    });
  }
  const paletteText = input.files.find((f) => f.path === PALETTE_FILE)?.text ?? null;
  if (paletteText !== null) {
    const { palette } = parsePalette(paletteText);
    const told = new Set(out.map((p) => `${p.code}|${p.id}|${p.where ?? ''}|${p.message}`));
    for (const g of allGraphs(data)) {
      if (!graphKey(g)) continue;
      for (const p of checkConversation(data, g.id, palette)) {
        const problem: LintProblem = {
          severity: p.severity,
          code: `story.${p.code}`,
          file: graphFile(g.id),
          id: g.id,
          ...(p.node || p.edge ? { where: p.line ?? p.option ?? p.node ?? p.edge } : {}),
          message: problemText(p, data),
        };
        const key = `${problem.code}|${problem.id}|${problem.where ?? ''}|${problem.message}`;
        if (!told.has(key)) out.push(problem);
        told.add(key);
      }
    }
  }

  // Pictures nobody uses: neither a node, a card, a board nor a document names them.
  const everything = [
    JSON.stringify(data.graphs),
    JSON.stringify(data.entities),
    JSON.stringify(data.boards),
    JSON.stringify(data.meta),
    ...Object.values(data.documents).map((d) => String(d.body ?? '')),
  ].join('\n');
  for (const path of input.assets) {
    const name = path.slice('assets/'.length);
    if (!everything.includes(path) && !everything.includes(encodeURI(path)) && !everything.includes(name))
      add('assetUnused', path, null, { path });
  }

  const rank = { error: 0, warning: 1, info: 2 } as const;
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.file ?? '').localeCompare(b.file ?? ''));
}

function taskExists(data: ProjectData, id: string): boolean {
  return Object.values(data.boards).some((b) =>
    (asBoard(b)?.lists ?? []).some((l) => l.tasks.some((x) => x.id === id)),
  );
}
