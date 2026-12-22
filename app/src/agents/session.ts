// One call of an agent's tool on an open project (a Store and its Autosaver): the console program when HErPlan
// is closed, HErPlan itself when the connector passes a call on. The change is saved at once, and the files it
// touched are marked as changed by the agent with what they held before (spec "ИИ-агенты" 4.3, 6.5).

import { runTool, ToolError, type ToolContext, type Touched } from './tools';
import type { OutsideMark } from './projectIndex';
import type { Autosaver } from '../core/project/autosave';
import { COLLECTIONS, documentWrite } from '../core/project/files';
import type { ProjectData } from '../core/project/types';
import type { Store } from '../core/store';

export interface AgentProject {
  store: Store<ProjectData>;
  saver: Autosaver;
  app: string;
  /** In HErPlan the change is a step the owner can undo. */
  history: boolean;
  label(author: string): string;
  assets(): { path: string; size: number }[];
  outside(): OutsideMark[];
  check(scope: string | null): unknown;
  /** Files the agent changed, with their text before (null: created). */
  mark(files: { path: string; before: string | null }[], author: string): Promise<void>;
}

export type ToolReply =
  { ok: true; result: unknown } | { ok: false; error: { code: string; message: string; [key: string]: unknown } };

const FOLDER = {
  graph: 'graphs',
  board: 'boards',
  question: 'questions',
  decision: 'decisions',
  checks: 'checks',
} as const satisfies Record<Exclude<Touched['kind'], 'document'>, keyof typeof COLLECTIONS>;

export async function callTool(p: AgentProject, name: string, args: unknown): Promise<ToolReply> {
  try {
    const docsBefore = new Map(p.saver.documentFiles);
    const ctx: ToolContext = {
      data: () => p.store.getState(),
      change: (author, recipe) =>
        p.store.dispatch(p.label(author), (d) => recipe(d as ProjectData), { history: p.history }),
      assets: () => p.assets(),
      outside: () => p.outside(),
      app: p.app,
      now: () => new Date().toISOString(),
      check: (scope) => p.check(scope),
    };
    const out = runTool(ctx, name, args);
    if (out.touched.length) {
      const data = p.store.getState();
      const files = out.touched.map((x) => {
        if (x.kind === 'document') {
          const old = docsBefore.get(x.id) ?? null;
          const path = documentWrite(data, x.id)?.path ?? old ?? '';
          return { path, before: old ? p.saver.diskText(old) : null };
        }
        const path = `${COLLECTIONS[FOLDER[x.kind]]}/${x.id}.json`;
        return { path, before: p.saver.diskText(path) };
      });
      await p.saver.flush();
      // Questions, decisions and lists of what to check are the agent's own way to talk to the owner: they
      // show in their tabs and are not marked as changed outside.
      await p.mark(
        files.filter((f, i) => f.path && ['document', 'graph', 'board'].includes(out.touched[i].kind)),
        out.author ?? 'agent',
      );
    }
    return { ok: true, result: out.result };
  } catch (e) {
    if (e instanceof ToolError) return { ok: false, error: { ...e.details, code: e.code, message: e.message } };
    const message =
      e instanceof Error ? e.message : typeof e === 'object' && e && 'message' in e ? String(e.message) : String(e);
    return { ok: false, error: { code: 'failed', message } };
  }
}
