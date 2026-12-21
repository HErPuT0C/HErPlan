import { describe, expect, it } from 'vitest';
import { allFiles } from './files';
import { newProject } from './create';
import { lineDiff, mergeDocument, mergeJsonFile, takeIn } from './outside';
import type { ProjectData } from './types';

function project(): { data: ProjectData; disk: Map<string, string> } {
  const data = newProject({ name: 'P', appVersion: '1.0.0' });
  data.graphs.g = { id: 'g', nodes: [{ id: 'a', title: 'A' }], edges: [] };
  const disk = new Map(allFiles(data).map((f) => [f.path, f.text]));
  disk.set('documents/План.md', '---\nherplan-id: d-plan\n---\n# План\n');
  return { data, disk };
}

describe('files changed outside (1.0, 4.1)', () => {
  it('takes changed, new and deleted files into the project data', () => {
    const { data, disk } = project();
    const docPaths = new Map([['d-plan', 'documents/План.md']]);
    const taken = takeIn(disk, docPaths, [
      // An agent added a node with an id of its own kind, in a file with four spaces and CRLF.
      {
        path: 'data/graphs/g.json',
        text: '{\r\n    "id": "g",\r\n    "nodes": [{"id": "a", "title": "A"}, {"id": "geo-rm-kel", "title": "Келья"}],\r\n    "edges": [],\r\n    "agentNote": 1\r\n}',
      },
      { path: 'data/entities/mira.json', text: '\uFEFF{"id":"mira","name":"Мира"}' },
      { path: 'documents/Новый.md', text: '# Записка агента\n' },
      { path: 'documents/План.md', text: null },
    ])!;
    const d = structuredClone(data);
    d.documents['d-plan'] = { id: 'd-plan', path: 'План', body: '# План\n', front: [], trashedAt: null };
    taken.recipe(d);
    expect((d.graphs.g.nodes as { id: string }[]).map((n) => n.id)).toEqual(['a', 'geo-rm-kel']);
    expect(d.graphs.g.agentNote).toBe(1);
    expect(d.entities.mira.name).toBe('Мира');
    expect(d.documents['d-plan']).toBeUndefined();
    expect(Object.values(d.documents).map((x) => x.body)).toEqual(['# Записка агента\n']);
    expect(taken.documents.get('d-plan')).toBeNull();
    expect(taken.damaged).toEqual([]);
  });

  it('leaves a file that does not parse as it is in HErPlan', () => {
    const { data, disk } = project();
    const taken = takeIn(disk, new Map(), [{ path: 'data/graphs/g.json', text: '{"id": "g", "nodes": [' }])!;
    const d = structuredClone(data);
    taken.recipe(d);
    expect(d.graphs.g).toEqual(data.graphs.g);
    expect(taken.damaged).toEqual(['data/graphs/g.json']);
  });
});

describe('a file changed on both sides is merged (1.0, 4.2)', () => {
  it('documents by blocks: both edits stay, an edit of one block on both sides keeps both', () => {
    const base = '---\nherplan-id: d\n---\n# Глава\n\nПервый.\n\nВторой.\n\nТретий.\n';
    const mine = base.replace('Первый.', 'Первый, мой.');
    const theirs = base.replace('Третий.', 'Третий, агента.').replace('# Глава', '# Глава\n\nНовый абзац агента.');
    const merged = mergeDocument('documents/x.md', base, mine, theirs);
    expect(merged.conflicts).toBe(0);
    expect(merged.text).toBe(
      '---\nherplan-id: d\n---\n# Глава\n\nНовый абзац агента.\n\nПервый, мой.\n\nВторой.\n\nТретий, агента.\n',
    );
    const both = mergeDocument(
      'documents/x.md',
      base,
      base.replace('Второй.', 'Второй А.'),
      base.replace('Второй.', 'Второй Б.'),
    );
    expect(both.conflicts).toBe(1);
    expect(both.text).toContain('Второй А.\n\nВторой Б.');
  });

  it('graphs by node: a node moved in HErPlan and a node added by an agent both stay', () => {
    const base = JSON.stringify({
      id: 'g',
      nodes: [
        { id: 'a', x: 0 },
        { id: 'b', x: 0 },
      ],
      edges: [],
    });
    const mine = JSON.stringify({
      id: 'g',
      nodes: [
        { id: 'a', x: 50 },
        { id: 'b', x: 0 },
      ],
      edges: [],
    });
    const theirs = JSON.stringify({
      id: 'g',
      nodes: [
        { id: 'a', x: 0 },
        { id: 'b', x: 0, title: 'Б' },
        { id: 'geo-rm-1', x: 9 },
      ],
      edges: [{ id: 'e1', from: 'a', to: 'geo-rm-1' }],
    });
    const merged = mergeJsonFile(base, mine, theirs)!;
    expect(merged.conflicts).toBe(0);
    expect(JSON.parse(merged.text)).toEqual({
      id: 'g',
      nodes: [
        { id: 'a', x: 50 },
        { id: 'b', x: 0, title: 'Б' },
        { id: 'geo-rm-1', x: 9 },
      ],
      edges: [{ id: 'e1', from: 'a', to: 'geo-rm-1' }],
    });
  });
});

describe('the difference of two texts (1.0, 4.3)', () => {
  it('shows removed and added lines between the same ones', () => {
    expect(lineDiff('a\nb\nc', 'a\nB\nc\nd')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'B' },
      { kind: 'same', text: 'c' },
      { kind: 'added', text: 'd' },
    ]);
  });
});
