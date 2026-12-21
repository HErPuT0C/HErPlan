import type { JSONContent } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { writeKeeping } from './keep';
import { parseMarkdown, writeMarkdown } from './markdown';

const heading = (doc: JSONContent, i = 0) => (doc.content ?? []).filter((b) => b.type === 'heading')[i];

describe('anchors of headings and links of 1.0 (spec "ИИ-агенты" 5.4)', () => {
  it('reads {#…} as the anchor of a heading, hides it from the text and writes it back', () => {
    const doc = parseMarkdown('## 4.2. Статус переноса {#k3f9qz}\n\nТекст.\n');
    expect(heading(doc).attrs).toMatchObject({ level: 2, anchor: 'k3f9qz' });
    expect(heading(doc).content).toEqual([{ type: 'text', text: '4.2. Статус переноса' }]);
    expect(writeMarkdown(doc).text).toBe('## 4.2. Статус переноса {#k3f9qz}\n\nТекст.\n');
    // Renamed and renumbered: the anchor stays.
    heading(doc).content = [{ type: 'text', text: '5.1. Перенос' }];
    expect(writeMarkdown(doc).text).toBe('## 5.1. Перенос {#k3f9qz}\n\nТекст.\n');
  });

  it('keeps an anchor after bold text and on an empty heading; text that looks like one is escaped', () => {
    const doc = parseMarkdown('# **Глава** один {#a1}\n\n## {#b2}\n');
    expect(heading(doc, 0).attrs?.anchor).toBe('a1');
    expect(heading(doc, 1).attrs?.anchor).toBe('b2');
    expect(heading(doc, 1).content ?? []).toEqual([]);
    const plain: JSONContent = {
      type: 'doc',
      content: [{ type: 'heading', attrs: { level: 2, anchor: null }, content: [{ type: 'text', text: 'Как {#x}' }] }],
    };
    const written = writeMarkdown(plain);
    expect(written.exact).toBe(true);
    expect(written.text).toBe('## Как \\{#x}\n');
    expect(heading(parseMarkdown(written.text)).attrs?.anchor).toBeNull();
  });

  it('keeps links [[…]] as written, with a label and in a table', () => {
    const text =
      'См. [[dz5tc8k2m7qx4w9r#k3f9qz]], [[Диздок TactiCall#Статус переноса]] и [[by3dcw8v8c14e5cs/geo-rm-kel_1|комната]].\n';
    const doc = parseMarkdown(text);
    const links = (doc.content?.[0].content ?? []).filter((n) => n.type === 'wikiLink');
    expect(links.map((l) => l.attrs)).toEqual([
      { target: 'dz5tc8k2m7qx4w9r#k3f9qz', label: '' },
      { target: 'Диздок TactiCall#Статус переноса', label: '' },
      { target: 'by3dcw8v8c14e5cs/geo-rm-kel_1', label: 'комната' },
    ]);
    expect(writeMarkdown(doc).text).toBe(text);
    // The links of 0.5 are still theirs.
    expect(parseMarkdown('[[doc:abc|Имя]]\n').content?.[0].content?.[0].type).toBe('objectLink');
    const table = '| Где | Что |\n| --- | --- |\n| [[abc\\|тут]] | x |\n';
    const t = parseMarkdown(table);
    expect(JSON.stringify(t)).toContain('"target":"abc"');
  });

  it('an edit elsewhere leaves a heading with its anchor and a paragraph with links as they were', () => {
    const source = '# Карта {#m0}\n\nСм. [[Диздок#Враги]] — тут.\n\nВторой абзац.\n';
    const doc = parseMarkdown(source);
    doc.content![2].content = [{ type: 'text', text: 'Второй абзац, правка.' }];
    expect(writeKeeping(doc, source).text).toBe(
      '# Карта {#m0}\n\nСм. [[Диздок#Враги]] — тут.\n\nВторой абзац, правка.\n',
    );
  });
});
