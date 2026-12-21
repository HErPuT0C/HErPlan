// The question before deleting what the project's text mentions (1.0, spec "ИИ-агенты" 5.5).

import { useAtom } from '../../core/useStore';
import type { Mention } from '../../agents/mentions';
import { t, type MessageKey } from '../../i18n';
import { openDocument, openEntity, openTask, revealInStory } from '../../state/navigation';
import { deleteQuestion } from '../../state/deleteGuard';
import { Button, Dialog } from '../components';

const KINDS: Record<Mention['what']['kind'], MessageKey> = {
  node: 'delwarn.node',
  line: 'delwarn.line',
  option: 'delwarn.option',
  edge: 'delwarn.edge',
  document: 'delwarn.document',
  entity: 'delwarn.entity',
  task: 'delwarn.task',
};

const FIELDS: Record<string, MessageKey> = {
  condition: 'delwarn.field.condition',
  effects: 'delwarn.field.effects',
  expr: 'delwarn.field.condition',
  text: 'delwarn.field.text',
  comment: 'delwarn.field.comment',
  note: 'delwarn.field.comment',
  label: 'delwarn.field.label',
  title: 'delwarn.field.title',
  when: 'delwarn.field.when',
  description: 'delwarn.field.text',
  body: 'delwarn.field.text',
};

function show(m: Mention): void {
  const p = m.place;
  if (p.view === 'node') revealInStory({ graph: p.graph, node: p.node, highlight: [p.node] });
  else if (p.view === 'document') openDocument(p.id);
  else if (p.view === 'entity') openEntity(p.id);
  else openTask(p.id);
}

export function DeleteWarning() {
  const question = useAtom(deleteQuestion);
  if (!question) return null;
  const { mentions, answer } = question;
  return (
    <Dialog
      open
      size="md"
      title={t('delwarn.title')}
      onClose={() => answer(false)}
      footer={
        <>
          <Button variant="ghost" onClick={() => answer(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" onClick={() => answer(true)}>
            {t('delwarn.deleteAnyway')}
          </Button>
        </>
      }
    >
      <p>{t('delwarn.intro', { count: mentions.length })}</p>
      <ul className="backup-list mention-list">
        {mentions.slice(0, 50).map((m, i) => (
          <li key={i} className="mention-row">
            <div className="mention-where">
              <strong>{t(KINDS[m.what.kind], { name: m.what.name || t('story.untitled') })}</strong>
              {FIELDS[m.what.field] && <span className="muted"> · {t(FIELDS[m.what.field])}</span>}
              <div className="mention-snippet small muted">{m.snippet}</div>
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                answer(false);
                show(m);
              }}
            >
              {t('delwarn.show')}
            </Button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
