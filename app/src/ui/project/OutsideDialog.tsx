// Changes made from outside (1.0, spec "ИИ-агенты", 4.2–4.3): the list of files changed by other programs with
// their difference, accepting and rolling back; and the choice for a file changed on both sides.

import { FileDiff, FolderSync } from 'lucide-react';
import { useState } from 'react';
import { atom } from '../../core/atom';
import { lineDiff, type DiffLine } from '../../core/project/outside';
import { useAtom } from '../../core/useStore';
import { formatDate, t, type MessageKey } from '../../i18n';
import type { OpenProject } from '../../state/project';
import type { Conflict, SeenEntry } from '../../state/outside';
import { Button, Dialog, EmptyState, toast } from '../components';
import { errorText } from '../errors';

const EMPTY: Record<string, SeenEntry> = {};
const NO_CONFLICTS: Conflict[] = [];
const quiet = atom<Record<string, SeenEntry>>(EMPTY);
const none = atom<Conflict[]>(NO_CONFLICTS);

const fileName = (path: string) => path.split('/').pop() ?? path;

const KINDS: Record<SeenEntry['kind'], MessageKey> = {
  created: 'outside.kind.created',
  modified: 'outside.kind.modified',
  deleted: 'outside.kind.deleted',
};

/** Files changed outside and not yet looked at, by path. */
export function useOutsideMarks(project: OpenProject): Record<string, SeenEntry> {
  return useAtom(project.outside?.seen ?? quiet);
}

/** The header button: shown while files changed outside wait to be looked at. */
export function OutsideButton({ project }: { project: OpenProject }) {
  const marks = useOutsideMarks(project);
  const [open, setOpen] = useState(false);
  const count = Object.keys(marks).length;
  return (
    <>
      {count > 0 && (
        <Button size="sm" variant="ghost" icon={<FolderSync size={16} />} onClick={() => setOpen(true)}>
          {t('outside.button', { count })}
        </Button>
      )}
      {open && <OutsideDialog project={project} onClose={() => setOpen(false)} />}
      <ConflictDialog project={project} />
    </>
  );
}

function OutsideDialog({ project, onClose }: { project: OpenProject; onClose: () => void }) {
  const marks = useOutsideMarks(project);
  const [diff, setDiff] = useState<{ path: string; lines: DiffLine[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const outside = project.outside;
  const entries = Object.entries(marks).sort(([, a], [, b]) => b.at.localeCompare(a.at));

  const run = async (path: string, work: () => Promise<void>) => {
    setBusy(path);
    try {
      await work();
    } catch (e) {
      toast({ kind: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const showDiff = (path: string) =>
    run(path, async () => {
      const v = await outside?.versions(path);
      if (v) setDiff({ path, lines: lineDiff(v.before, v.after) });
    });

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={t('outside.title')}
      footer={
        <>
          {entries.length > 0 && !project.readOnly && (
            <Button onClick={() => void run('*', async () => outside?.acceptAll())}>{t('outside.acceptAll')}</Button>
          )}
          <Button variant="primary" onClick={onClose}>
            {t('common.close')}
          </Button>
        </>
      }
    >
      <p className="muted small">{t('outside.intro')}</p>
      {entries.length === 0 ? (
        <EmptyState title={t('outside.empty')} text={t('outside.emptyText')} />
      ) : (
        <ul className="backup-list outside-list">
          {entries.map(([path, entry]) => (
            <li key={path} className="backup-row">
              <span className="backup-date">{formatDate(entry.at)}</span>
              <span className="outside-name" title={path}>
                {fileName(path)}{' '}
                <span className="muted small">
                  · {t(KINDS[entry.kind])}
                  {entry.by ? ` · ${t('agent.mark', { author: entry.by })}` : ''}
                </span>
              </span>
              <Button
                size="sm"
                icon={<FileDiff size={14} />}
                disabled={busy !== null}
                onClick={() => void showDiff(path)}
              >
                {t('outside.diff')}
              </Button>
              <Button
                size="sm"
                busy={busy === path}
                disabled={busy !== null}
                onClick={() => void run(path, async () => outside?.accept(path))}
              >
                {t('outside.accept')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null}
                onClick={() =>
                  void run(path, async () => {
                    await outside?.rollback(path);
                    toast({ kind: 'success', text: t('outside.rolledBack', { name: fileName(path) }) });
                  })
                }
              >
                {t('outside.rollback')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {diff && (
        <section className="outside-diff" aria-label={t('outside.diffTitle', { name: fileName(diff.path) })}>
          <h3 className="small">{t('outside.diffTitle', { name: fileName(diff.path) })}</h3>
          <pre>
            {diff.lines.map((l, i) => (
              <div key={i} className={`diff-${l.kind}`}>
                {l.kind === 'added' ? '+ ' : l.kind === 'removed' ? '− ' : '  '}
                {l.text}
              </div>
            ))}
          </pre>
        </section>
      )}
    </Dialog>
  );
}

/** Opens by itself when a file was changed both in HErPlan and outside. */
function ConflictDialog({ project }: { project: OpenProject }) {
  const conflicts = useAtom(project.outside?.conflicts ?? none);
  const first = conflicts[0];
  if (!first) return null;
  const resolve = (choice: 'theirs' | 'mine' | 'merge') => project.outside?.resolve(first.path, choice);
  return (
    <Dialog
      open
      onClose={() => undefined}
      dismissable={false}
      size="sm"
      title={t('conflict.title')}
      footer={
        <>
          <Button onClick={() => resolve('theirs')}>{t('conflict.theirs')}</Button>
          <Button onClick={() => resolve('mine')}>{t('conflict.mine')}</Button>
          <Button variant="primary" disabled={!first.merged} onClick={() => resolve('merge')}>
            {t('conflict.merge')}
          </Button>
        </>
      }
    >
      <p>{t('conflict.text', { name: fileName(first.path) })}</p>
      <p className="muted small">
        {first.theirs === null
          ? t('conflict.deleted')
          : first.merged
            ? first.merged.conflicts
              ? t('conflict.mergeOverlap', { count: first.merged.conflicts })
              : t('conflict.mergeClean')
            : t('conflict.noMerge')}
      </p>
      {conflicts.length > 1 && <p className="muted small">{t('conflict.more', { count: conflicts.length - 1 })}</p>}
    </Dialog>
  );
}
