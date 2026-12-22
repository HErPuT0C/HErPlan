import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newProject } from '../core/project/create';
import { allFiles } from '../core/project/files';
import type { ProjectData } from '../core/project/types';
import { setPlatform, type BackupInfo, type BackupKind, type ProjectSnapshot } from '../platform';
import { MemoryPlatform } from '../platform/memory';
import { OldBackups } from './oldBackups';
import { closeProject, currentProject, openingProject, openOrThrow, openProject, OpenSuperseded } from './project';

/** A platform where work on some projects takes as long as the test wants. */
class SlowPlatform extends MemoryPlatform {
  held = new Map<string, Promise<void>>();
  release = new Map<string, () => void>();
  zips: BackupInfo[] = [];
  moved: string[] = [];
  damaged = new Set<string>();
  copyFails = false;

  hold(dir: string) {
    this.held.set(dir, new Promise((resolve) => this.release.set(dir, resolve)));
  }

  override async readProject(dir: string): Promise<ProjectSnapshot> {
    await this.held.get(dir);
    return super.readProject(dir);
  }

  override async snapshotIfChanged(dir: string, reason: string) {
    if (this.copyFails) throw { code: 'io', message: 'a file is held by another program', path: null };
    return super.snapshotIfChanged(dir, reason);
  }

  override async legacyBackups() {
    return [...this.zips];
  }

  override async migrateBackup(_dir: string, _kind: BackupKind, name: string): Promise<BackupInfo> {
    if (this.damaged.has(name)) throw { code: 'bad-archive', message: 'damaged', path: null };
    this.moved.push(name);
    return this.zips.find((z) => z.name === name)!;
  }
}

const zip = (name: string): BackupInfo => ({ kind: 'auto', name, createdAt: '', size: 1, label: null });

let p: SlowPlatform;

async function project(dir: string, change: (d: ProjectData) => void = () => undefined) {
  const data = newProject({ name: dir.slice(1), appVersion: '1.0.1' });
  change(data);
  await p.createProject(dir, allFiles(data));
}

describe('opening a project', () => {
  beforeEach(async () => {
    p = new SlowPlatform(false);
    setPlatform(p);
    await project('/slow');
    await project('/good');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    p.release.forEach((r) => r());
    await closeProject({ discard: true });
  });

  it('another project opens while the first is still opening, and stays open', async () => {
    p.hold('/slow');
    const slow = openProject('/slow');
    await expect.poll(() => openingProject.get()).toEqual({ dir: '/slow', step: 'read' });
    expect(await openProject('/good')).toMatchObject({ ok: true });
    expect(currentProject.get()?.dir).toBe('/good');
    expect(openingProject.get()).toBeNull();
    // The first one is read at last: it does not take the place of the project being worked on.
    p.release.get('/slow')!();
    expect(await slow).toMatchObject({ ok: false, failure: { kind: 'superseded' } });
    expect(currentProject.get()?.dir).toBe('/good');
    expect(openingProject.get()).toBeNull();
  });

  it('a project given up can be asked for again', async () => {
    p.hold('/slow');
    const first = openOrThrow('/slow');
    const second = openProject('/slow');
    p.release.get('/slow')!();
    await expect(first).rejects.toBeInstanceOf(OpenSuperseded);
    expect(await second).toMatchObject({ ok: true });
    expect(currentProject.get()?.dir).toBe('/slow');
  });

  it('says what went wrong instead of doing nothing, and other projects still open', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const read = p.readProject.bind(p);
    p.readProject = async (dir) => {
      if (dir === '/slow') throw new TypeError('x is undefined');
      return read(dir);
    };
    expect(await openProject('/slow')).toEqual({
      ok: false,
      dir: '/slow',
      failure: { kind: 'unexpected', reason: 'x is undefined' },
    });
    expect(log).toHaveBeenCalled();
    expect(openingProject.get()).toBeNull();
    expect(await openProject('/good')).toMatchObject({ ok: true });
  });

  it('opens a project whose story holds lines nobody expected', async () => {
    await project('/odd', (d) => {
      const node = { x: 0, y: 0, w: 240, h: 120, title: '' };
      d.graphs.g = {
        id: 'g',
        kind: 'story',
        name: 'G',
        nodes: [
          { ...node, id: 'a', kind: 'dialogue', lines: [null, { id: 'l1', text: 5 }, { id: 'l2' }] },
          { ...node, id: 'b', kind: 'dialogue', lines: 'x', marks: [null, 5, { id: 'm', device: 'style' }] },
          { ...node, id: 'c', kind: 'choice', options: { a: 1 }, marks: {} },
        ],
        edges: [],
        groups: [],
      };
    });
    const result = await openProject('/odd');
    expect(result).toMatchObject({ ok: true });
    const nodes = currentProject.get()!.store.getState().graphs.g.nodes as { lines?: unknown }[];
    expect(nodes[0].lines).toEqual([
      { id: 'l1', text: '5' },
      { id: 'l2', text: '' },
    ]);
  });

  it('opens when the copy cannot be made, and leaves the documents alone', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const text = '---\nherplan-id: d1\n---\nПредмет rm\\_kel\\_1 и \\[есть\\].\n';
    await p.writeProject('/good', [{ path: 'documents/А.md', text }], []);
    p.copyFails = true;
    expect(await openProject('/good')).toMatchObject({ ok: true });
    expect(await p.readProjectFile('/good', 'documents/А.md')).toBe(text);
    await closeProject();
    // The next time there is a copy, and the escapes go.
    p.copyFails = false;
    expect(await openProject('/good')).toMatchObject({ ok: true });
    expect(await p.readProjectFile('/good', 'documents/А.md')).toContain('Предмет rm_kel_1 и [есть].');
  });

  it('does not wait for the copies of versions before 1.0', async () => {
    p.zips = [zip('2'), zip('1')];
    expect(await openProject('/good')).toMatchObject({ ok: true });
    expect(p.moved).toEqual([]);
    await expect.poll(() => p.moved, { timeout: 3000 }).toEqual(['1', '2']);
  });
});

describe('the copies of versions before 1.0', () => {
  beforeEach(() => {
    p = new SlowPlatform(false);
    setPlatform(p);
    p.zips = [zip('3'), zip('2'), zip('1')];
  });

  it('move oldest first; a damaged one does not stop the others', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    p.damaged.add('2');
    expect(await new OldBackups('/p', 0).start()).toBe(2);
    expect(p.moved).toEqual(['1', '3']);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('stop moving when the project closes', async () => {
    const old = new OldBackups('/p', 0);
    const migrate = p.migrateBackup.bind(p);
    p.migrateBackup = (...args) => {
      old.stop();
      return migrate(...args);
    };
    expect(await old.start()).toBe(1);
    expect(p.moved).toEqual(['1']);
  });
});
