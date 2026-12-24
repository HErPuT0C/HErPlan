// Working together with agents (1.0, spec "ИИ-агенты" 7.1–7.3): questions to the owner, decisions of the owner
// and lists of what to check in the game. Each is a file of its own under data/ (fewer conflicts when several
// agents write at once); what a hand edit broke is read leniently, unknown fields stay.

import { current, isDraft } from 'immer';
import { newId } from '../core/ids';
import type { JsonObject, ProjectData } from '../core/project/types';

/** Where a question, a decision or a task points: a document (and a section of it), a graph, a node and so on. */
export type CollabLinkKind = 'document' | 'graph' | 'node' | 'entity' | 'task' | 'asset' | 'question' | 'decision';
export const COLLAB_LINK_KINDS: readonly CollabLinkKind[] = [
  'document',
  'graph',
  'node',
  'entity',
  'task',
  'asset',
  'question',
  'decision',
];

export interface CollabLink {
  kind: CollabLinkKind;
  /** A node is "<graph>/<node>". */
  id: string;
  /** A section of a document: its anchor (or its heading text, as an agent may write it). */
  anchor?: string;
  [extra: string]: unknown;
}

export interface QuestionOption {
  id: string;
  text: string;
  [extra: string]: unknown;
}

export type QuestionStatus = 'open' | 'answered' | 'closed';

export interface Answer {
  /** The option picked, or null for an answer in words only. */
  option: string | null;
  text: string;
  at: string;
  by?: string;
  /** The decision made of this answer. */
  decision?: string;
  [extra: string]: unknown;
}

export interface Question {
  id: string;
  title: string;
  body: string;
  options: QuestionOption[];
  recommended: string | null;
  status: QuestionStatus;
  answer: Answer | null;
  askedBy: string;
  askedAt: string;
  links: CollabLink[];
  [extra: string]: unknown;
}

export interface Decision {
  id: string;
  title: string;
  body: string;
  at: string;
  by: string;
  /** The question it answers. */
  question: string | null;
  /** The documents and sections it changes, and anything else it is about. */
  links: CollabLink[];
  /** An earlier decision it cancels. */
  supersedes: string | null;
  [extra: string]: unknown;
}

/** `answered` (1.0.2): an answer of the agent's own that says neither "works" nor "broken". */
export type CheckStatus = 'pending' | 'works' | 'broken' | 'answered' | 'skipped';
export const CHECK_STATUSES: readonly CheckStatus[] = ['pending', 'works', 'broken', 'answered', 'skipped'];

/** An answer the agent offers to a point instead of "works" and "broken" (1.0.2). */
export interface CheckOption {
  id: string;
  text: string;
  /** The answer says that the point works or that it is broken; absent: neither. */
  means?: 'works' | 'broken';
  [extra: string]: unknown;
}

export interface CheckPoint {
  id: string;
  text: string;
  status: CheckStatus;
  note: string;
  at: string | null;
  /** The agent's own answers (1.0.2); absent or empty: "works" and "broken". */
  options?: CheckOption[];
  /** The id of the option picked. */
  answer?: string | null;
  [extra: string]: unknown;
}

export interface CheckList {
  id: string;
  title: string;
  createdBy: string;
  createdAt: string;
  /** The task it belongs to. */
  task: string | null;
  /** The branch or session of the agent that did the work. */
  session: string | null;
  items: CheckPoint[];
  [extra: string]: unknown;
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export function asLinks(raw: unknown): CollabLink[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isObject)
    .filter((l) => COLLAB_LINK_KINDS.includes(l.kind as CollabLinkKind) && typeof l.id === 'string' && l.id)
    .map((l) => {
      const { anchor, ...rest } = l;
      return {
        ...rest,
        kind: l.kind as CollabLinkKind,
        id: l.id as string,
        ...(typeof anchor === 'string' && anchor ? { anchor } : {}),
      };
    });
}

/** The id of an option that was given none: a, b, c… */
export const optionId = (i: number) => (i < 26 ? String.fromCharCode(97 + i) : String(i + 1));

export function asQuestion(raw: JsonObject | undefined): Question | null {
  if (!isObject(raw) || typeof raw.id !== 'string') return null;
  const options = Array.isArray(raw.options)
    ? raw.options
        .filter(isObject)
        .map((o, i) => ({ ...o, id: typeof o.id === 'string' && o.id ? o.id : String(i + 1), text: str(o.text) }))
    : [];
  const a = raw.answer;
  const answer: Answer | null = isObject(a)
    ? {
        ...a,
        option: strOrNull(a.option),
        text: str(a.text),
        at: str(a.at),
        ...(typeof a.by === 'string' ? { by: a.by } : {}),
        ...(typeof a.decision === 'string' ? { decision: a.decision } : {}),
      }
    : null;
  const status: QuestionStatus =
    raw.status === 'answered' || raw.status === 'closed' ? raw.status : answer ? 'answered' : 'open';
  return {
    ...raw,
    id: raw.id,
    title: str(raw.title),
    body: str(raw.body),
    options,
    recommended: strOrNull(raw.recommended),
    status,
    answer,
    askedBy: str(raw.askedBy),
    askedAt: str(raw.askedAt),
    links: asLinks(raw.links),
  };
}

export function asDecision(raw: JsonObject | undefined): Decision | null {
  if (!isObject(raw) || typeof raw.id !== 'string') return null;
  return {
    ...raw,
    id: raw.id,
    title: str(raw.title),
    body: str(raw.body),
    at: str(raw.at),
    by: str(raw.by),
    question: strOrNull(raw.question),
    links: asLinks(raw.links),
    supersedes: strOrNull(raw.supersedes),
  };
}

/** Answers to a point as an agent may write them in the file: objects, or texts alone. */
function asCheckOptions(raw: unknown): CheckOption[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((o): unknown => (typeof o === 'string' ? { text: o } : o))
    .filter(isObject)
    .filter((o) => str(o.text).trim())
    .map((o, i) => {
      const { means, ...rest } = o;
      return {
        ...rest,
        id: typeof o.id === 'string' && o.id ? o.id : optionId(i),
        text: str(o.text),
        ...(means === 'works' || means === 'broken' ? { means } : {}),
      };
    });
}

function asCheckPoint(x: JsonObject, i: number): CheckPoint {
  const options = asCheckOptions(x.options);
  const answer = strOrNull(x.answer);
  const known = CHECK_STATUSES.includes(x.status as CheckStatus) ? (x.status as CheckStatus) : 'pending';
  return {
    ...x,
    id: typeof x.id === 'string' && x.id ? x.id : String(i + 1),
    text: str(x.text),
    // Answered with an option that is there no more: to be answered again.
    status: known === 'answered' && !options.some((o) => o.id === answer) ? 'pending' : known,
    note: str(x.note),
    at: strOrNull(x.at),
    ...('options' in x ? { options } : {}),
    ...('answer' in x ? { answer } : {}),
  };
}

export function asCheckList(raw: JsonObject | undefined): CheckList | null {
  if (!isObject(raw) || typeof raw.id !== 'string') return null;
  const items = Array.isArray(raw.items) ? raw.items.filter(isObject).map(asCheckPoint) : [];
  return {
    ...raw,
    id: raw.id,
    title: str(raw.title),
    createdBy: str(raw.createdBy),
    createdAt: str(raw.createdAt),
    task: strOrNull(raw.task),
    session: strOrNull(raw.session),
    items,
  };
}

const newest = <T extends { at?: string; askedAt?: string; createdAt?: string }>(a: T, b: T) =>
  (b.at ?? b.askedAt ?? b.createdAt ?? '').localeCompare(a.at ?? a.askedAt ?? a.createdAt ?? '');

/** Open questions first, then the newest. */
export function listQuestions(data: Pick<ProjectData, 'questions'>): Question[] {
  return Object.values(data.questions)
    .map(asQuestion)
    .filter((q): q is Question => q !== null)
    .sort((a, b) => Number(a.status !== 'open') - Number(b.status !== 'open') || newest(a, b));
}

export function listDecisions(data: Pick<ProjectData, 'decisions'>): Decision[] {
  return Object.values(data.decisions)
    .map(asDecision)
    .filter((x): x is Decision => x !== null)
    .sort(newest);
}

/** Lists with something left to check first, then the newest. */
export function listCheckLists(data: Pick<ProjectData, 'checks'>): CheckList[] {
  return Object.values(data.checks)
    .map(asCheckList)
    .filter((x): x is CheckList => x !== null)
    .sort((a, b) => Number(pendingIn(a) === 0) - Number(pendingIn(b) === 0) || newest(a, b));
}

export const pendingIn = (list: CheckList) => list.items.filter((x) => x.status === 'pending').length;

export function openQuestions(data: Pick<ProjectData, 'questions'>): number {
  return listQuestions(data).filter((q) => q.status === 'open').length;
}

export function pendingChecks(data: Pick<ProjectData, 'checks'>): number {
  return listCheckLists(data).reduce((n, l) => n + pendingIn(l), 0);
}

/** Decisions cancelled by a later one: id → the decision that cancels it. */
export function supersededBy(data: Pick<ProjectData, 'decisions'>): Map<string, Decision> {
  const out = new Map<string, Decision>();
  for (const d of listDecisions(data)) if (d.supersedes) out.set(d.supersedes, d);
  return out;
}

/** Decisions about a document; with `anchors`, only those about one of these sections (or the whole document). */
export function decisionsAbout(data: Pick<ProjectData, 'decisions'>, doc: string): Decision[] {
  return listDecisions(data).filter((d) => d.links.some((l) => l.kind === 'document' && l.id === doc));
}

// ---------- changes (inside a Store recipe) ----------

function editable<T>(
  d: ProjectData,
  key: 'questions' | 'decisions' | 'checks',
  id: string,
  as: (raw: JsonObject) => T | null,
): T | null {
  const raw = d[key][id];
  if (!raw) return null;
  const plain = isDraft(raw) ? current(raw) : raw;
  const fixed = as(plain);
  if (!fixed) return null;
  if (JSON.stringify(fixed) !== JSON.stringify(plain)) d[key][id] = fixed as unknown as JsonObject;
  return d[key][id] as unknown as T;
}

export interface NewQuestion {
  title: string;
  body?: string;
  options?: { id?: string; text: string }[];
  recommended?: string | null;
  links?: CollabLink[];
  askedBy: string;
}

export function addQuestion(d: ProjectData, q: NewQuestion, at = new Date().toISOString()): string {
  const id = newId();
  const options = (q.options ?? []).map((o, i) => ({ id: o.id?.trim() || optionId(i), text: o.text }));
  const question: Question = {
    id,
    title: q.title.trim(),
    body: q.body ?? '',
    options,
    recommended: q.recommended && options.some((o) => o.id === q.recommended) ? q.recommended : null,
    status: 'open',
    answer: null,
    askedBy: q.askedBy,
    askedAt: at,
    links: asLinks(q.links ?? []),
  };
  d.questions[id] = question as unknown as JsonObject;
  return id;
}

export interface NewDecision {
  title: string;
  body?: string;
  by: string;
  question?: string | null;
  links?: CollabLink[];
  supersedes?: string | null;
}

export function addDecision(d: ProjectData, x: NewDecision, at = new Date().toISOString()): string {
  const id = newId();
  const decision: Decision = {
    id,
    title: x.title.trim(),
    body: x.body ?? '',
    at,
    by: x.by,
    question: x.question ?? null,
    links: asLinks(x.links ?? []),
    supersedes: x.supersedes ?? null,
  };
  d.decisions[id] = decision as unknown as JsonObject;
  return id;
}

/**
 * The owner's answer: an option and/or words. With `decide`, a decision is made of it, about what the question
 * was about; returns its id.
 */
export function answerQuestion(
  d: ProjectData,
  id: string,
  a: { option: string | null; text: string; by: string; decide: boolean },
  at = new Date().toISOString(),
): string | null {
  const q = editable(d, 'questions', id, asQuestion);
  if (!q) return null;
  const picked = q.options.find((o) => o.id === a.option);
  let decision: string | null = null;
  if (a.decide) {
    const said = [picked?.text, a.text.trim()].filter(Boolean).join('. ');
    decision = addDecision(
      d,
      { title: q.title, body: said, by: a.by, question: q.id, links: q.links.map((l) => ({ ...l })) },
      at,
    );
  }
  q.answer = {
    option: picked ? picked.id : null,
    text: a.text.trim(),
    at,
    by: a.by,
    ...(decision ? { decision } : {}),
  };
  q.status = 'answered';
  return decision;
}

/** Back to open: the answer goes (a decision made of it stays). */
export function reopenQuestion(d: ProjectData, id: string): void {
  const q = editable(d, 'questions', id, asQuestion);
  if (!q) return;
  q.answer = null;
  q.status = 'open';
}

export function closeQuestion(d: ProjectData, id: string): void {
  const q = editable(d, 'questions', id, asQuestion);
  if (q) q.status = 'closed';
}

export function deleteQuestion(d: ProjectData, id: string): void {
  delete d.questions[id];
}

export function updateDecision(
  d: ProjectData,
  id: string,
  patch: Partial<Pick<Decision, 'title' | 'body' | 'supersedes' | 'links'>>,
): void {
  const x = editable(d, 'decisions', id, asDecision);
  if (x) Object.assign(x, patch);
}

export function deleteDecision(d: ProjectData, id: string): void {
  delete d.decisions[id];
}

export interface NewCheckOption {
  id?: string;
  text: string;
  means?: 'works' | 'broken';
}

export interface NewCheckList {
  title: string;
  /** A text, or a text with answers of its own to pick from (1.0.2). */
  items: (string | { text: string; options?: NewCheckOption[] })[];
  createdBy: string;
  task?: string | null;
  session?: string | null;
}

export function addCheckList(d: ProjectData, x: NewCheckList, at = new Date().toISOString()): string {
  const id = newId();
  const list: CheckList = {
    id,
    title: x.title.trim(),
    createdBy: x.createdBy,
    createdAt: at,
    task: x.task ?? null,
    session: x.session ?? null,
    items: x.items
      .map((item) => (typeof item === 'string' ? { text: item } : item))
      .map(({ text, options }: { text: string; options?: NewCheckOption[] }) => ({ text: text.trim(), options }))
      .filter((item) => item.text)
      .map(({ text, options }, i) => ({
        id: String(i + 1),
        text,
        ...(options?.length
          ? {
              options: options.map((o, k) => ({
                id: o.id?.trim() || optionId(k),
                text: o.text.trim(),
                ...(o.means ? { means: o.means } : {}),
              })),
              answer: null,
            }
          : {}),
        status: 'pending' as const,
        note: '',
        at: null,
      })),
  };
  d.checks[id] = list as unknown as JsonObject;
  return id;
}

/**
 * The owner tried a point in the game: works, broken or skipped, with a note. `answer` (1.0.2) is one of the
 * agent's own options and sets the status by what it means; null takes the answer back.
 */
export function setCheckPoint(
  d: ProjectData,
  list: string,
  item: string,
  patch: { status?: Exclude<CheckStatus, 'answered'>; answer?: string | null; note?: string },
  at = new Date().toISOString(),
): void {
  const l = editable(d, 'checks', list, asCheckList);
  const x = l?.items.find((i) => i.id === item);
  if (!x) return;
  if (patch.answer !== undefined) {
    const picked = x.options?.find((o) => o.id === patch.answer);
    x.answer = picked?.id ?? null;
    x.status = picked ? (picked.means ?? 'answered') : 'pending';
    x.at = picked ? at : null;
  } else if (patch.status !== undefined) {
    x.status = patch.status;
    x.at = patch.status === 'pending' ? null : at;
    if (x.answer !== undefined) x.answer = null;
  }
  if (patch.note !== undefined) x.note = patch.note;
}

export function deleteCheckList(d: ProjectData, id: string): void {
  delete d.checks[id];
}
