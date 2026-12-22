// "A task for Claude" (1.0) in the interface: copies the phrase and remembers what the object was, so the next
// phrase can say what changed. Kept in .herplan/briefs.json (the texts — in the snapshot store); a cache: when
// it is gone, the next phrase is "for the first time".

import { briefKey, briefText, type BriefSubject } from '../../collab/brief';
import { formatDate, t } from '../../i18n';
import { platform } from '../../platform';
import type { OpenProject } from '../../state/project';
import { toast } from '../components';

export const BRIEFS_FILE = '.herplan/briefs.json';

type Briefs = Record<string, { at: string; hash: string }>;

async function readBriefs(dir: string): Promise<Briefs> {
  try {
    const raw = JSON.parse((await platform().readProjectFile(dir, BRIEFS_FILE)) ?? '{}') as { briefs?: unknown };
    return raw.briefs && typeof raw.briefs === 'object' ? (raw.briefs as Briefs) : {};
  } catch {
    return {};
  }
}

/** Copies the phrase about an object; says so in a toast (or shows the phrase when the clipboard is closed). */
export async function copyBrief(project: OpenProject, subject: BriefSubject): Promise<void> {
  const p = platform();
  const { dir } = project;
  const briefs = await readBriefs(dir);
  const key = briefKey(subject);
  const prev = briefs[key];
  let last: { text: string; at: string } | null = null;
  if (prev?.hash)
    last = await p.storedText(dir, prev.hash).then(
      (text) => ({ text, at: prev.at }),
      () => null,
    );
  const brief = briefText(project.store.getState(), subject, last, (at) => formatDate(Date.parse(at)));
  if (!brief) return;
  await navigator.clipboard.writeText(brief.text).then(
    () => toast({ kind: 'success', text: t('task.copied', { text: brief.text }) }),
    () => toast({ kind: 'info', text: brief.text }),
  );
  if (brief.keep === null || project.readOnly) return;
  try {
    const [hash] = await p.storeTexts(dir, [brief.keep]);
    const next = { ...(await readBriefs(dir)), [key]: { at: new Date().toISOString(), hash } };
    await p.writeProject(
      dir,
      [{ path: BRIEFS_FILE, text: `${JSON.stringify({ version: 1, briefs: next }, null, 2)}\n` }],
      [],
    );
  } catch {
    // Only "what changed" of the next phrase is lost.
  }
}
