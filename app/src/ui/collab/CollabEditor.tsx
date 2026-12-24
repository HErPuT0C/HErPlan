// Working together with agents (1.0, spec "ИИ-агенты" 7.1–7.3): questions agents ask the owner (answered with a
// click on an option), the owner's decisions (with a search and a filter by document), and the lists of what to
// check in the game (works / broken or the agent's own answers, a cross to skip, a note). Every change is a step
// that can be undone.

import {
  Check,
  CircleHelp,
  ClipboardCheck,
  FileText,
  Gavel,
  IdCard,
  Paperclip,
  Plus,
  RotateCcw,
  Search,
  SquareKanban,
  Trash,
  Workflow,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  addDecision,
  answerQuestion,
  deleteCheckList,
  deleteDecision,
  deleteQuestion,
  listCheckLists,
  listDecisions,
  listQuestions,
  openQuestions,
  pendingChecks,
  pendingIn,
  reopenQuestion,
  setCheckPoint,
  supersededBy,
  type CheckList,
  type CheckPoint,
  type CollabLink,
  type Decision,
  type Question,
} from '../../collab/model';
import type { ProjectData } from '../../core/project/types';
import { useAtom, useStore } from '../../core/useStore';
import { listDocuments } from '../../documents/model';
import { docTitle, sectionsOf } from '../../documents/sections';
import { formatDate, t, type MessageKey } from '../../i18n';
import { collabRequest, openTask, type CollabView } from '../../state/navigation';
import type { OpenProject } from '../../state/project';
import { findTask } from '../../tasks/model';
import { Button, Checkbox, EmptyState, IconButton, TabPanel, Tabs } from '../components';
import { collabLinkLabel, openCollabLink } from './links';
import './collab.css';

const date = (at: string) => (at ? formatDate(Date.parse(at)) : '');

export function CollabEditor({ project }: { project: OpenProject }) {
  const data = useStore(project.store, (s) => s);
  const request = useAtom(collabRequest);
  const [view, setView] = useState<CollabView>('questions');
  const [focus, setFocus] = useState<{ id: string | null; doc: string | null }>({ id: null, doc: null });
  useEffect(() => {
    if (!request) return;
    const timer = setTimeout(() => {
      collabRequest.set(null);
      setView(request.view);
      setFocus({ id: request.id, doc: request.doc });
    });
    return () => clearTimeout(timer);
  }, [request]);
  const open = openQuestions(data);
  const pending = pendingChecks(data);
  const tabs: { value: CollabView; label: string; icon: React.ReactNode }[] = [
    {
      value: 'questions',
      label: open ? t('collab.questionsOpen', { count: open }) : t('collab.questions'),
      icon: <CircleHelp size={15} aria-hidden="true" />,
    },
    { value: 'decisions', label: t('collab.decisions'), icon: <Gavel size={15} aria-hidden="true" /> },
    {
      value: 'checks',
      label: pending ? t('collab.checksPending', { count: pending }) : t('collab.checks'),
      icon: <ClipboardCheck size={15} aria-hidden="true" />,
    },
  ];
  return (
    <div className="collab">
      <Tabs items={tabs} value={view} onChange={setView} label={t('module.collab')} idPrefix="collab" />
      <TabPanel idPrefix="collab" value={view}>
        {view === 'questions' && <Questions project={project} data={data} focus={focus.id} />}
        {view === 'decisions' && (
          // A new request starts the list afresh, filtered by its document.
          <Decisions key={`${focus.id}:${focus.doc}`} project={project} data={data} focus={focus} />
        )}
        {view === 'checks' && <Checks project={project} data={data} focus={focus.id} />}
      </TabPanel>
    </div>
  );
}

const LINK_ICONS: Record<CollabLink['kind'], React.ReactNode> = {
  document: <FileText size={12} aria-hidden="true" />,
  graph: <Workflow size={12} aria-hidden="true" />,
  node: <Workflow size={12} aria-hidden="true" />,
  entity: <IdCard size={12} aria-hidden="true" />,
  task: <SquareKanban size={12} aria-hidden="true" />,
  asset: <Paperclip size={12} aria-hidden="true" />,
  question: <CircleHelp size={12} aria-hidden="true" />,
  decision: <Gavel size={12} aria-hidden="true" />,
};

function Links({ data, links }: { data: ProjectData; links: CollabLink[] }) {
  if (!links.length) return null;
  return (
    <div className="collab-links">
      {links.map((l, i) => {
        const name = collabLinkLabel(data, l);
        return (
          <button
            key={`${l.kind}:${l.id}:${l.anchor ?? ''}:${i}`}
            type="button"
            className={['chip', 'entity-link', name === null && 'text-warning'].filter(Boolean).join(' ')}
            disabled={name === null}
            onClick={() => openCollabLink(l)}
          >
            {LINK_ICONS[l.kind]}
            {name ?? t('tasks.links.gone')}
          </button>
        );
      })}
    </div>
  );
}

/** Scrolls an item into view once, when it is the one asked for. */
function useFocus(id: string, focus: string | null): (el: HTMLElement | null) => void {
  return (el) => {
    if (el && focus === id) el.scrollIntoView({ block: 'nearest' });
  };
}

// ---------- questions ----------

function Questions({ project, data, focus }: { project: OpenProject; data: ProjectData; focus: string | null }) {
  const [filter, setFilter] = useState<'open' | 'answered' | 'all'>('open');
  const all = listQuestions(data);
  const shown = all.filter((q) => filter === 'all' || (filter === 'open' ? q.status === 'open' : q.status !== 'open'));
  const filters: { value: typeof filter; key: MessageKey; count: number }[] = [
    { value: 'open', key: 'collab.filter.open', count: all.filter((q) => q.status === 'open').length },
    { value: 'answered', key: 'collab.filter.answered', count: all.filter((q) => q.status !== 'open').length },
    { value: 'all', key: 'collab.filter.all', count: all.length },
  ];
  return (
    <div className="collab-pane">
      <div className="collab-bar" role="group" aria-label={t('collab.filter')}>
        {filters.map((f) => (
          <button
            key={f.value}
            type="button"
            className="chip"
            aria-pressed={filter === f.value}
            onClick={() => setFilter(f.value)}
          >
            {t(f.key)} · {f.count}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <EmptyState
          icon={<CircleHelp size={28} />}
          title={filter === 'open' ? t('collab.noOpenQuestions') : t('collab.noQuestions')}
          text={t('collab.questionsHint')}
        />
      ) : (
        <ul className="collab-list">
          {shown.map((q) => (
            <QuestionCard key={q.id} project={project} data={data} q={q} focused={focus === q.id} />
          ))}
        </ul>
      )}
    </div>
  );
}

function QuestionCard({
  project,
  data,
  q,
  focused,
}: {
  project: OpenProject;
  data: ProjectData;
  q: Question;
  focused: boolean;
}) {
  const { store, readOnly } = project;
  const [option, setOption] = useState<string | null>(q.recommended);
  const [text, setText] = useState('');
  const [decide, setDecide] = useState(true);
  const ref = useFocus(q.id, focused ? q.id : null);
  const picked = q.options.find((o) => o.id === q.answer?.option);
  const decision = q.answer?.decision;
  return (
    <li className={['collab-card', focused && 'is-focused'].filter(Boolean).join(' ')} ref={ref}>
      <article aria-label={q.title}>
        <header className="collab-head">
          <h3>{q.title || t('story.untitled')}</h3>
          <span className="muted small">{t('collab.asked', { who: q.askedBy || '—', date: date(q.askedAt) })}</span>
          {!readOnly && (
            <IconButton
              size="sm"
              label={t('collab.deleteQuestion')}
              icon={<Trash size={14} />}
              onClick={() => store.dispatch(t('collab.step.deleteQuestion'), (d) => deleteQuestion(d, q.id))}
            />
          )}
        </header>
        {q.body && <p className="collab-body">{q.body}</p>}
        <Links data={data} links={q.links} />
        {q.status === 'open' ? (
          <div className="collab-answer">
            {q.options.length > 0 && (
              <div role="radiogroup" aria-label={t('collab.options')} className="collab-options">
                {q.options.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    role="radio"
                    aria-checked={option === o.id}
                    className="collab-option"
                    disabled={readOnly}
                    onClick={() => setOption(option === o.id ? null : o.id)}
                  >
                    <span className="collab-option-id">{o.id}</span>
                    <span>{o.text}</span>
                    {q.recommended === o.id && (
                      <span className="chip collab-recommended">{t('collab.recommended')}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
            <textarea
              className="input textarea"
              rows={2}
              value={text}
              placeholder={t('collab.comment')}
              aria-label={t('collab.comment')}
              disabled={readOnly}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="collab-actions">
              <Checkbox label={t('collab.asDecision')} checked={decide} disabled={readOnly} onChange={setDecide} />
              <Button
                variant="primary"
                size="sm"
                icon={<Check size={14} />}
                disabled={readOnly || (!option && !text.trim())}
                onClick={() =>
                  store.dispatch(t('collab.step.answer'), (d) => {
                    answerQuestion(d, q.id, { option, text, by: 'owner', decide });
                  })
                }
              >
                {t('collab.answer')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="collab-answered">
            {q.answer ? (
              <p>
                <strong>{t('collab.answerIs')}</strong> {picked ? `${picked.id}. ${picked.text}` : ''}
                {picked && q.answer.text ? ' — ' : ''}
                {q.answer.text}
                <span className="muted small"> · {date(q.answer.at)}</span>
              </p>
            ) : (
              <p className="muted">{t('collab.closed')}</p>
            )}
            <div className="collab-actions">
              {decision && data.decisions[decision] && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Gavel size={14} />}
                  onClick={() => openCollabLink({ kind: 'decision', id: decision })}
                >
                  {t('collab.toDecision')}
                </Button>
              )}
              {!readOnly && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<RotateCcw size={14} />}
                  onClick={() => store.dispatch(t('collab.step.reopen'), (d) => reopenQuestion(d, q.id))}
                >
                  {t('collab.reopen')}
                </Button>
              )}
            </div>
          </div>
        )}
      </article>
    </li>
  );
}

// ---------- decisions ----------

function Decisions({
  project,
  data,
  focus,
}: {
  project: OpenProject;
  data: ProjectData;
  focus: { id: string | null; doc: string | null };
}) {
  const { store, readOnly } = project;
  const [query, setQuery] = useState('');
  const [doc, setDoc] = useState<string>(focus.doc ?? '');
  const [old, setOld] = useState(false);
  const [adding, setAdding] = useState(false);
  const all = listDecisions(data);
  const cancelled = supersededBy(data);
  const docs = useMemo(() => {
    const ids = new Set(all.flatMap((x) => x.links.filter((l) => l.kind === 'document').map((l) => l.id)));
    return listDocuments(data).filter((d) => ids.has(d.id));
  }, [all, data]);
  const q = query.trim().toLowerCase();
  const shown = all
    .filter((x) => old || !cancelled.has(x.id) || x.id === focus.id)
    .filter((x) => !doc || x.links.some((l) => l.kind === 'document' && l.id === doc))
    .filter((x) => !q || `${x.title}\n${x.body}`.toLowerCase().includes(q));
  return (
    <div className="collab-pane">
      <div className="collab-bar">
        <label className="collab-search">
          <Search size={14} aria-hidden="true" />
          <input
            className="input"
            type="search"
            value={query}
            placeholder={t('collab.searchDecisions')}
            aria-label={t('collab.searchDecisions')}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select
          className="input select"
          value={doc}
          aria-label={t('collab.byDocument')}
          onChange={(e) => setDoc(e.target.value)}
        >
          <option value="">{t('collab.allDocuments')}</option>
          {docs.map((d) => (
            <option key={d.id} value={d.id}>
              {docTitle(d)}
            </option>
          ))}
        </select>
        <Checkbox label={t('collab.showCancelled')} checked={old} onChange={setOld} />
        {!readOnly && (
          <Button size="sm" icon={<Plus size={14} />} onClick={() => setAdding(true)}>
            {t('collab.newDecision')}
          </Button>
        )}
      </div>
      {adding && (
        <NewDecision
          data={data}
          onCancel={() => setAdding(false)}
          onAdd={(x) => {
            store.dispatch(t('collab.step.decision'), (d) => {
              addDecision(d, { ...x, by: 'owner' });
            });
            setAdding(false);
          }}
        />
      )}
      {shown.length === 0 && !adding ? (
        <EmptyState icon={<Gavel size={28} />} title={t('collab.noDecisions')} text={t('collab.decisionsHint')} />
      ) : (
        <ul className="collab-list">
          {shown.map((x) => (
            <DecisionCard
              key={x.id}
              project={project}
              data={data}
              x={x}
              cancelledBy={cancelled.get(x.id) ?? null}
              focused={focus.id === x.id}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function NewDecision({
  data,
  onAdd,
  onCancel,
}: {
  data: ProjectData;
  onAdd: (x: { title: string; body: string; links: CollabLink[]; supersedes: string | null }) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [doc, setDoc] = useState('');
  const [anchor, setAnchor] = useState('');
  const [supersedes, setSupersedes] = useState('');
  const docs = listDocuments(data);
  const sections = doc ? sectionsOf(docs.find((d) => d.id === doc)?.body ?? '') : [];
  return (
    <form
      className="collab-card collab-form"
      aria-label={t('collab.newDecision')}
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) return;
        onAdd({
          title,
          body,
          links: doc ? [{ kind: 'document', id: doc, ...(anchor ? { anchor } : {}) }] : [],
          supersedes: supersedes || null,
        });
      }}
    >
      <input
        className="input"
        value={title}
        autoFocus
        placeholder={t('collab.decisionTitle')}
        aria-label={t('collab.decisionTitle')}
        onChange={(e) => setTitle(e.target.value)}
      />
      <textarea
        className="input textarea"
        rows={3}
        value={body}
        placeholder={t('collab.decisionBody')}
        aria-label={t('collab.decisionBody')}
        onChange={(e) => setBody(e.target.value)}
      />
      <div className="collab-bar">
        <select
          className="input select"
          value={doc}
          aria-label={t('collab.aboutDocument')}
          onChange={(e) => {
            setDoc(e.target.value);
            setAnchor('');
          }}
        >
          <option value="">{t('collab.noDocument')}</option>
          {docs.map((d) => (
            <option key={d.id} value={d.id}>
              {docTitle(d)}
            </option>
          ))}
        </select>
        {sections.length > 0 && (
          <select
            className="input select"
            value={anchor}
            aria-label={t('collab.aboutSection')}
            onChange={(e) => setAnchor(e.target.value)}
          >
            <option value="">{t('collab.wholeDocument')}</option>
            {sections.map((s) => (
              <option key={`${s.line}`} value={s.anchor ?? s.text}>
                {'  '.repeat(Math.max(0, s.level - 1))}
                {s.text}
              </option>
            ))}
          </select>
        )}
        <select
          className="input select"
          value={supersedes}
          aria-label={t('collab.supersedes')}
          onChange={(e) => setSupersedes(e.target.value)}
        >
          <option value="">{t('collab.supersedesNone')}</option>
          {listDecisions(data).map((x) => (
            <option key={x.id} value={x.id}>
              {x.title}
            </option>
          ))}
        </select>
      </div>
      <div className="collab-actions">
        <Button size="sm" variant="ghost" icon={<X size={14} />} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button size="sm" variant="primary" type="submit" icon={<Check size={14} />} disabled={!title.trim()}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

function DecisionCard({
  project,
  data,
  x,
  cancelledBy,
  focused,
}: {
  project: OpenProject;
  data: ProjectData;
  x: Decision;
  cancelledBy: Decision | null;
  focused: boolean;
}) {
  const { store, readOnly } = project;
  const ref = useFocus(x.id, focused ? x.id : null);
  return (
    <li
      className={['collab-card', focused && 'is-focused', cancelledBy && 'is-cancelled'].filter(Boolean).join(' ')}
      ref={ref}
    >
      <article aria-label={x.title}>
        <header className="collab-head">
          <h3>{x.title || t('story.untitled')}</h3>
          <span className="muted small">{t('collab.decided', { who: x.by || '—', date: date(x.at) })}</span>
          {!readOnly && (
            <IconButton
              size="sm"
              label={t('collab.deleteDecision')}
              icon={<Trash size={14} />}
              onClick={() => store.dispatch(t('collab.step.deleteDecision'), (d) => deleteDecision(d, x.id))}
            />
          )}
        </header>
        {cancelledBy && (
          <p className="collab-note">
            {t('collab.cancelledBy')}{' '}
            <button
              type="button"
              className="entity-link"
              onClick={() => openCollabLink({ kind: 'decision', id: cancelledBy.id })}
            >
              {cancelledBy.title}
            </button>
          </p>
        )}
        {x.body && <p className="collab-body">{x.body}</p>}
        <Links
          data={data}
          links={[
            ...x.links,
            ...(x.question ? [{ kind: 'question' as const, id: x.question }] : []),
            ...(x.supersedes ? [{ kind: 'decision' as const, id: x.supersedes }] : []),
          ]}
        />
      </article>
    </li>
  );
}

// ---------- what to check ----------

/** The answers to a point when the agent gave none of its own. */
const BASE_ANSWERS: { status: 'works' | 'broken'; text: MessageKey }[] = [
  { status: 'works', text: 'collab.works' },
  { status: 'broken', text: 'collab.broken' },
];

function Checks({ project, data, focus }: { project: OpenProject; data: ProjectData; focus: string | null }) {
  const [all, setAll] = useState(false);
  const lists = listCheckLists(data);
  // A list being checked stays in view after its last point is marked (a note may follow), until the tab closes:
  // the lists with points to check when the tab opened, and those that came later.
  const [kept] = useState(() => new Set(lists.filter((l) => pendingIn(l) > 0).map((l) => l.id)));
  const [since] = useState(() => new Date().toISOString());
  const shown = lists.filter(
    (l) => all || pendingIn(l) > 0 || l.id === focus || kept.has(l.id) || l.createdAt >= since,
  );
  return (
    <div className="collab-pane">
      <div className="collab-bar">
        <Checkbox label={t('collab.showChecked')} checked={all} onChange={setAll} />
      </div>
      {shown.length === 0 ? (
        <EmptyState
          icon={<ClipboardCheck size={28} />}
          title={lists.length ? t('collab.allChecked') : t('collab.noChecks')}
          text={t('collab.checksHint')}
        />
      ) : (
        <ul className="collab-list">
          {shown.map((l) => (
            <CheckCard key={l.id} project={project} data={data} list={l} focused={focus === l.id} />
          ))}
        </ul>
      )}
    </div>
  );
}

function CheckCard({
  project,
  data,
  list,
  focused,
}: {
  project: OpenProject;
  data: ProjectData;
  list: CheckList;
  focused: boolean;
}) {
  const { store, readOnly } = project;
  const ref = useFocus(list.id, focused ? list.id : null);
  const done = list.items.length - pendingIn(list);
  const broken = list.items.filter((x) => x.status === 'broken').length;
  const task = list.task ? findTask(data, list.task) : null;
  return (
    <li className={['collab-card', focused && 'is-focused'].filter(Boolean).join(' ')} ref={ref}>
      <article aria-label={list.title}>
        <header className="collab-head">
          <h3>{list.title || t('story.untitled')}</h3>
          <span className="muted small">
            {t('collab.checkedOf', { done, total: list.items.length })}
            {broken > 0 && ` · ${t('collab.brokenCount', { count: broken })}`}
            {' · '}
            {t('collab.made', { who: list.createdBy || '—', date: date(list.createdAt) })}
            {list.session && ` · ${list.session}`}
          </span>
          {!readOnly && (
            <IconButton
              size="sm"
              label={t('collab.deleteChecks')}
              icon={<Trash size={14} />}
              onClick={() => store.dispatch(t('collab.step.deleteChecks'), (d) => deleteCheckList(d, list.id))}
            />
          )}
        </header>
        {task && !task.trashed && (
          <p className="small">
            {t('collab.forTask')}{' '}
            <button type="button" className="entity-link" onClick={() => openTask(task.task.id)}>
              {task.task.title || t('story.untitled')}
            </button>
          </p>
        )}
        <ol className="collab-points">
          {list.items.map((item) => (
            <Point key={item.id} project={project} list={list.id} item={item} />
          ))}
        </ol>
      </article>
    </li>
  );
}

/** A point to check: the answers to pick from, a note, and a cross in the corner to skip it. */
function Point({ project, list, item }: { project: OpenProject; list: string; item: CheckPoint }) {
  const { store, readOnly } = project;
  const mark = (patch: Parameters<typeof setCheckPoint>[3]) =>
    store.dispatch(t('collab.step.check'), (d) => setCheckPoint(d, list, item.id, patch));
  const own = item.options ?? [];
  const skipped = item.status === 'skipped';
  const answers = own.length
    ? own.map((o) => {
        const picked = item.status !== 'pending' && item.answer === o.id;
        return {
          key: o.id,
          text: o.text,
          look: o.means ?? 'answered',
          picked,
          pick: () => mark({ answer: picked ? null : o.id }),
        };
      })
    : BASE_ANSWERS.map(({ status, text }) => {
        const picked = item.status === status;
        return {
          key: status,
          text: t(text),
          look: status,
          picked,
          pick: () => mark({ status: picked ? 'pending' : status }),
        };
      });
  return (
    <li className={['collab-point', `is-${item.status}`, own.length && 'has-options'].filter(Boolean).join(' ')}>
      <span className="collab-point-text">{item.text}</span>
      {!readOnly && (
        <span className="collab-point-skip">
          <IconButton
            size="sm"
            label={skipped ? t('collab.unskip') : t('collab.skip')}
            icon={skipped ? <RotateCcw size={14} /> : <X size={14} />}
            onClick={() => mark({ status: skipped ? 'pending' : 'skipped' })}
          />
        </span>
      )}
      {!skipped && (
        <div className="collab-point-buttons" role="group" aria-label={item.text}>
          {answers.map((a) => (
            <button
              key={a.key}
              type="button"
              className={`chip collab-status-${a.look}`}
              aria-pressed={a.picked}
              disabled={readOnly}
              onClick={a.pick}
            >
              {a.text}
            </button>
          ))}
          {item.at && <span className="muted small">{date(item.at)}</span>}
        </div>
      )}
      {(!skipped || item.note) && (
        <input
          className="input collab-point-note"
          value={item.note}
          placeholder={t('collab.note')}
          aria-label={t('collab.noteFor', { text: item.text })}
          disabled={readOnly}
          onChange={(e) =>
            store.dispatch(t('collab.step.note'), (d) => setCheckPoint(d, list, item.id, { note: e.target.value }), {
              mergeKey: `check-note:${list}:${item.id}`,
            })
          }
        />
      )}
    </li>
  );
}
