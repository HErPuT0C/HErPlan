import type { JSONContent } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { tidyEscapes, writeKeeping } from './keep';
import { canonicalBlocks, parseMarkdown, writeMarkdown } from './markdown';

/** A document written by an agent in its own style (not the one HErPlan writes). */
const AGENT = [
  '# Новая карта среза',
  '',
  'Комнаты rm_kel_1–3 строит _tools/room_gen, статус: **[есть]**.',
  '',
  '* звёздочкой',
  '* второй пункт',
  '',
  '',
  '',
  'Код `obj_fx_*` и путь `D:\\gamak\\TactGameTest\\_tools` целы.',
  '',
  '|a|b|',
  '|-|-|',
  '|1|2|',
  '',
  '- [ ] проверить дверь',
  '- [x] поставить свет',
  '',
  'Ссылка [на сайт][1] по сноске.',
  '',
  '[1]: https://example.com',
  '',
  '~5 минут, а не ~10.',
  '',
].join('\n');

const blocksOf = (text: string) => parseMarkdown(text).content ?? [];
const canon = (blocks: JSONContent[]) => canonicalBlocks(blocks);

function edit(text: string, change: (blocks: JSONContent[]) => void): JSONContent {
  const blocks = structuredClone(blocksOf(text));
  change(blocks);
  return { type: 'doc', content: blocks };
}

const para = (t: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });

describe('saving a document keeps what was not edited (1.0, 3.1–3.2)', () => {
  it('writes nothing new for a document that was only opened', () => {
    const out = writeKeeping({ type: 'doc', content: blocksOf(AGENT) }, AGENT);
    expect(out.text).toBe(AGENT);
    // Even without a newline at the end.
    const bare = 'один\n\n* два';
    expect(writeKeeping({ type: 'doc', content: blocksOf(bare) }, bare).text).toBe(bare);
    // The empty paragraph the editor adds after a table or code at the end is not written.
    const table = '|a|b|\n|-|-|\n|1|2|\n';
    expect(writeKeeping({ type: 'doc', content: [...blocksOf(table), { type: 'paragraph' }] }, table).text).toBe(table);
  });

  it('writes only the edited block anew, the others byte for byte', () => {
    const doc = edit(AGENT, (b) => {
      const at = b.findIndex((x) => JSON.stringify(x).includes('Код'));
      b[at] = para('Другой абзац про rm_kel_2 и [есть].');
    });
    const out = writeKeeping(doc, AGENT);
    expect(out.exact).toBe(true);
    expect(out.text).toBe(
      AGENT.replace(
        'Код `obj_fx_*` и путь `D:\\gamak\\TactGameTest\\_tools` целы.',
        'Другой абзац про rm_kel_2 и [есть].',
      ),
    );
    expect(canon(blocksOf(out.text))).toEqual(canon(doc.content!));
  });

  it('keeps the blocks around a new block and around a deleted one', () => {
    const added = edit(AGENT, (b) => b.splice(1, 0, para('Новый абзац.')));
    const out = writeKeeping(added, AGENT);
    expect(out.text).toBe(AGENT.replace('# Новая карта среза\n\n', '# Новая карта среза\n\nНовый абзац.\n\n'));
    const removed = edit(AGENT, (b) => b.splice(1, 1));
    const out2 = writeKeeping(removed, AGENT);
    expect(out2.text).toContain('* звёздочкой\n* второй пункт\n\n\n\nКод');
    expect(out2.text).not.toContain('rm_kel_1');
    expect(canon(blocksOf(out2.text))).toEqual(canon(removed.content!));
  });

  it('keeps checklists, also when they are edited', () => {
    const doc = edit(AGENT, (b) => {
      const list = b.find((x) => x.type === 'taskList')!;
      list.content![0].attrs = { checked: true };
    });
    const out = writeKeeping(doc, AGENT);
    expect(out.text).toContain('- [x] проверить дверь\n- [x] поставить свет');
  });

  it('escapes in new text only what would read differently', () => {
    const w = writeMarkdown({
      type: 'doc',
      content: [para('rm_kel_1, _tools/room_gen, [есть], a*b, A & B, ~5'), para('*не курсив*')],
    });
    // Of the two escapes around "*не курсив*" one is enough for it not to read as italics.
    expect(w.text).toBe('rm_kel_1, _tools/room_gen, [есть], a*b, A & B, ~5\n\n*не курсив\\*\n');
  });

  it('takes the needless escapes out of old documents once (3.1)', () => {
    const old =
      'Комнаты rm\\_kel\\_1–3, статус **\\[есть\\]**, a\\*b.\n\nКод `obj\\_fx` и `D:\\gamak\\_tools`.\n\n\\*курсив\\* нет\n';
    expect(tidyEscapes(old)).toBe(
      'Комнаты rm_kel_1–3, статус **[есть]**, a*b.\n\nКод `obj\\_fx` и `D:\\gamak\\_tools`.\n\n*курсив\\* нет\n',
    );
    expect(tidyEscapes(AGENT)).toBe(AGENT);
  });
});
