import { describe, expect, it } from 'vitest';
import '../story/kinds';
import type { GraphDoc } from '../canvas/model';
import { Autosaver } from '../core/project/autosave';
import { allFiles } from '../core/project/files';
import type { ProjectData } from '../core/project/types';
import { Store } from '../core/store';
import { documentFileText } from '../documents/model';
import { sampleProject } from '../story/sample';
import { checkFiles } from './check';
import { sectionSpan, sectionText, writeSection } from './docEdit';
import { patchGraph } from './graphPatch';
import { renderGraph } from './render';
import { callTool, type AgentProject } from './session';
import { answerQuestion } from '../collab/model';
import { addBoard } from '../tasks/model';

const DOC =
  '# Диздок {#top}\n\nТекст.\n\n## Механики {#mech01}\n\nБой.\n\n### Удары\n\nСильные.\n\n## Враги\n\nПока пусто.\n';

const project = () => {
  const data = sampleProject();
  data.documents = {
    d1: { id: 'd1', path: 'Диздок', body: DOC, front: ['title: Диздок'], trashedAt: null },
    d2: { id: 'd2', path: 'План', body: 'См. [[Диздок#Механики]] и [[d1#mech01]].\n', front: [], trashedAt: null },
  };
  data.graphs.map = {
    id: 'map',
    kind: 'freeform',
    name: 'Карта',
    nodes: [
      { id: 'a', kind: 'node', title: 'Келья', x: 0, y: 0, w: 240, h: 120, text: 'Начало' },
      { id: 'b', kind: 'node', title: 'Двор', x: 360, y: 0, w: 240, h: 120, text: '', color: 'blue' },
    ],
    edges: [{ id: 'e1', from: { node: 'a', port: 'out' }, to: { node: 'b', port: 'in' }, label: 'дверь' }],
    groups: [{ id: 'gr', title: 'Монастырь', x: -40, y: -68, w: 680, h: 228, members: ['a', 'b'] }],
  };
  return data;
};

/** The project opened as the console program opens it: files written go to `disk`. */
function open(data: ProjectData) {
  const disk = new Map(allFiles(data).map((f) => [f.path, f.text]));
  const store = new Store<ProjectData>(data);
  const saver = new Autosaver(store, {
    write: async (writes, deletes) => {
      writes.forEach((w) => disk.set(w.path, w.text));
      deletes.forEach((d) => disk.delete(d));
    },
    delayMs: () => 60_000,
    existingFiles: [...disk.keys()].filter((p) => p.startsWith('data/')),
    documentPaths: { d1: 'documents/Диздок.md', d2: 'documents/План.md' },
    diskTexts: [...disk],
  });
  const marks: { path: string; before: string | null; author: string }[] = [];
  const p: AgentProject = {
    store,
    saver,
    app: 'HErPlan 1.0.0',
    history: true,
    label: (a) => a,
    assets: () => [],
    outside: () => [],
    check: () => null,
    mark: async (files, author) => {
      files.forEach((f) => marks.push({ ...f, author }));
    },
  };
  return { p, disk, store, marks };
}

const ok = async (p: AgentProject, name: string, args: unknown) => {
  const r = await callTool(p, name, args);
  if (!r.ok) throw new Error(`${name}: ${r.error.message}`);
  return r.result as Record<string, unknown>;
};

describe('sections of a document as text (spec "ИИ-агенты" 6.5, write_doc)', () => {
  it('finds a section with its subsections and replaces, appends and inserts keeping anchors', () => {
    const span = sectionSpan(DOC, 'Механики')!;
    expect(sectionText(DOC, span)).toBe('## Механики {#mech01}\n\nБой.\n\n### Удары\n\nСильные.');
    const replaced = writeSection(DOC, 'mech01', 'replace', '## Механики боя\n\nНовый текст.')!;
    expect(replaced.anchor).toBe('mech01');
    expect(replaced.body).toContain('## Механики боя {#mech01}\n\nНовый текст.\n\n## Враги');
    expect(replaced.body).not.toContain('Удары');
    const appended = writeSection(DOC, 'Враги', 'append', 'Волки.')!;
    expect(appended.body.endsWith('## Враги\n\nПока пусто.\n\nВолки.\n')).toBe(true);
    const inserted = writeSection(DOC, 'mech01', 'insert_after', '## Экономика\n\nДеньги.')!;
    expect(inserted.anchor).toMatch(/^[0-9a-z]{6}$/);
    expect(inserted.body).toContain(`Сильные.\n\n## Экономика {#${inserted.anchor}}\n\nДеньги.\n\n## Враги`);
    expect(writeSection(DOC, 'нет такого', 'replace', 'x')).toBeNull();
  });
});

describe('tools of the connector', () => {
  it('reads a section with rev, refuses a stale write and writes with the right base_rev', async () => {
    const { p, disk, marks } = open(project());
    const read = await ok(p, 'read_doc', { id: 'Диздок', anchor: 'mech01' });
    expect(read.text).toBe('## Механики {#mech01}\n\nБой.\n\n### Удары\n\nСильные.');
    const stale = await callTool(p, 'write_doc', {
      id: 'd1',
      anchor: 'mech01',
      text: '## Механики\n\nДругое.',
      base_rev: 'old',
      author: 'claude',
    });
    expect(stale).toMatchObject({ ok: false, error: { code: 'stale', rev: read.rev } });
    expect(disk.get('documents/Диздок.md')).toContain('Бой.');
    const written = await ok(p, 'write_doc', {
      id: 'd1',
      anchor: 'mech01',
      text: '## Механики\n\nДругое.',
      base_rev: read.rev,
      author: 'claude',
      fields: { status: 'approved', tags: ['диздок', 'бой'] },
    });
    expect(written.rev).not.toBe(read.rev);
    const file = disk.get('documents/Диздок.md')!;
    expect(file).toContain('updated-by: claude');
    expect(file).toContain('status: approved');
    expect(file).toContain('tags: [диздок, бой]');
    expect(file).toContain('## Механики {#mech01}\n\nДругое.\n\n## Враги');
    expect(marks).toEqual([{ path: 'documents/Диздок.md', before: expect.stringContaining('Бой.'), author: 'claude' }]);
    // The step can be undone in HErPlan.
    expect(p.store.canUndo).toBe(true);
  });

  it('creates a document, finds text with its section, adds a node next to another and an edge', async () => {
    const { p, disk } = open(project());
    const made = await ok(p, 'create_doc', {
      title: 'Новый квест',
      folder: 'Квесты',
      text: '# Завязка\n\nТекст.',
      author: 'claude',
    });
    expect(made.path).toBe('documents/Квесты/Новый квест.md');
    expect(disk.get('documents/Квесты/Новый квест.md')).toMatch(
      /updated-by: claude\n---\n# Завязка \{#[0-9a-z]{6}\}\n\nТекст.\n$/,
    );
    const found = (await ok(p, 'search', { query: 'Бой' })) as unknown as { id: string; anchor: string }[];
    expect(found[0]).toMatchObject({ kind: 'document', id: 'd1', anchor: 'mech01', section: 'Механики' });
    const deeper = (await ok(p, 'search', { query: 'Сильные' })) as unknown as { id: string; anchor: string }[];
    expect(deeper[0]).toMatchObject({ id: 'd1', anchor: null, section: 'Удары' });
    const g = await ok(p, 'read_graph', { id: 'Карта' });
    const patched = await ok(p, 'patch_graph', {
      id: 'map',
      base_rev: g.rev,
      author: 'claude',
      ops: [
        { op: 'add_node', node: { kind: 'node', title: 'Колокольня' }, near: 'b' },
        { op: 'add_edge', from: 'b', to: 'a', label: 'назад' },
      ],
    });
    const saved = JSON.parse(disk.get('data/graphs/map.json')!) as GraphDoc;
    const added = saved.nodes.find((n) => n.title === 'Колокольня')!;
    expect(added.x).toBeGreaterThanOrEqual(600);
    expect(saved.edges).toHaveLength(2);
    expect(patched.added).toHaveLength(2);
    const again = await callTool(p, 'patch_graph', { id: 'map', base_rev: g.rev, author: 'claude', ops: [] });
    expect(again).toMatchObject({ ok: false, error: { code: 'stale' } });
    const bad = await callTool(p, 'patch_graph', {
      id: 'map',
      base_rev: patched.rev,
      author: 'claude',
      ops: [
        { op: 'delete_node', id: 'a' },
        { op: 'add_edge', from: 'a', to: 'b' },
      ],
    });
    expect(bad).toMatchObject({ ok: false, error: { code: 'bad_op' } });
    expect((JSON.parse(disk.get('data/graphs/map.json')!) as GraphDoc).nodes.some((n) => n.id === 'a')).toBe(true);
  });

  it('puts a node into a full group below its members, clear of other nodes', () => {
    const g = project().graphs.map as unknown as GraphDoc;
    g.nodes.push({ id: 's', kind: 'sticker', title: '', x: -20, y: 180, w: 200, h: 140 });
    patchGraph(g, [{ op: 'add_node', node: { kind: 'node', title: 'Новый' }, group: 'gr' }]);
    const n = g.nodes.find((x) => x.title === 'Новый')!;
    expect(n.y).toBeGreaterThan(320);
    expect(g.groups[0].members).toContain(n.id);
    expect(g.groups[0].y + g.groups[0].h).toBeGreaterThanOrEqual(n.y + n.h);
  });
});

describe('questions, decisions, what to check and fields of tasks (spec "ИИ-агенты" 7.1–7.4)', () => {
  it('asks the owner, sees the answer, records a decision that cancels an older one', async () => {
    const { p, disk, store, marks } = open(project());
    const bad = await callTool(p, 'ask', { title: 'Так?', options: ['Да'], recommended: 'z', author: 'claude' });
    expect(bad).toMatchObject({ ok: false, error: { code: 'bad_args' } });
    expect(Object.keys(store.getState().questions)).toEqual([]);
    const asked = await ok(p, 'ask', {
      title: 'Броня снижает урон вдвое?',
      body: 'Сейчас — на треть.',
      options: [{ text: 'Да' }, { id: 'keep', text: 'Оставить треть' }],
      recommended: 'keep',
      links: [{ kind: 'document', id: 'd1', anchor: 'mech01' }],
      author: 'claude',
    });
    expect(asked.path).toBe(`data/questions/${String(asked.id)}.json`);
    const file = JSON.parse(disk.get(asked.path as string)!) as Record<string, unknown>;
    expect(file).toMatchObject({
      title: 'Броня снижает урон вдвое?',
      options: [
        { id: 'a', text: 'Да' },
        { id: 'keep', text: 'Оставить треть' },
      ],
      recommended: 'keep',
      status: 'open',
      answer: null,
      askedBy: 'claude',
      links: [{ kind: 'document', id: 'd1', anchor: 'mech01' }],
    });
    // A question is not an edit of the owner's files: no "changed outside" mark for it.
    expect(marks).toEqual([]);
    expect(((await ok(p, 'questions', {})) as unknown as unknown[]).length).toBe(1);

    // The owner answers in HErPlan.
    store.dispatch('ответ', (d) => {
      answerQuestion(
        d,
        asked.id as string,
        { option: 'keep', text: '', by: 'owner', decide: true },
        '2026-12-01T10:00:00Z',
      );
    });
    const answered = (await ok(p, 'questions', { status: 'answered' })) as unknown as {
      answer: { option: string; decision: string };
    }[];
    expect(answered[0].answer.option).toBe('keep');
    const first = answered[0].answer.decision;
    const next = await ok(p, 'add_decision', {
      title: 'Броня снижает урон на четверть',
      supersedes: first,
      links: [{ kind: 'document', id: 'd1' }],
      author: 'claude',
    });
    const list = (await ok(p, 'decisions', { document: 'Диздок' })) as unknown as {
      id: string;
      supersededBy?: string;
    }[];
    expect(list.map((x) => x.id)).toEqual([next.id, first]);
    expect(list[1].supersededBy).toBe(next.id);
    const missing = await callTool(p, 'add_decision', { title: 'x', supersedes: 'nope', author: 'claude' });
    expect(missing).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('makes a list to check for a task and changes the new fields of a task', async () => {
    const data = project();
    const board = addBoard(data, 'План', ['Сделать', 'Готово']);
    const { p, disk } = open(data);
    const made = await ok(p, 'create_task', {
      board: 'План',
      title: 'Броня',
      assignee: 'claude',
      links: [{ kind: 'document', id: 'd1', anchor: 'mech01' }],
      author: 'claude',
    });
    const checks = await ok(p, 'create_checks', {
      title: 'Броня в бою',
      items: ['Надеть шлем', 'Получить удар: урон меньше'],
      task: made.id,
      session: 'claude/armor',
      author: 'claude',
    });
    expect(JSON.parse(disk.get(`data/checks/${String(checks.id)}.json`)!)).toMatchObject({
      createdBy: 'claude',
      task: made.id,
      session: 'claude/armor',
      items: [
        { id: '1', text: 'Надеть шлем', status: 'pending', note: '', at: null },
        { id: '2', status: 'pending' },
      ],
    });
    const tasks = (await ok(p, 'tasks', { board: 'План' })) as unknown as {
      lists: { tasks: { id: string; rev: string; checks: string; links: unknown[] }[] }[];
    }[];
    const task = tasks[0].lists[0].tasks[0];
    expect(task).toMatchObject({ checks: checks.id, links: [{ kind: 'document', id: 'd1', anchor: 'mech01' }] });
    const wrong = await callTool(p, 'update_task', {
      id: made.id,
      fields: { color: 'red' },
      base_rev: task.rev,
      author: 'claude',
    });
    expect(wrong).toMatchObject({ ok: false, error: { code: 'bad_args' } });
    const updated = await ok(p, 'update_task', {
      id: made.id,
      fields: { status: 'done', result: 'Броня работает', assignee: '' },
      base_rev: task.rev,
      author: 'claude',
    });
    expect(updated.status).toBe('done');
    const saved = JSON.parse(disk.get(`data/boards/${board}.json`)!) as {
      lists: { tasks: Record<string, unknown>[] }[];
    };
    const t = saved.lists[0].tasks[0];
    expect(t).toMatchObject({ status: 'done', result: 'Броня работает', checks: checks.id });
    expect('assignee' in t).toBe(false);
    expect(typeof t.updatedAt).toBe('string');
    expect(((await ok(p, 'checks', {})) as unknown as unknown[]).length).toBe(1);
    expect(((await ok(p, 'checks', { status: 'broken' })) as unknown as unknown[]).length).toBe(0);
  });

  it("points to check take the agent's own answers: for one point, or for all without their own (1.0.2)", async () => {
    const { p } = open(project());
    const made = (await ok(p, 'create_checks', {
      title: 'Бой',
      items: [
        'Удар',
        { text: 'Скорость', options: ['Медленно', { id: 'ok', text: 'В самый раз', means: 'works' }] },
        { text: 'Блок', options: [] },
      ],
      options: [{ text: 'Лучше' }, { text: 'Хуже', means: 'broken' }],
      author: 'claude',
    })) as unknown as { items: { options?: { id: string }[]; status: string }[] };
    expect(made.items.map((x) => x.options?.map((o) => o.id))).toEqual([['a', 'b'], ['a', 'ok'], undefined]);
    const lists = (await ok(p, 'checks', {})) as unknown as { counts: Record<string, number> }[];
    expect(lists[0].counts).toEqual({ pending: 3, works: 0, broken: 0, answered: 0, skipped: 0 });
    for (const bad of [
      { items: [] },
      { items: [5] },
      { items: [{ options: ['Да'] }] },
      { items: ['Удар'], options: [{ text: 'Да', means: 'yes' }] },
      {
        items: [
          {
            text: 'Удар',
            options: [
              { id: 'a', text: 'Да' },
              { id: 'a', text: 'Нет' },
            ],
          },
        ],
      },
      { items: [{ text: 'Удар', options: [{ text: ' ' }] }] },
    ]) {
      const reply = await callTool(p, 'create_checks', { title: 'Бой', author: 'claude', ...bad });
      expect(reply, JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'bad_args' } });
    }
  });
});

describe('check (spec "ИИ-агенты" 6.2)', () => {
  it('finds a broken edge, a repeated id, a link to a deleted document and a missing section; a clean project has no errors', () => {
    const clean = project();
    const files = allFiles(clean);
    const errors = (data: ProjectData, f = files) =>
      checkFiles({ data, files: f, issues: [], assets: [] }).filter((x) => x.severity === 'error');
    expect(errors(clean).filter((x) => !x.code.startsWith('story.'))).toEqual([]);
    const broken = project();
    const g = broken.graphs.map as unknown as GraphDoc;
    g.edges.push({ id: 'e2', from: { node: 'a', port: 'out' }, to: { node: 'zz', port: 'in' } });
    g.nodes.push({ ...g.nodes[0] });
    broken.documents.d2.body = 'См. [[d9]] и [[Диздок#Нет такого]].\n';
    g.nodes.push({
      id: 'card',
      kind: 'ref',
      title: '',
      x: 0,
      y: 400,
      w: 220,
      h: 110,
      ref: { kind: 'document', id: 'd9' },
    });
    const copy = { path: 'documents/Копия.md', text: documentFileText(broken.documents.d1 as never) };
    const found = errors(broken, [...allFiles(broken), copy]).map((x) => x.code);
    expect(found).toEqual(
      expect.arrayContaining([
        'edgeNoNode',
        'duplicateId',
        'linkNowhere',
        'linkNoSection',
        'docDuplicateId',
        'refNowhere',
      ]),
    );
  });
});

describe('render (spec "ИИ-агенты" 6.3)', () => {
  it('draws the nodes, the group and the edges where HErPlan has them', () => {
    const data = project();
    const r = renderGraph(data, data.graphs.map as unknown as GraphDoc);
    expect(r).toMatchObject({ nodes: 2, edges: 1, groups: 1 });
    expect(r.svg).toContain('Келья');
    expect(r.svg).toContain('Монастырь');
    // The edge leaves the right anchor of "a", in the middle of its body (240, 74), toward "b".
    expect(r.svg).toMatch(/<path d="M240,74 C/);
  });

  it('draws the cards of the project map with the names of their objects and their pictures', () => {
    const data = project();
    const g = data.graphs.map as unknown as GraphDoc;
    g.nodes.push(
      { id: 'c1', kind: 'ref', title: 'Документ', x: 0, y: 300, w: 220, h: 110, ref: { kind: 'document', id: 'd1' } },
      {
        id: 'c2',
        kind: 'ref',
        title: 'Арт',
        x: 300,
        y: 300,
        w: 200,
        h: 180,
        ref: { kind: 'asset', id: 'assets/a.png' },
      },
      { id: 'c3', kind: 'ref', title: 'Удалён', x: 600, y: 300, w: 220, h: 110, ref: { kind: 'document', id: 'нет' } },
    );
    const svg = renderGraph(data, g).svg;
    expect(svg).toContain('>Диздок</text>');
    expect(svg).toContain('href="assets/a.png"');
    expect(svg).toContain('#3b74c9');
  });
});
