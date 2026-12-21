// Keeps the files for agents of the open project (1.0, spec "ИИ-агенты" 5.1, 5.2): AGENTS.md, .herplan/FORMAT.md
// and .herplan/schema/ when the project opens; .herplan/index.json whenever the project changes (an edit, a
// change from outside), a few seconds after the last one. A file is written only when its content differs.

import { agentFiles, agentFilesToWrite } from '../agents/format';
import { buildIndex, INDEX_FILE, indexText, sameIndex } from '../agents/projectIndex';
import type { ProjectData } from '../core/project/types';
import type { Store } from '../core/store';
import { platform } from '../platform';
import type { OutsideChanges } from './outside';

const INDEX_DELAY_MS = 2500;

export class AgentFiles {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stops: (() => void)[] = [];
  private written: string | null = null;
  private chain: Promise<void> = Promise.resolve();
  private app = 'HErPlan';
  private stopped = false;

  constructor(
    private readonly dir: string,
    private readonly store: Store<ProjectData>,
    private readonly outside: OutsideChanges | null,
  ) {}

  async start(): Promise<void> {
    this.app = `HErPlan ${await platform().appVersion()}`;
    const p = platform();
    const wanted = agentFiles(this.store.getState().meta.name, this.app);
    const current = new Map<string, string | null>();
    for (const f of wanted) current.set(f.path, await p.readProjectFile(this.dir, f.path).catch(() => null));
    this.written = await p.readProjectFile(this.dir, INDEX_FILE).catch(() => null);
    if (this.stopped) return;
    const writes = agentFilesToWrite(wanted, (path) => current.get(path) ?? null);
    if (writes.length) await p.writeProject(this.dir, writes, []);
    this.stops.push(this.store.subscribe(() => this.schedule()));
    if (this.outside) this.stops.push(this.outside.seen.subscribe(() => this.schedule()));
    await this.rebuild();
  }

  /** The index again, written now (closing the project) if a change waits and `write`. */
  async stop(write = true): Promise<void> {
    this.stopped = true;
    this.stops.forEach((f) => f());
    this.stops = [];
    const waiting = this.timer !== null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (waiting && write) await this.write();
    await this.chain;
  }

  private schedule(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.rebuild();
    }, INDEX_DELAY_MS);
  }

  /** Rebuilds the index (one at a time). */
  rebuild(): Promise<void> {
    this.chain = this.chain.then(() => this.write()).catch((e) => console.error('the index was not written', e));
    return this.chain;
  }

  private async write(): Promise<void> {
    const p = platform();
    const assets = (await p.listAssets(this.dir).catch(() => []))
      .filter((a) => a.kind === 'file')
      .map((a) => ({ path: a.path, size: a.size }));
    const outside = Object.entries(this.outside?.seen.get() ?? {}).map(([path, e]) => ({
      path,
      change: e.kind,
      at: e.at,
      ...(e.by ? { by: e.by } : {}),
    }));
    const text = indexText(
      buildIndex(this.store.getState(), { app: this.app, now: new Date().toISOString(), assets, outside }),
    );
    if (this.written !== null && sameIndex(this.written, text)) return;
    await p.writeProject(this.dir, [{ path: INDEX_FILE, text }], []);
    this.written = text;
  }
}
