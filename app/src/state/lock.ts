// The lock of the open project (1.0, spec "ИИ-агенты" 3.3): ".herplan/lock" says to agents and scripts that
// HErPlan has the project open, whether it has unsaved changes and whether it takes in outside changes. It is
// rewritten only when one of those changes, and removed when the project closes (the program removes the locks
// it still holds on exit too).

import type { Autosaver } from '../core/project/autosave';
import { platform } from '../platform';

export class ProjectLock {
  private unsaved = false;
  private watching = false;
  private chain: Promise<void> = Promise.resolve();
  private stop: () => void = () => undefined;
  private closed = false;

  constructor(
    private readonly dir: string,
    saver: Autosaver,
  ) {
    this.write();
    this.stop = saver.state.subscribe(() => {
      const unsaved = saver.state.get().status !== 'saved';
      if (unsaved !== this.unsaved) {
        this.unsaved = unsaved;
        this.write();
      }
    });
  }

  /** The program now takes in (or no longer takes in) changes made to the files from outside. */
  setWatching(watching: boolean): void {
    if (watching === this.watching) return;
    this.watching = watching;
    this.write();
  }

  private write(): void {
    const state = { unsaved: this.unsaved, watching: this.watching };
    this.chain = this.chain
      .then(() => (this.closed ? undefined : platform().lockProject(this.dir, state)))
      .catch((e) => console.error('lock not written', e));
  }

  /** Removes the lock (after the last save). */
  async release(): Promise<void> {
    this.stop();
    this.closed = true;
    await this.chain;
    await platform()
      .unlockProject(this.dir)
      .catch((e) => console.error('lock not removed', e));
  }
}
