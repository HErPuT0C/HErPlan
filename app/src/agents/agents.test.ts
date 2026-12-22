import { describe, expect, it } from 'vitest';
import { NODE_ICONS } from '../ui/canvas/icons';
import { sampleProject } from '../story/sample';
import { graphOf, asStory } from '../story/model';
import { agentFiles, agentFilesToWrite, AGENTS_FILE, AGENTS_MARK, FORMAT_FILE, NODE_ICON_IDS } from './format';
import { idsOfNodes, mentionsOf } from './mentions';
import { buildIndex, indexText, sameIndex } from './projectIndex';
import { schemas } from './schemas';

const withDocs = () => {
  const data = sampleProject();
  data.documents = {
    d1: {
      id: 'd1',
      path: 'Мир/Диздок',
      body: '# Диздок {#top}\n\nТекст.\n\n## 4.2. Статус переноса {#k3f9qz}\n\nУсловие видел(l2).\n',
      front: ['title: Диздок TactiCall', 'status: draft', 'summary: Обзор', 'tags: [диздок]', 'updated-by: claude'],
      trashedAt: null,
    },
    d2: {
      id: 'd2',
      path: 'План',
      body: 'См. [[Диздок TactiCall#Статус переноса]].\n',
      front: [],
      trashedAt: null,
    },
  };
  return data;
};

describe('.herplan/index.json (spec "ИИ-агенты" 5.2)', () => {
  it('lists documents with their fields and headings (lines in the file), graphs, boards, cards and outside changes', () => {
    const index = buildIndex(withDocs(), {
      app: 'HErPlan 1.0.0',
      now: '2026-12-21T10:00:00Z',
      assets: [{ path: 'assets/a.png', size: 3 }],
      outside: [{ path: 'documents/План.md', change: 'modified', at: '2026-12-21T09:00:00Z' }],
    });
    const dd = index.documents.find((d) => d.id === 'd1')!;
    expect(dd).toMatchObject({
      title: 'Диздок TactiCall',
      path: 'documents/Мир/Диздок.md',
      status: 'draft',
      summary: 'Обзор',
      tags: ['диздок'],
      updatedBy: 'claude',
    });
    // Front matter: "---", herplan-id, five keys, "---" — the body starts on line 9.
    expect(dd.headings).toEqual([
      { level: 1, text: 'Диздок', anchor: 'top', line: 9 },
      { level: 2, text: '4.2. Статус переноса', anchor: 'k3f9qz', line: 13 },
    ]);
    expect(index.graphs.find((g) => g.id === 'g-ch1')).toMatchObject({
      kind: 'chapter',
      path: 'data/graphs/g-ch1.json',
    });
    expect(index.entities.find((e) => e.id === 'ent-mira')).toMatchObject({ type: 'character', name: 'Мира' });
    expect(index.outsideChanges).toEqual([
      { path: 'documents/План.md', change: 'modified', at: '2026-12-21T09:00:00Z', kind: 'document', id: 'd2' },
    ]);
    const a = indexText(index);
    const b = indexText({ ...index, generatedAt: '2027-01-01T00:00:00Z' });
    expect(sameIndex(a, b)).toBe(true);
    expect(sameIndex(a, indexText({ ...index, assets: [] }))).toBe(false);
  });
});

describe('files for agents (5.1)', () => {
  it('AGENTS.md, FORMAT.md with the whole format and the schemas; AGENTS.md of the owner is left alone', () => {
    const files = agentFiles('ТАКТ', 'HErPlan 1.0.0');
    const byPath = new Map(files.map((f) => [f.path, f.text]));
    expect(byPath.get(AGENTS_FILE)).toContain('.herplan/lock');
    expect(byPath.get(AGENTS_FILE)!.startsWith(AGENTS_MARK)).toBe(true);
    const format = byPath.get(FORMAT_FILE)!;
    for (const needle of [
      'violet',
      'amber',
      'shape-diamond',
      '`given`',
      'Чек-листы',
      '{#k3f9qz}',
      'data/graphs/<id>.json',
      'dialogue_palette',
    ]) {
      expect(format).toContain(needle);
    }
    expect(format).not.toMatch(/\]\((?!https?:)[^)]*\.md\)/);
    expect([...byPath.keys()].filter((p) => p.startsWith('.herplan/schema/')).sort()).toEqual([
      '.herplan/schema/board.schema.json',
      '.herplan/schema/checks.schema.json',
      '.herplan/schema/decision.schema.json',
      '.herplan/schema/entity.schema.json',
      '.herplan/schema/front-matter.schema.json',
      '.herplan/schema/game-values.schema.json',
      '.herplan/schema/graph.schema.json',
      '.herplan/schema/project.schema.json',
      '.herplan/schema/question.schema.json',
    ]);
    expect(Object.keys(schemas('x'))).toHaveLength(9);
    const current = new Map<string, string>([
      [AGENTS_FILE, '# Своё описание\n'],
      [FORMAT_FILE, byPath.get(FORMAT_FILE)!],
    ]);
    const writes = agentFilesToWrite(files, (p) => current.get(p) ?? null).map((f) => f.path);
    expect(writes).not.toContain(AGENTS_FILE);
    expect(writes).not.toContain(FORMAT_FILE);
    expect(writes).toHaveLength(9);
    current.set(AGENTS_FILE, `${AGENTS_MARK}\nстарое`);
    expect(agentFilesToWrite(files, (p) => current.get(p) ?? null).map((f) => f.path)).toContain(AGENTS_FILE);
  });

  it('names the icons the canvas draws', () => {
    expect([...NODE_ICON_IDS].sort()).toEqual(Object.keys(NODE_ICONS).sort());
  });
});

describe('what mentions an object about to be deleted (5.5)', () => {
  it('finds a line id in a condition, an effect and a document; not in what goes with it', () => {
    const data = withDocs();
    const choice = asStory(graphOf(data, 'g-ch1')!.nodes.find((n) => n.id === 'a-choice')!);
    choice.options![0].condition = 'видел(l2) и доверие > 1';
    const found = mentionsOf(data, ['l2'], { parts: new Set(['l2']) });
    expect(found.map((m) => [m.what.kind, m.what.field])).toEqual([
      ['option', 'condition'],
      ['document', 'body'],
    ]);
    expect(found[0].snippet).toContain('видел(l2)');
    expect(found[0].place).toEqual({ view: 'node', graph: 'g-ch1', node: 'a-choice' });
    // "l2" inside another word or id does not count.
    choice.options![0].condition = 'видел(l23)';
    expect(mentionsOf(data, ['l2'], { parts: new Set(['l2']) }).map((m) => m.what.kind)).toEqual(['document']);
  });

  it('a node goes with its lines; a document linked to by its title is found', () => {
    const data = withDocs();
    expect(idsOfNodes(data, 'g-ch1', ['a-meet'])).toEqual(['a-meet', 'l1', 'l2', 'l3']);
    expect(mentionsOf(data, ['d1'], { documents: new Set(['d1']) })).toMatchObject([
      { place: { view: 'document', id: 'd2' }, snippet: '[[Диздок TactiCall#Статус переноса]]' },
    ]);
  });
});
