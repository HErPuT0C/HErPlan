// Calls of agents' tools that the connector passes on while HErPlan has the project open (1.0, spec "ИИ-агенты"
// 6.5): the same code as the console program (agents/session.ts) runs on the open project. A change is one step
// the owner can undo, it is saved at once, and the files it touched are marked as changed by the agent.

import { checkFiles } from '../agents/check';
import { callTool, type ToolReply } from '../agents/session';
import { APP_VERSION } from '../core/version';
import { t } from '../i18n';
import { platform } from '../platform';
import type { AgentRequest } from '../platform/types';
import { flushEdits } from './pendingEdits';
import { currentProject } from './project';

/** Folders compared as Windows compares them: letter case and the kind of slash do not matter. */
const samePlace = (a: string, b: string) => {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
};

const refuse = (code: string, message: string): ToolReply => ({ ok: false, error: { code, message } });

export async function answerAgent(request: AgentRequest): Promise<ToolReply> {
  const project = currentProject.get();
  if (!project || !samePlace(project.dir, request.project))
    return refuse('other_project', 'В HErPlan сейчас открыт другой проект: повторите, когда владелец откроет этот.');
  if (!project.saver || project.readOnly)
    return refuse('read_only', 'Проект открыт только для чтения (сделан более новой версией HErPlan).');
  // What the owner is typing goes into the project first: the agent reads and writes the current version.
  flushEdits();
  const p = platform();
  const assets = (await p.listAssets(project.dir).catch(() => []))
    .filter((a) => a.kind === 'file')
    .map((a) => ({ path: a.path, size: a.size }));
  const saver = project.saver;
  const outside = project.outside;
  return callTool(
    {
      store: project.store,
      saver,
      app: `HErPlan ${APP_VERSION}`,
      history: true,
      label: (author) => t('agent.mark', { author }),
      assets: () => assets,
      outside: () =>
        Object.entries(outside?.seen.get() ?? {}).map(([path, e]) => ({
          path,
          change: e.kind,
          at: e.at,
          ...(e.by ? { by: e.by } : {}),
        })),
      check: (scope) => {
        let problems = checkFiles({
          data: project.store.getState(),
          files: [...saver.diskFiles].map(([path, text]) => ({ path, text })),
          issues: project.issues,
          assets: assets.map((a) => a.path),
        });
        if (scope) problems = problems.filter((x) => x.id === scope || x.file === scope);
        const counts = { error: 0, warning: 0, info: 0 };
        for (const x of problems) counts[x.severity]++;
        return { problems, counts };
      },
      mark: async (files, author) => {
        await outside?.byAgent(files, author);
        await project.agents?.rebuild();
      },
    },
    request.tool,
    request.args,
  );
}

/** Listens for the connector's calls for as long as the program runs. */
export function listenToAgents(): void {
  void platform()
    .onAgentRequest(answerAgent)
    .catch((e) => console.error('the connector for agents is not heard', e));
}
