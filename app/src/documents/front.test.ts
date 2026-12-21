import { describe, expect, it } from 'vitest';
import { frontFields, frontList, withFront } from './front';
import { docTitle, findSection, resolveWiki, sectionsOf } from './sections';
import type { DocumentFile } from './model';

describe('fields of a document in its front matter (1.0, spec "ИИ-агенты" 5.3)', () => {
  it('reads title, summary, status, tags (both ways) and who edited it', () => {
    const front = [
      'title: Диздок TactiCall',
      'summary: "Обзор игры: столпы, механики"',
      'status: approved',
      'tags: [диздок, обзор]',
      'updated-by: claude',
      'aliases:',
      '  - ДД',
    ];
    expect(frontFields(front)).toEqual({
      title: 'Диздок TactiCall',
      summary: 'Обзор игры: столпы, механики',
      status: 'approved',
      tags: ['диздок', 'обзор'],
      updatedBy: 'claude',
    });
    expect(frontList(['tags:', '  - мир', '  - "квест"'], 'tags')).toEqual(['мир', 'квест']);
    expect(frontFields(['status: какой-то']).status).toBeNull();
  });

  it('sets a key in place, adds it at the end, removes it with its lines; the rest stays', () => {
    const front = ['tags: [a]', 'updated-by: claude', 'custom: x'];
    expect(withFront(front, 'updated-by', 'owner')).toEqual(['tags: [a]', 'updated-by: owner', 'custom: x']);
    expect(withFront(front, 'status', 'draft')).toEqual([...front, 'status: draft']);
    expect(withFront(['a: 1', 'tags:', '  - x', 'b: 2'], 'tags', null)).toEqual(['a: 1', 'b: 2']);
    expect(withFront(front, 'summary', 'Да: нет')).toEqual([...front, 'summary: "Да: нет"']);
    expect(withFront(front, 'updated-by', 'claude')).toEqual(front);
  });
});

const doc = (path: string, body: string, front: string[] = []): DocumentFile => ({
  id: `id-${path}`,
  path,
  body,
  front,
  trashedAt: null,
});

describe('sections and links of 1.0 (5.4)', () => {
  const body =
    '# Диздок {#top}\n\n```\n# не заголовок\n```\n\n## 4.2. Статус переноса {#k3f9qz}\n\nТекст\n\n## Враги\n';
  it('lists headings outside code, with anchors and lines', () => {
    expect(sectionsOf(body)).toEqual([
      { level: 1, text: 'Диздок', anchor: 'top', line: 1 },
      { level: 2, text: '4.2. Статус переноса', anchor: 'k3f9qz', line: 7 },
      { level: 2, text: 'Враги', anchor: null, line: 11 },
    ]);
  });

  it('finds a section by anchor or by its title without the numbering', () => {
    const d = doc('Диздок TactiCall', body);
    expect(findSection(d, 'k3f9qz')?.line).toBe(7);
    expect(findSection(d, 'Статус переноса')?.anchor).toBe('k3f9qz');
    expect(findSection(d, '5.1 статус ПЕРЕНОСА')?.anchor).toBe('k3f9qz');
    expect(findSection(d, 'Нет такого')).toBeNull();
  });

  it('resolves [[id#anchor]], [[Title#Section]], [[graph/node]]', () => {
    const d = doc('Мир/Диздок TactiCall', body, ['title: ДД']);
    const data = { documents: { [d.id]: d as never } };
    expect(docTitle(d)).toBe('ДД');
    expect(resolveWiki(data, `${d.id}#k3f9qz`)).toMatchObject({ kind: 'doc', id: d.id, anchor: 'k3f9qz' });
    expect(resolveWiki(data, 'Диздок TactiCall#Статус переноса')).toMatchObject({ kind: 'doc', anchor: 'k3f9qz' });
    expect(resolveWiki(data, 'дд#Враги')).toMatchObject({ kind: 'doc', section: { text: 'Враги', anchor: null } });
    expect(resolveWiki(data, 'Мир/Диздок TactiCall')).toMatchObject({ kind: 'doc', anchor: null });
    expect(resolveWiki(data, 'by3dcw8v8c14e5cs/geo-rm-kel_1')).toEqual({
      kind: 'node',
      ref: 'by3dcw8v8c14e5cs/geo-rm-kel_1',
    });
    expect(resolveWiki(data, 'Другое')).toEqual({ kind: 'other', ref: 'Другое' });
  });
});
