import { describe, expect, it } from 'vitest';
import { Autosaver } from '../core/project/autosave';
import { newProject } from '../core/project/create';
import type { ProjectData } from '../core/project/types';
import { Store } from '../core/store';
import { setPlatform } from '../platform';
import { MemoryPlatform } from '../platform/memory';
import { ProjectLock } from './lock';

describe('the lock of the open project (1.0)', () => {
  it('says the project is open and whether it has unsaved changes, and goes on close', async () => {
    const memory = new MemoryPlatform(false);
    setPlatform(memory);
    await memory.createProject('/p', [{ path: 'project.json', text: '{}' }]);
    let release: (() => void) | null = null;
    const store = new Store<ProjectData>(newProject({ name: 'P', appVersion: '1.0.0' }));
    const saver = new Autosaver(store, {
      write: () => new Promise<void>((r) => (release = r)),
      delayMs: () => 0,
      existingFiles: [],
    });
    const lock = new ProjectLock('/p', saver);
    const read = async () => {
      const text = await memory.readProjectFile('/p', '.herplan/lock');
      return text ? (JSON.parse(text) as { app: string; unsaved: boolean; watching: boolean }) : null;
    };
    await expect.poll(read).toMatchObject({ app: 'HErPlan web', unsaved: false, watching: false });
    store.dispatch('edit', (d) => {
      d.meta.name = 'Другое';
    });
    await expect.poll(async () => (await read())?.unsaved).toBe(true);
    await expect.poll(() => release).not.toBeNull();
    release!();
    await expect.poll(async () => (await read())?.unsaved).toBe(false);
    lock.setWatching(true);
    await expect.poll(async () => (await read())?.watching).toBe(true);
    await lock.release();
    expect(await read()).toBeNull();
    saver.dispose();
  });
});
