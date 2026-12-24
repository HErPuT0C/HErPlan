import { describe, expect, it } from 'vitest';
import '../story/kinds';
import { allFiles } from '../core/project/files';
import type { JsonObject, ProjectData } from '../core/project/types';
import { sampleProject } from '../story/sample';
import { checkFiles } from '../agents/check';
import { parseMarkdown, writeMarkdown } from '../documents/markdown';
import { addBoard, addTask, asBoard, findTask, setListDone, taskStatus, touchTask, updateTask } from '../tasks/model';
import { briefKey, briefText, subjectText } from './brief';
import { parseGameValues, valueKeysIn, valueText } from './gameValues';
import {
  addCheckList,
  addDecision,
  addQuestion,
  answerQuestion,
  asCheckList,
  asQuestion,
  decisionsAbout,
  listQuestions,
  openQuestions,
  pendingChecks,
  reopenQuestion,
  setCheckPoint,
  supersededBy,
  type CheckList,
} from './model';

const DOC = '# Бой {#top}\n\nОД: {{cfg.ap_regen}} за такт.\n\n## Броня {#arm01}\n\nСнижает урон.\n';

const project = (): ProjectData => {
  const data = sampleProject();
  data.documents = { d1: { id: 'd1', path: 'Бой', body: DOC, front: [], trashedAt: null } };
  return data;
};

describe('questions and decisions (1.0, 7.1–7.2)', () => {
  it('answers a question with a click and makes a decision of it, about what it was about', () => {
    const d = project();
    const id = addQuestion(
      d,
      {
        title: 'Сколько ОД за такт?',
        options: [{ text: 'Два' }, { text: 'Три' }],
        recommended: 'b',
        links: [{ kind: 'document', id: 'd1', anchor: 'arm01' }],
        askedBy: 'claude',
      },
      '2026-12-21T10:00:00.000Z',
    );
    const q = asQuestion(d.questions[id])!;
    expect(q.options.map((o) => o.id)).toEqual(['a', 'b']);
    expect(q.recommended).toBe('b');
    expect(openQuestions(d)).toBe(1);

    const decision = answerQuestion(
      d,
      id,
      { option: 'b', text: 'и не больше', by: 'owner', decide: true },
      '2026-12-21T11:00:00.000Z',
    );
    expect(decision).toBeTruthy();
    expect(d.questions[id]).toMatchObject({
      status: 'answered',
      answer: { option: 'b', text: 'и не больше', at: '2026-12-21T11:00:00.000Z', decision },
    });
    expect(d.decisions[decision!]).toMatchObject({
      title: 'Сколько ОД за такт?',
      body: 'Три. и не больше',
      by: 'owner',
      question: id,
      links: [{ kind: 'document', id: 'd1', anchor: 'arm01' }],
      supersedes: null,
    });
    expect(openQuestions(d)).toBe(0);
    expect(decisionsAbout(d, 'd1').map((x) => x.id)).toEqual([decision]);

    // A new decision cancels the old one; taking the answer back leaves the decision.
    const next = addDecision(d, { title: 'Четыре ОД', by: 'owner', supersedes: decision }, '2026-12-22T09:00:00.000Z');
    expect(supersededBy(d).get(decision!)?.id).toBe(next);
    reopenQuestion(d, id);
    expect(d.questions[id]).toMatchObject({ status: 'open', answer: null });
    expect(d.decisions[decision!]).toBeTruthy();
    expect(listQuestions(d)[0].id).toBe(id);
  });

  it('keeps fields it does not know and writes one file per question, decision and list', () => {
    const d = project();
    d.questions.q1 = {
      id: 'q1',
      title: 'Старый',
      options: [{ id: 'x', text: 'Да', color: 'red' }],
      status: 'open',
      answer: null,
      askedBy: 'claude',
      askedAt: '2026-12-01T00:00:00Z',
      links: [],
      mood: 'ok',
    } as JsonObject;
    answerQuestion(d, 'q1', { option: 'x', text: '', by: 'owner', decide: false });
    expect(d.questions.q1).toMatchObject({ mood: 'ok', status: 'answered', options: [{ id: 'x', color: 'red' }] });
    const list = addCheckList(d, { title: 'Бой', items: ['Удар', '', 'Блок'], createdBy: 'claude' });
    const paths = allFiles(d).map((f) => f.path);
    expect(paths).toContain('data/questions/q1.json');
    expect(paths).toContain(`data/checks/${list}.json`);
    expect(paths.filter((p) => p.startsWith('data/decisions/'))).toEqual([]);
  });
});

describe('what to check in the game (1.0, 7.3)', () => {
  it('marks points works, broken or skipped with a note; the count is of unchecked points', () => {
    const d = project();
    const id = addCheckList(d, { title: 'Бой', items: ['Удар', 'Блок', 'Уворот'], createdBy: 'claude', task: 't1' });
    expect(pendingChecks(d)).toBe(3);
    setCheckPoint(d, id, '1', { status: 'works' }, '2026-12-22T10:00:00Z');
    setCheckPoint(d, id, '2', { status: 'broken', note: 'не блокирует' }, '2026-12-22T10:01:00Z');
    expect(pendingChecks(d)).toBe(1);
    expect(d.checks[id]).toMatchObject({
      task: 't1',
      items: [
        { id: '1', status: 'works', at: '2026-12-22T10:00:00Z' },
        { id: '2', status: 'broken', note: 'не блокирует' },
        { id: '3', status: 'pending', note: '', at: null },
      ],
    });
    setCheckPoint(d, id, '1', { status: 'pending' });
    expect((d.checks[id] as { items: unknown[] }).items[0]).toMatchObject({ id: '1', status: 'pending', at: null });
  });

  it("a point may have the agent's own answers; what an answer means sets the status (1.0.2)", () => {
    const d = project();
    const id = addCheckList(d, {
      title: 'Бой',
      items: [
        {
          text: 'Скорость',
          options: [{ text: 'Медленно' }, { text: 'В самый раз', means: 'works' }, { text: 'Быстро' }],
        },
        { text: 'Звук', options: [{ id: 'no', text: 'Нет звука', means: 'broken' }] },
        { text: 'Блок', options: [] },
        'Уворот',
      ],
      createdBy: 'claude',
    });
    const points = () => (d.checks[id] as unknown as CheckList).items;
    expect(points()[0]).toEqual({
      id: '1',
      text: 'Скорость',
      options: [
        { id: 'a', text: 'Медленно' },
        { id: 'b', text: 'В самый раз', means: 'works' },
        { id: 'c', text: 'Быстро' },
      ],
      answer: null,
      status: 'pending',
      note: '',
      at: null,
    });
    // Without answers of its own a point is written as before.
    expect(points()[2]).toEqual({ id: '3', text: 'Блок', status: 'pending', note: '', at: null });
    const at = '2026-12-24T10:00:00Z';
    setCheckPoint(d, id, '1', { answer: 'c' }, at);
    expect(points()[0]).toMatchObject({ answer: 'c', status: 'answered', at });
    setCheckPoint(d, id, '1', { answer: 'b' }, at);
    expect(points()[0]).toMatchObject({ answer: 'b', status: 'works', at });
    setCheckPoint(d, id, '2', { answer: 'no' }, at);
    expect(points()[1]).toMatchObject({ answer: 'no', status: 'broken' });
    expect(pendingChecks(d)).toBe(2);
    // Skipped with the cross: the answer goes; back again, the point waits.
    setCheckPoint(d, id, '2', { status: 'skipped' }, at);
    expect(points()[1]).toMatchObject({ answer: null, status: 'skipped', at });
    setCheckPoint(d, id, '1', { answer: null }, at);
    expect(points()[0]).toMatchObject({ answer: null, status: 'pending', at: null });
    setCheckPoint(d, id, '1', { answer: 'zzz' }, at);
    expect(points()[0]).toMatchObject({ answer: null, status: 'pending' });
  });

  it('reads answers as an agent may write them in the file', () => {
    const list = asCheckList({
      id: 'c1',
      items: [
        { id: '1', text: 'Скорость', options: ['Медленно', ' ', 5, { text: 'Быстро', means: 'maybe', color: 'red' }] },
        { id: '2', text: 'Звук', options: 'да', answer: 7, status: 'works' },
        { id: '3', text: 'Блок', options: [{ id: 'x', text: 'Да' }], answer: 'gone', status: 'answered' },
        { id: '4', text: 'Уворот', status: 'broken' },
      ],
    } as unknown as JsonObject)!;
    expect(list.items[0].options).toEqual([
      { id: 'a', text: 'Медленно' },
      { id: 'b', text: 'Быстро', color: 'red' },
    ]);
    expect(list.items[1]).toMatchObject({ options: [], answer: null, status: 'works' });
    expect(list.items[2].status).toBe('pending');
    expect(list.items[3]).toEqual({ id: '4', text: 'Уворот', status: 'broken', note: '', at: null });
  });
});

describe('fields of tasks (1.0, 7.4)', () => {
  it('has an assignee, a status of its own or by a list of done tasks, and the time of the last change', () => {
    const d = project();
    const board = addBoard(d, 'План', ['Сделать', 'Готово']);
    const b = asBoard(d.boards[board])!;
    const list = b.lists[0].id;
    const id = addTask(d, board, list, 'Броня')!;
    expect(taskStatus(findTask(d, id)!.list, findTask(d, id)!.task)).toBeNull();
    setListDone(d, board, list, true);
    expect(taskStatus(findTask(d, id)!.list, findTask(d, id)!.task)).toBe('done');
    updateTask(d, board, id, { assignee: 'claude', status: 'doing', result: 'сделал', session: 'claude/armor' });
    touchTask(d, board, id, '2026-12-22T12:00:00.000Z');
    const t = findTask(d, id)!;
    expect(taskStatus(t.list, t.task)).toBe('doing');
    expect(t.task).toMatchObject({
      assignee: 'claude',
      status: 'doing',
      result: 'сделал',
      updatedAt: '2026-12-22T12:00:00.000Z',
    });
    // An empty value takes the field away.
    updateTask(d, board, id, { assignee: '', status: null });
    expect('assignee' in findTask(d, id)!.task).toBe(false);
    expect('status' in findTask(d, id)!.task).toBe(false);
  });
});

describe('"A task for Claude" (1.0, 7.4)', () => {
  it('names the section, its file and anchor, and says what changed since last time', () => {
    const d = project();
    const s = { kind: 'document' as const, id: 'd1', anchor: 'arm01' };
    expect(briefKey(s)).toBe('document:d1#arm01');
    const first = briefText(d, s, null, () => 'вчера')!;
    expect(first.text).toBe(
      'Документ «Бой» (id d1, файл documents/Бой.md), раздел «Броня» (якорь arm01). Задание впервые.',
    );
    const kept = { text: first.keep!, at: '2026-12-21T10:00:00Z' };
    expect(briefText(d, s, kept, () => 'вчера')!.text).toContain('С прошлого раза (вчера) ничего не изменилось.');
    (d.documents.d1 as { body: string }).body = DOC.replace('Снижает урон.', 'Снижает урон вдвое.');
    expect(briefText(d, s, kept, () => 'вчера')!.text).toContain('С прошлого раза (вчера) изменилось: раздел «Броня».');
    // The whole document: the section that changed is named.
    const whole = { kind: 'document' as const, id: 'd1' };
    const before = subjectText(project(), whole)!;
    expect(briefText(d, whole, { text: before, at: '2026-12-21T10:00:00Z' }, () => 'вчера')!.text).toContain(
      'раздел «Броня»',
    );
  });
});

describe('numbers from the game (1.0, 7.5)', () => {
  it('reads the file with a BOM and CRLF, and finds the keys a text names', () => {
    const text =
      '\uFEFF{\r\n  "source": "scr_config",\r\n  "exportedAt": "2026-12-20T08:00:00Z",\r\n  "values": {"cfg.ap_regen": 2, "cfg.k": 0.33333, "cfg.on": true, "cfg.bad": [1]}\r\n}\r\n';
    const { values, ok } = parseGameValues(text);
    expect(ok).toBe(true);
    expect(values).toMatchObject({ source: 'scr_config', values: { 'cfg.ap_regen': 2, 'cfg.on': true } });
    expect('cfg.bad' in values!.values).toBe(false);
    expect(valueText(values!.values['cfg.k'])).toBe('0.333');
    expect(parseGameValues('{').ok).toBe(false);
    expect(parseGameValues(null)).toEqual({ values: null, ok: true });
    expect(valueKeysIn('{{cfg.a}} и {{cfg.b.c}}, снова {{cfg.a}}; {{не ключ}} {{x}}')).toEqual(['cfg.a', 'cfg.b.c']);
  });

  it('keeps {{key}} in the file: the editor never puts the number in its place', () => {
    const doc = parseMarkdown(DOC);
    const para = doc.content![1];
    expect(para.content!.some((n) => n.type === 'gameValue' && n.attrs?.key === 'cfg.ap_regen')).toBe(true);
    expect(writeMarkdown(doc).text).toBe(DOC);
  });

  it('check: an unknown key is an error, keys without the file a warning, a broken file an error', () => {
    const d = project();
    const files = (extra: Record<string, string>) => [
      ...allFiles(d).map((f) => ({ path: f.path, text: f.text })),
      { path: 'documents/Бой.md', text: DOC },
      ...Object.entries(extra).map(([path, text]) => ({ path, text })),
    ];
    const codes = (extra: Record<string, string>) =>
      checkFiles({ data: d, files: files(extra), issues: [], assets: [] })
        .filter((p) => p.code.startsWith('value'))
        .map((p) => `${p.code}:${p.severity}`);
    expect(codes({})).toEqual(['valuesMissing:warning']);
    expect(codes({ 'data/game_values.json': '{"values": {"cfg.other": 1}}' })).toEqual(['valueUnknown:error']);
    expect(codes({ 'data/game_values.json': '{"values": {"cfg.ap_regen": 2}}' })).toEqual([]);
    expect(codes({ 'data/game_values.json': 'нет' })).toEqual(['valuesDamaged:error']);
  });

  it('check: links of questions, decisions and lists lead somewhere', () => {
    const d = project();
    addQuestion(d, { title: 'Броня?', links: [{ kind: 'document', id: 'd1', anchor: 'nope' }], askedBy: 'claude' });
    addDecision(d, { title: 'Да', by: 'owner', supersedes: 'gone' });
    d.checks.c1 = { id: 'c2', title: 'x', items: [] } as JsonObject;
    const found = checkFiles({ data: d, files: allFiles(d), issues: [], assets: [] })
      .filter((p) => ['linkOf', 'idMismatch'].includes(p.code))
      .map((p) => p.message);
    expect(found.join('\n')).toContain('document:d1#nope');
    expect(found.join('\n')).toContain('decision:gone');
    expect(found.length).toBe(3);
  });
});
