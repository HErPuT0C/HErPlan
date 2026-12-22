// "There are decisions about it" on a section of a document (1.0, 7.2): a small mark at the end of a heading
// that a decision points at (by the anchor of the section or by its title). A click opens the decisions about
// the document. The marks are decorations: the text and its file do not change.

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PmNode } from '@tiptap/pm/model';
import { sectionKey } from '../../documents/sections';

export interface DecisionMarksOptions {
  /** How many decisions there are about each section: by the anchor and by `sectionKey` of the title. */
  counts: () => Map<string, number>;
  label: (count: number) => string;
  open: () => void;
}

export const decisionMarksKey = new PluginKey<DecorationSet>('decisionMarks');

function marks(doc: PmNode, o: DecisionMarksOptions): DecorationSet {
  const counts = o.counts();
  if (!counts.size) return DecorationSet.empty;
  const out: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'heading') return node.isBlock;
    const anchor = typeof node.attrs.anchor === 'string' ? node.attrs.anchor : '';
    const count = (anchor && counts.get(anchor)) || counts.get(sectionKey(node.textContent)) || 0;
    if (!count) return false;
    out.push(
      Decoration.widget(
        pos + node.nodeSize - 1,
        () => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'doc-decisions-mark';
          b.contentEditable = 'false';
          b.textContent = o.label(count);
          b.title = o.label(count);
          b.addEventListener('mousedown', (e) => e.preventDefault());
          b.addEventListener('click', (e) => {
            e.preventDefault();
            o.open();
          });
          return b;
        },
        { side: 1, ignoreSelection: true, key: `decisions:${pos}:${count}`, stopEvent: () => true },
      ),
    );
    return false;
  });
  return DecorationSet.create(doc, out);
}

export const DecisionMarks = Extension.create<DecisionMarksOptions>({
  name: 'decisionMarks',
  addOptions() {
    return { counts: () => new Map(), label: (n) => String(n), open: () => {} };
  },
  addProseMirrorPlugins() {
    const o = this.options;
    return [
      new Plugin<DecorationSet>({
        key: decisionMarksKey,
        state: {
          init: (_, state) => marks(state.doc, o),
          // Again when the text changes or the decisions do (a transaction with this plugin's meta).
          apply: (tr, old) => (tr.docChanged || tr.getMeta(decisionMarksKey) ? marks(tr.doc, o) : old),
        },
        props: { decorations: (state) => decisionMarksKey.getState(state) },
      }),
    ];
  },
});
