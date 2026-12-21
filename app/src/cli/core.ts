// The core of the console program herplan-cli (1.0, spec "ИИ-агенты" 6.1): the same code of reading, writing
// and checking as HErPlan, built into one script that the program runs in its embedded JavaScript engine. The
// program gives it the project's files (`host`); the script answers the commands check, index, render and the
// tools of the MCP connector.

import './polyfills';
import '../story/kinds';
import '../map/diagram';
import '../canvas/ink';
import { checkFiles, type LintProblem } from '../agents/check';
import { agentFiles, agentFilesToWrite } from '../agents/format';
import { buildIndex, INDEX_FILE, indexText, sameIndex, type OutsideMark } from '../agents/projectIndex';
import { callTool, type AgentProject } from '../agents/session';
import { TOOLS } from '../agents/tools';
import { renderGraph } from '../agents/render';
import type { GraphDoc } from '../canvas/model';
import { Autosaver } from '../core/project/autosave';
import { COLLECTIONS } from '../core/project/files';
import { loadProject, type LoadIssue } from '../core/project/load';
import type { ProjectData } from '../core/project/types';
import { Store } from '../core/store';
import { setLocale, t } from '../i18n';
import type { FileText, ProjectSnapshot } from '../platform/types';

interface Host {
  /** The project as `herplan-storage` reads it (JSON of ProjectSnapshot). */
  readProject(): string;
  readFile(path: string): string | null;
  /** Writes and deletes files atomically; throws on failure. JSON arrays. */
  write(writes: string, deletes: string): void;
  /** Keeps texts in the snapshot store; returns their hashes (JSON array). */
  storeTexts(texts: string): string;
  app: string;
  lang: string;
}

declare const host: Host;

const SEEN_FILE = '.herplan/seen.json';

/** A file of the project, or null (the engine gives `undefined` for a missing one). */
const readFile = (path: string): string | null => host.readFile(path) ?? null;

interface Loaded {
  data: ProjectData;
  snapshot: ProjectSnapshot;
  issues: LoadIssue[];
  readOnly: boolean;
  documentPaths: Record<string, string>;
}

function load(): Loaded {
  const snapshot = JSON.parse(host.readProject()) as ProjectSnapshot;
  const result = loadProject(snapshot);
  if (!result.ok) {
    const first = result.issues[0];
    throw new Error(
      result.reason === 'not-herplan'
        ? 'В папке нет проекта HErPlan (project.json).'
        : `project.json не читается${first?.detail ? `: ${first.detail}` : ''}.`,
    );
  }
  return {
    data: result.data,
    snapshot,
    issues: result.issues,
    readOnly: result.readOnly,
    documentPaths: result.documentPaths,
  };
}

const assetsOf = (s: ProjectSnapshot) => s.assets.map((a) => ({ path: a.path, size: a.size }));

function seen(): Record<string, { hash: string; at: string; kind: string; by?: string }> {
  try {
    const raw = readFile(SEEN_FILE);
    const v = raw ? (JSON.parse(raw.replace(/^\uFEFF/, '')) as { files?: Record<string, never> }) : null;
    return v?.files && typeof v.files === 'object' ? v.files : {};
  } catch {
    return {};
  }
}

const outsideMarks = (): OutsideMark[] =>
  Object.entries(seen()).map(([path, e]) => ({
    path,
    change: e.kind as OutsideMark['change'],
    at: e.at,
    ...(e.by ? { by: e.by } : {}),
  }));

function check(loaded: Loaded, scope: string | null): { problems: LintProblem[]; counts: Record<string, number> } {
  let problems = checkFiles({
    data: loaded.data,
    files: loaded.snapshot.files,
    issues: loaded.issues,
    assets: loaded.snapshot.assets.map((a) => a.path),
  });
  if (scope) problems = problems.filter((p) => p.id === scope || p.file === scope);
  const counts = { error: 0, warning: 0, info: 0 };
  for (const p of problems) counts[p.severity]++;
  return { problems, counts };
}

function checkText(r: ReturnType<typeof check>): string {
  if (!r.problems.length) return t('lint.clean');
  const mark = { error: '✗', warning: '!', info: '·' } as const;
  const lines = r.problems.map(
    (p) =>
      `${mark[p.severity]} ${p.file ?? ''}${p.where ? ` [${p.where}]` : p.id && !p.file ? ` [${p.id}]` : ''}: ${p.message}`,
  );
  lines.push('', t('lint.summary', { errors: r.counts.error, warnings: r.counts.warning, infos: r.counts.info }));
  return lines.join('\n');
}

/** Writes the index (and the files for agents) if they changed; returns the index. */
function writeIndex(data: ProjectData, snapshot: ProjectSnapshot) {
  const index = buildIndex(data, {
    app: host.app,
    now: new Date().toISOString(),
    assets: assetsOf(snapshot),
    outside: outsideMarks(),
  });
  const text = indexText(index);
  const writes: FileText[] = [];
  const old = readFile(INDEX_FILE);
  if (old === null || !sameIndex(old, text)) writes.push({ path: INDEX_FILE, text });
  writes.push(...agentFilesToWrite(agentFiles(data.meta.name, host.app), readFile));
  if (writes.length) host.write(JSON.stringify(writes), '[]');
  return index;
}

/** The project opened for one call of a tool: it reads the files, changes and writes them itself. */
function openForAgent(loaded: Loaded): AgentProject {
  const store = new Store<ProjectData>(loaded.data);
  const existingFiles = Object.entries(COLLECTIONS).flatMap(([key, folder]) =>
    Object.keys(loaded.data[key as keyof typeof COLLECTIONS]).map((id) => `${folder}/${id}.json`),
  );
  const saver = new Autosaver(store, {
    write: async (writes, deletes) => {
      if (loaded.readOnly) throw new Error('Проект сделан более новой версией HErPlan: писать в него нельзя.');
      host.write(JSON.stringify(writes), JSON.stringify(deletes));
    },
    delayMs: () => 60_000,
    existingFiles,
    documentPaths: loaded.documentPaths,
    diskTexts: loaded.snapshot.files.map((f) => [f.path, f.text] as [string, string]),
  });
  return {
    store,
    saver,
    app: host.app,
    history: false,
    label: (author) => author,
    assets: () => assetsOf(loaded.snapshot),
    outside: outsideMarks,
    check: (scope) => check(loaded, scope),
    async mark(files, author) {
      const marks = seen();
      const fresh = files.filter((f) => !(f.path in marks));
      if (fresh.length) {
        const hashes = JSON.parse(host.storeTexts(JSON.stringify(fresh.map((f) => f.before ?? '')))) as string[];
        const at = new Date().toISOString();
        fresh.forEach((f, i) => {
          marks[f.path] = { hash: hashes[i], at, kind: f.before === null ? 'created' : 'modified', by: author };
        });
      }
      for (const f of files) if (marks[f.path]) marks[f.path].by = author;
      host.write(
        JSON.stringify([{ path: SEEN_FILE, text: `${JSON.stringify({ version: 1, files: marks }, null, 2)}\n` }]),
        '[]',
      );
      writeIndex(store.getState(), loaded.snapshot);
    },
  };
}

type Reply = { ok: true; result: unknown; text?: string } | { ok: false; error: { code: string; message: string } };

async function run(command: string, argsJson: string): Promise<string> {
  const args = (argsJson ? JSON.parse(argsJson) : {}) as Record<string, unknown>;
  setLocale(host.lang === 'en' ? 'en' : 'ru');
  const reply = async (): Promise<Reply> => {
    switch (command) {
      case 'tools':
        return { ok: true, result: TOOLS };
      case 'check': {
        const r = check(load(), typeof args.scope === 'string' ? args.scope : null);
        return { ok: true, result: r, text: checkText(r) };
      }
      case 'index': {
        const loaded = load();
        const index = writeIndex(loaded.data, loaded.snapshot);
        const counts = {
          documents: index.documents.length,
          graphs: index.graphs.length,
          boards: index.boards.length,
          entities: index.entities.length,
          assets: index.assets.length,
        };
        return { ok: true, result: { file: INDEX_FILE, ...counts }, text: t('cli.index.done', counts) };
      }
      case 'render': {
        const loaded = load();
        const id = String(args.graph ?? '');
        const g = loaded.data.graphs[id] as unknown as GraphDoc | undefined;
        if (!g) return { ok: false, error: { code: 'not_found', message: t('cli.noGraph', { id }) } };
        return { ok: true, result: renderGraph(loaded.data, g, typeof args.group === 'string' ? args.group : null) };
      }
      case 'tool': {
        const loaded = load();
        const r = await callTool(openForAgent(loaded), String(args.name ?? ''), args.args ?? {});
        return r.ok ? { ok: true, result: r.result } : r;
      }
      default:
        return { ok: false, error: { code: 'unknown_command', message: `Команды «${command}» нет.` } };
    }
  };
  try {
    return JSON.stringify(await reply());
  } catch (e) {
    return JSON.stringify({
      ok: false,
      error: { code: 'failed', message: e instanceof Error ? e.message : String(e) },
    });
  }
}

/** Messages of the console program in the language asked. */
function message(key: 'cli.render.done', params: Record<string, string | number>, lang: string): string {
  setLocale(lang === 'en' ? 'en' : 'ru');
  return t(key, params);
}

(globalThis as unknown as { herplanCli: unknown }).herplanCli = { run, message };
