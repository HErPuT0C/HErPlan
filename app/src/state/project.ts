// The open project: data store, autosave, automatic copies, and the recent-projects list.

import { flushEdits } from './pendingEdits';
import { atom } from '../core/atom';
import { Autosaver } from '../core/project/autosave';
import { BackupScheduler } from '../core/project/backups';
import { COLLECTIONS } from '../core/project/files';
import { loadProject, type LoadIssue } from '../core/project/load';
import { applyMigrations, planMigrations, readFormatVersion } from '../core/project/migrate';
import { MIGRATIONS_FILE, readMigrations, tidyDocumentTexts } from '../core/project/tidyDocs';
import { FORMAT_VERSION, type ProjectData } from '../core/project/types';
import { Store } from '../core/store';
import { t } from '../i18n';
import { tidyProject } from '../story/marks';
import { refitCards } from '../story/ops';
import '../story/kinds';
import { applyStamps, editStamps } from '../story/transfer';
import { platform, isPlatformError, type PlatformError, type ProjectSnapshot } from '../platform';
import { settings, updateSettings, withRecent } from './settings';
import { ProjectLock } from './lock';
import { OutsideChanges } from './outside';
import { AgentFiles } from './agentFiles';
import { OldBackups } from './oldBackups';

export interface OpenProject {
  dir: string;
  store: Store<ProjectData>;
  /** Null when the project is read-only (made by a newer HErPlan). */
  saver: Autosaver | null;
  backups: BackupScheduler | null;
  readOnly: boolean;
  issues: LoadIssue[];
  /** ".herplan/lock" while the project is open (1.0); null when read-only. */
  lock: ProjectLock | null;
  /** Changes made to the files from outside (1.0); null when read-only. */
  outside: OutsideChanges | null;
  /** AGENTS.md, .herplan/FORMAT.md, the schemas and .herplan/index.json (1.0); null when read-only. */
  agents: AgentFiles | null;
  /** Moves the zips of versions before 1.0 into the snapshot store (1.0.1); null when read-only. */
  oldBackups: OldBackups | null;
}

export type OpenFailure =
  | { kind: 'platform'; error: PlatformError }
  /** Something in the project HErPlan did not expect (1.0.1): `reason` is the technical detail. */
  | { kind: 'unexpected'; reason: string }
  /** Another project was opened meanwhile (1.0.1): nothing to tell. */
  | { kind: 'superseded' }
  | { kind: 'project-json-damaged' | 'not-herplan'; issues: LoadIssue[] }
  | { kind: 'no-migration'; from: number };

export type OpenResult = { ok: true; project: OpenProject } | { ok: false; dir: string; failure: OpenFailure };

export const currentProject = atom<OpenProject | null>(null);

/** What takes time while a project opens: its files, the copy made first, the documents rewritten once. */
export type OpenStep = 'read' | 'copy' | 'tidy';

/** The project being opened and what is done now (1.0.1), for the start screen; null: none. */
export const openingProject = atom<{ dir: string; step: OpenStep } | null>(null);

/** Counts the projects asked for: the last one opens, an earlier one still being read gives way (1.0.1). */
let asked = 0;

/** Thrown by `openOrThrow` when another project was opened meanwhile. */
export class OpenSuperseded extends Error {}

/**
 * Opens a project, closing the open one. Any problem comes back as a failure to show, whatever went wrong. While
 * a project is still opening another one can be asked for: that one opens, and this call ends as superseded.
 */
export async function openProject(dir: string): Promise<OpenResult> {
  const turn = ++asked;
  const superseded = () => turn !== asked;
  const step = (name: OpenStep) => {
    if (!superseded()) openingProject.set({ dir, step: name });
  };
  try {
    return await open(dir, step, superseded);
  } catch (e) {
    if (superseded()) return { ok: false, dir, failure: { kind: 'superseded' } };
    if (isPlatformError(e)) return { ok: false, dir, failure: { kind: 'platform', error: e } };
    console.error('the project was not opened', e);
    return { ok: false, dir, failure: { kind: 'unexpected', reason: e instanceof Error ? e.message : String(e) } };
  } finally {
    if (!superseded()) openingProject.set(null);
  }
}

async function open(dir: string, step: (name: OpenStep) => void, superseded: () => boolean): Promise<OpenResult> {
  const gaveWay: OpenResult = { ok: false, dir, failure: { kind: 'superseded' } };
  await closeProject();
  if (superseded()) return gaveWay;
  step('read');
  let snapshot = await platform().readProject(dir);
  if (superseded()) return gaveWay;
  const version = readFormatVersion(snapshot);
  const writable = version === null || version <= FORMAT_VERSION;
  // 1.0: what changed while HErPlan was closed (agents, git, a text editor) gets into a snapshot before
  // anything else happens.
  if (writable) {
    step('copy');
    await platform()
      .snapshotIfChanged(dir, 'start')
      .catch((e) => console.error('start snapshot failed', e));
    if (superseded()) return gaveWay;
  }
  if (version !== null && version < FORMAT_VERSION) {
    const plan = planMigrations(version);
    if (!plan) return { ok: false, dir, failure: { kind: 'no-migration', from: version } };
    // A labelled version first, so the project can go back if the migration goes wrong.
    await platform().createBackup(dir, 'manual', t('migration.backupLabel', { version: FORMAT_VERSION }));
    const { writes, deletes } = applyMigrations(snapshot, plan);
    await platform().writeProject(dir, writes, deletes);
    snapshot = await platform().readProject(dir);
    if (superseded()) return gaveWay;
  }
  if (writable) {
    step('tidy');
    // The documents read as well without it: when it fails, the project opens and it is tried the next time.
    // Some may have been written by then, so the files are read again.
    const tidied = await tidyEscapesOnce(dir, snapshot, superseded).catch((e) => {
      console.error('documents were not tidied', e);
      return true;
    });
    if (superseded()) return gaveWay;
    if (tidied) snapshot = await platform().readProject(dir);
    if (superseded()) return gaveWay;
  }
  // From here to the end nothing is waited for: the project is open, or it is not.
  const result = loadProject(snapshot);
  if (!result.ok) return { ok: false, dir, failure: { kind: result.reason, issues: result.issues } };

  const store = new Store<ProjectData>(result.data);
  const existingFiles = Object.entries(COLLECTIONS).flatMap(([key, folder]) =>
    Object.keys(result.data[key as keyof typeof COLLECTIONS]).map((id) => `${folder}/${id}.json`),
  );
  const saver = result.readOnly
    ? null
    : new Autosaver(store, {
        write: (writes, deletes) => platform().writeProject(dir, writes, deletes),
        delayMs: () => settings.get().autosaveSeconds * 1000,
        existingFiles,
        documentPaths: result.documentPaths,
        beforeFlush: flushEdits,
        diskTexts: snapshot.files.map((f) => [f.path, f.text] as [string, string]),
      });
  const backups =
    saver &&
    new BackupScheduler(store, {
      flush: () => saver.flush(),
      create: (reason) => platform().createBackup(dir, 'auto', null, reason),
      prune: (keep) => platform().pruneBackups(dir, keep),
      isActive: () => document.visibilityState === 'visible',
      onError: (e) => console.error('automatic backup failed', e),
    });

  if (!result.readOnly) {
    // 0.8.1: empty marks of the game go, cues at the start of a line move into its fields. Not an undo step,
    // and before the edit times are kept: tidying is not an edit of the conversation.
    // 0.8.5: cards of dialogues and choices as tall as their lines wrap.
    // 1.0: shown tidied, written only with a real edit of the object (opening a project changes no file).
    try {
      store.dispatch(
        'tidy',
        (d) => {
          tidyProject(d as ProjectData);
          refitCards(d as ProjectData);
        },
        { history: false, save: false },
      );
    } catch (e) {
      // Looks only: a node nobody expected must not keep the whole project from opening (1.0.1).
      console.error('the graphs were not tidied', e);
    }
    stampEdits(store);
  }

  const lock = saver && new ProjectLock(dir, saver);
  const outside = saver && new OutsideChanges(dir, store, saver, lock);
  void outside?.start().catch((e) => console.error('the folder is not watched', e));
  const agents = saver && new AgentFiles(dir, store, outside);
  void agents?.start().catch((e) => console.error('the files for agents were not written', e));
  const oldBackups = saver && new OldBackups(dir);
  void oldBackups?.start().catch((e) => console.error('old copies were not moved', e));
  const project: OpenProject = {
    dir,
    store,
    saver,
    backups,
    readOnly: result.readOnly,
    issues: result.issues,
    lock,
    outside,
    agents,
    oldBackups,
  };
  rememberRecent(project);
  currentProject.set(project);
  return { ok: true, project };
}

/** The one-time cleanup of needless escapes in documents (core/project/tidyDocs.ts); true if files changed. */
async function tidyEscapesOnce(dir: string, snapshot: ProjectSnapshot, cancelled: () => boolean): Promise<boolean> {
  const done = readMigrations(
    await platform()
      .readProjectFile(dir, MIGRATIONS_FILE)
      .catch(() => null),
  );
  if (done.escapes) return false;
  const writes = await tidyDocumentTexts(snapshot.files, cancelled);
  if (!writes) return false;
  if (writes.length) await platform().snapshotIfChanged(dir, 'migration');
  const mark = {
    path: MIGRATIONS_FILE,
    text: `${JSON.stringify({ ...done, escapes: new Date().toISOString() }, null, 2)}\n`,
  };
  await platform().writeProject(dir, [...writes, mark], []);
  return writes.length > 0;
}

/**
 * Conversations that have a name in the game keep the time of their last edit, to tell what changed since
 * they were carried over (story/transfer.ts). The stamps follow every change and are not undo steps.
 */
function stampEdits(store: Store<ProjectData>): void {
  let prev = store.getState();
  let busy = false;
  store.onChange(() => {
    if (busy) return;
    const next = store.getState();
    const stamps = editStamps(prev, next);
    if (stamps.length) {
      busy = true;
      try {
        const now = new Date().toISOString();
        store.dispatch('stamp', (d) => applyStamps(d as ProjectData, stamps, now), { history: false });
      } finally {
        busy = false;
      }
    }
    prev = store.getState();
  });
}

/** Opens a project that was just created, imported or restored; any failure is thrown as an error to show. */
export async function openOrThrow(dir: string): Promise<OpenProject> {
  const result = await openProject(dir);
  if (result.ok) return result.project;
  const { failure } = result;
  if (failure.kind === 'superseded') throw new OpenSuperseded();
  if (failure.kind === 'unexpected') throw new Error(failure.reason);
  throw failure.kind === 'platform' ? failure.error : new Error(failure.kind);
}

export function rememberRecent(project: OpenProject): void {
  const { meta } = project.store.getState();
  updateSettings((s) =>
    withRecent(s, {
      path: project.dir,
      name: meta.name,
      id: meta.id,
      cover: meta.cover,
      openedAt: new Date().toISOString(),
    }),
  );
}

/**
 * Saves everything, makes the closing copy if anything changed, and returns to the start screen.
 * If saving fails (disk full, no access) the project stays open and the error is thrown, unless `discard`
 * is set: then unsaved changes are dropped on purpose. A failed closing copy does not block closing.
 */
export async function closeProject({ discard = false } = {}): Promise<void> {
  const project = currentProject.get();
  if (!project) return;
  project.outside?.stop();
  project.oldBackups?.stop();
  if (discard) await project.agents?.stop(false);
  else {
    await project.saver?.flush();
    await project.agents?.stop().catch((e) => console.error('the index was not written', e));
    await project.backups?.backupIfChanged().catch((e) => console.error('closing backup failed', e));
  }
  project.backups?.dispose();
  project.saver?.dispose();
  await project.lock?.release();
  currentProject.set(null);
}
