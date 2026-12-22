// Zips of HErPlan before 1.0 move into the snapshot store (docs/format/project-v1.md, "Резервные копии"). There
// may be dozens of them with every picture inside, which takes minutes, so they move while the project is open,
// one at a time (1.0.1): before that a project with many copies did not open until all of them were moved.

import { platform } from '../platform';

/** Between two zips, so that saves and the rest of the work with the project go first. */
const PAUSE_MS = 300;

export class OldBackups {
  private stopped = false;

  constructor(
    private readonly dir: string,
    private readonly pauseMs = PAUSE_MS,
  ) {}

  /** Moves the zips, oldest first. One that cannot be read stays where it is. Returns how many were moved. */
  async start(): Promise<number> {
    let moved = 0;
    const zips = await platform().legacyBackups(this.dir);
    for (const zip of zips.reverse()) {
      await new Promise((resolve) => setTimeout(resolve, this.pauseMs));
      if (this.stopped) break;
      try {
        await platform().migrateBackup(this.dir, zip.kind, zip.name);
        moved++;
      } catch (e) {
        console.error(`the old copy ${zip.name} was not moved`, e);
      }
    }
    return moved;
  }

  /** The project closes: the rest moves the next time it is open. */
  stop(): void {
    this.stopped = true;
  }
}
