// Changes made to the open project from outside (1.0, spec "ИИ-агенты", 4.1–4.3). The folder is watched; a
// file that differs from what HErPlan last read or wrote is taken in silently when HErPlan has no unsaved
// change of it, otherwise the owner chooses: the outside version, theirs, or both merged. Every file changed
// outside is marked "changed outside" until the owner accepts it or rolls it back; the version seen before is
// kept in the snapshot store, and the marks are in .herplan/seen.json.

import { atom } from '../core/atom';
import type { Autosaver } from '../core/project/autosave';
import { documentWrite, fileContent } from '../core/project/files';
import { isProjectFile, mergeFile, takeIn, type Merged, type OutsideFile } from '../core/project/outside';
import type { ProjectData } from '../core/project/types';
import type { Store } from '../core/store';
import { t } from '../i18n';
import { platform } from '../platform';
import { tidyProject } from '../story/marks';
import { refitCards } from '../story/ops';
import type { ProjectLock } from './lock';
import { flushEdits } from './pendingEdits';

export const SEEN_FILE = '.herplan/seen.json';

/** A file changed outside and not yet looked at: the hash of the version seen before. */
export interface SeenEntry {
  hash: string;
  at: string;
  kind: 'created' | 'modified' | 'deleted';
  /** The agent that made the change through the connector (1.0, spec "ИИ-агенты" 6.5). */
  by?: string;
}

/** A file changed both in HErPlan (not yet written) and outside. */
export interface Conflict {
  path: string;
  base: string;
  mine: string;
  theirs: string | null;
  merged: Merged | null;
}

const SNAPSHOT_GAP_MS = 120_000;

/** Questions, decisions, lists to check (1.0): talk with agents, not edits of the owner's work — no mark. */
const UNMARKED = /^data\/(questions|decisions|checks)\//;

export function parseSeen(text: string | null): Record<string, SeenEntry> {
  if (!text) return {};
  try {
    const value = JSON.parse(text.replace(/^\uFEFF/, '')) as { files?: Record<string, SeenEntry> };
    return value.files && typeof value.files === 'object' ? value.files : {};
  } catch {
    return {};
  }
}

export class OutsideChanges {
  readonly seen = atom<Record<string, SeenEntry>>({});
  readonly conflicts = atom<Conflict[]>([]);
  private stopWatch: (() => void) | null = null;
  private queue = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private lastSnapshot = 0;
  private stopped = false;

  constructor(
    private readonly dir: string,
    private readonly store: Store<ProjectData>,
    private readonly saver: Autosaver,
    private readonly lock: ProjectLock | null,
  ) {}

  async start(): Promise<void> {
    this.seen.set(
      parseSeen(
        await platform()
          .readProjectFile(this.dir, SEEN_FILE)
          .catch(() => null),
      ),
    );
    const stop = await platform().watchProject(this.dir, (changes) => this.enqueue(changes.map((c) => c.path)));
    if (this.stopped) stop();
    else {
      this.stopWatch = stop;
      this.lock?.setWatching(true);
    }
  }

  stop(): void {
    this.stopped = true;
    this.stopWatch?.();
    this.stopWatch = null;
    this.lock?.setWatching(false);
  }

  /** Resolves once the changes heard so far are handled (tests, closing). */
  settled(): Promise<void> {
    return this.chain;
  }

  private enqueue(paths: string[]): void {
    for (const p of paths) if (isProjectFile(p)) this.queue.add(p);
    if (!this.queue.size) return;
    this.chain = this.chain.then(() => this.process()).catch((e) => console.error('outside change not taken in', e));
  }

  private async process(): Promise<void> {
    const paths = [...this.queue];
    this.queue.clear();
    if (!paths.length || this.stopped) return;
    // Typed text goes into the project first: a document being typed in has an unsaved change.
    flushEdits();
    // A file HErPlan is writing right now is known once the write ends.
    await this.saver.whenIdle();
    const files: OutsideFile[] = [];
    for (const path of paths) {
      const raw = await platform().readProjectFile(this.dir, path);
      const text = raw === null ? null : raw.replace(/^\uFEFF/, '');
      if (text === this.saver.diskText(path)) continue;
      files.push({ path, text });
    }
    if (!files.length) return;
    await this.snapshot();
    await this.remember(files);
    const quiet = files.filter((f) => !this.saver.hasUnsaved(f.path));
    const clashing = files.filter((f) => this.saver.hasUnsaved(f.path));
    if (quiet.length) this.apply(quiet);
    if (clashing.length) {
      const data = this.store.getState();
      const next = clashing.map((f): Conflict => {
        const base = this.saver.diskText(f.path) ?? '';
        const mine = this.mineText(data, f.path) ?? '';
        return {
          path: f.path,
          base,
          mine,
          theirs: f.text,
          merged: f.text === null ? null : mergeFile(f.path, base, mine, f.text),
        };
      });
      this.conflicts.set((list) => [...list.filter((c) => !next.some((n) => n.path === c.path)), ...next]);
    }
  }

  private mineText(data: ProjectData, path: string): string | null {
    const id = this.saver.documentAt(path);
    if (id !== null) return documentWrite(data, id)?.text ?? null;
    return fileContent(data, path);
  }

  /** A snapshot before outside changes are taken in, at most every two minutes. */
  private async snapshot(): Promise<void> {
    const now = Date.now();
    if (now - this.lastSnapshot < SNAPSHOT_GAP_MS) return;
    this.lastSnapshot = now;
    await platform()
      .snapshotIfChanged(this.dir, 'outside')
      .catch((e) => console.error('snapshot before an outside change failed', e));
  }

  /** Files changed outside get their mark; the version seen before is kept. */
  private async remember(files: OutsideFile[]): Promise<void> {
    const seen = { ...this.seen.get() };
    const fresh = files.filter((f) => !(f.path in seen) && !UNMARKED.test(f.path));
    if (!fresh.length) return;
    const before = fresh.map((f) => this.saver.diskText(f.path));
    const hashes = await platform().storeTexts(
      this.dir,
      before.map((b) => b ?? ''),
    );
    const at = new Date().toISOString();
    fresh.forEach((f, i) => {
      seen[f.path] = {
        hash: hashes[i],
        at,
        kind: before[i] === null ? 'created' : f.text === null ? 'deleted' : 'modified',
      };
    });
    await this.writeSeen(seen);
  }

  private async writeSeen(seen: Record<string, SeenEntry>): Promise<void> {
    this.seen.set(seen);
    const text = `${JSON.stringify({ version: 1, files: seen }, null, 2)}\n`;
    await platform().writeProject(this.dir, [{ path: SEEN_FILE, text }], []);
  }

  /** Takes files as they are on disk into the project, without an undo step and without writing them. */
  private apply(files: OutsideFile[]): void {
    const taken = takeIn(this.saver.diskFiles, this.saver.documentFiles, files);
    if (!taken) return;
    const ok = files.filter((f) => !taken.damaged.includes(f.path));
    this.store.dispatch(
      t('outside.step'),
      (d) => {
        taken.recipe(d);
        tidyProject(d);
        refitCards(d);
      },
      { history: false, save: false },
    );
    this.saver.acceptOutside(ok, taken.documents);
  }

  /** The owner's choice for a file changed on both sides. */
  resolve(path: string, choice: 'theirs' | 'mine' | 'merge'): void {
    const conflict = this.conflicts.get().find((c) => c.path === path);
    if (!conflict) return;
    this.conflicts.set((list) => list.filter((c) => c.path !== path));
    const theirs = conflict.theirs;
    if (choice === 'theirs') {
      this.saver.forget(path);
      this.apply([{ path, text: theirs }]);
    } else if (choice === 'mine') {
      // Written over the outside version with the next save; that version is in the snapshot.
      this.saver.noteDisk(path, theirs);
      this.saver.touch(path);
    } else if (conflict.merged) {
      this.apply([{ path, text: conflict.merged.text }]);
      this.saver.noteDisk(path, theirs);
      this.saver.touch(path);
    }
  }

  /** The two versions of a file changed outside: as seen before, and as it is now. */
  async versions(path: string): Promise<{ before: string; after: string } | null> {
    const entry = this.seen.get()[path];
    if (!entry) return null;
    const before = await platform().storedText(this.dir, entry.hash);
    const after = (await platform().readProjectFile(this.dir, path)) ?? '';
    return { before, after: after.replace(/^\uFEFF/, '') };
  }

  /**
   * Files an agent changed through the connector (they are in the project and written already): marked as
   * changed outside, by the agent, with the version seen before kept for the difference and the rollback.
   */
  async byAgent(files: readonly { path: string; before: string | null }[], author: string): Promise<void> {
    const seen = { ...this.seen.get() };
    const fresh = files.filter((f) => !(f.path in seen));
    const hashes = fresh.length
      ? await platform().storeTexts(
          this.dir,
          fresh.map((f) => f.before ?? ''),
        )
      : [];
    const at = new Date().toISOString();
    fresh.forEach((f, i) => {
      seen[f.path] = { hash: hashes[i], at, kind: f.before === null ? 'created' : 'modified', by: author };
    });
    for (const f of files) if (seen[f.path]) seen[f.path] = { ...seen[f.path], by: author };
    await this.writeSeen(seen);
  }

  /** The owner has seen the outside change. */
  async accept(path: string): Promise<void> {
    const seen = { ...this.seen.get() };
    delete seen[path];
    await this.writeSeen(seen);
  }

  async acceptAll(): Promise<void> {
    await this.writeSeen({});
  }

  /** Puts back the version seen before the outside change (a file created outside is deleted). */
  async rollback(path: string): Promise<void> {
    const entry = this.seen.get()[path];
    if (!entry) return;
    flushEdits();
    await this.saver.whenIdle();
    const text = entry.kind === 'created' ? null : await platform().storedText(this.dir, entry.hash);
    await platform().writeProject(this.dir, text === null ? [] : [{ path, text }], text === null ? [path] : []);
    this.saver.forget(path);
    this.apply([{ path, text }]);
    await this.accept(path);
  }
}
