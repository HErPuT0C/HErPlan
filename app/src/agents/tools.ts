// What an agent can do with a project (1.0, spec "ИИ-агенты" 6.5): the tools of the MCP connector. The same
// code answers in the console program (HErPlan closed: it reads and writes the files itself) and in HErPlan
// (the connector passes the call on, the change goes into the open project as a step the owner can undo).
// Every read returns `rev`; every write needs the `base_rev` it was made from and an `author`.

import { renderGraph } from './render';
import { buildIndex, type OutsideMark } from './projectIndex';
import { writeSection, sectionSpan, sectionText, type WriteMode } from './docEdit';
import { patchGraph, PatchError, type GraphOp } from './graphPatch';
import { mentionsOf, idsOfNodes } from './mentions';
import { revOf } from './rev';
import type { GraphDoc } from '../canvas/model';
import { serializeJson } from '../core/project/files';
import type { JsonObject, ProjectData } from '../core/project/types';
import { DOC_STATUSES, frontFields, withFront, withFrontList, type DocStatus } from '../documents/front';
import {
  addDocument,
  asDocument,
  cleanName,
  documentFilePath,
  documentFileText,
  type DocumentFile,
} from '../documents/model';
import { docTitle, findDocument, sectionsOf } from '../documents/sections';
import { excerpt, search, searchIndex, type SearchKind } from '../search/index';
import { allGraphs, asStory } from '../story/model';
import {
  addTask,
  asBoard,
  findTask,
  listBoards,
  TASK_LINK_KINDS,
  TASK_STATUSES,
  taskStatus,
  touchTask,
  updateTask,
  type Task,
  type TaskLink,
  type TaskLinkKind,
} from '../tasks/model';
import {
  addCheckList,
  addDecision,
  addQuestion,
  asCheckList,
  asLinks,
  asQuestion,
  CHECK_STATUSES,
  COLLAB_LINK_KINDS,
  listCheckLists,
  listDecisions,
  listQuestions,
  optionId,
  pendingIn,
  supersededBy,
  type CollabLink,
  type NewCheckOption,
} from '../collab/model';

export class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** What the tools see of a project and how they change it. */
export interface ToolContext {
  data(): ProjectData;
  /** One change of the project; in HErPlan one step the owner can undo. */
  change(label: string, recipe: (d: ProjectData) => void): void;
  assets(): { path: string; size: number }[];
  outside(): OutsideMark[];
  /** "HErPlan 1.0.0". */
  app: string;
  now(): string;
  /** Where `check` comes from: the console program checks the files, HErPlan the open project. */
  check(scope: string | null): unknown;
}

/** Objects a call changed, so the caller can save them and mark them as changed by the agent. */
export interface Touched {
  kind: 'document' | 'graph' | 'board' | 'question' | 'decision' | 'checks';
  id: string;
}

export interface ToolResult {
  result: unknown;
  touched: Touched[];
  author: string | null;
}

type Args = Record<string, unknown>;
type Schema = Record<string, unknown>;

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Schema;
}

const str = { type: 'string' };
const links = {
  type: 'array',
  description: 'О чём это: [{kind, id, anchor?}], kind — document, graph, node (id «граф/узел»), entity, task, asset.',
  items: {
    type: 'object',
    properties: { kind: { type: 'string', enum: [...COLLAB_LINK_KINDS] }, id: str, anchor: str },
    required: ['kind', 'id'],
  },
};
const taskFields = {
  assignee: { type: 'string', description: 'owner, claude или другое имя; пусто — убрать.' },
  status: { type: 'string', enum: [...TASK_STATUSES, ''] },
  session: { type: 'string', description: 'Ветка или сессия агента, которая делает задачу.' },
  result: { type: 'string', description: 'Что сделано.' },
  checks: { type: 'string', description: 'id списка «что проверить» (create_checks).' },
};
const author = { type: 'string', description: 'Кто правит: имя агента (например, claude). Попадёт в updated-by.' };
const baseRev = { type: 'string', description: '`rev` из последнего чтения этого объекта.' };
const checkOptions = (description: string): Schema => ({
  type: 'array',
  items: {
    type: 'object',
    properties: { id: str, text: str, means: { type: 'string', enum: ['works', 'broken'] } },
    required: ['text'],
  },
  description,
});
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

export const TOOLS: ToolDef[] = [
  {
    name: 'index',
    description:
      'Оглавление проекта: документы (id, название, путь, статус, краткое описание, заголовки с якорями), графы, доски, карточки, картинки, что изменено снаружи.',
    inputSchema: obj({}),
  },
  {
    name: 'read_doc',
    description:
      'Документ целиком или один раздел (по якорю или тексту заголовка): текст Markdown без front matter, поля, список разделов и `rev`.',
    inputSchema: obj(
      {
        id: { type: 'string', description: 'id документа, его название или путь («Квесты/Келья»).' },
        anchor: { type: 'string', description: 'Якорь раздела (k3f9qz) или текст заголовка.' },
      },
      ['id'],
    ),
  },
  {
    name: 'write_doc',
    description:
      'Пишет в документ. mode: replace — заменить раздел (с его заголовком) или весь текст без anchor; append — дописать в конец раздела или документа; insert_after — новый раздел после указанного. Новые заголовки получают якоря. Можно поменять поля (status, summary, tags, title). Нужен base_rev из read_doc: если документ изменился, запись отклоняется и возвращается текущая версия.',
    inputSchema: obj(
      {
        id: str,
        anchor: str,
        mode: { type: 'string', enum: ['replace', 'append', 'insert_after'] },
        text: { type: 'string', description: 'Markdown.' },
        fields: obj({
          title: str,
          summary: str,
          status: { type: 'string', enum: [...DOC_STATUSES] },
          tags: { type: 'array', items: str },
        }),
        base_rev: baseRev,
        author,
      },
      ['id', 'base_rev', 'author'],
    ),
  },
  {
    name: 'create_doc',
    description: 'Создаёт документ (в папке documents/ или её подпапке) и возвращает его id и `rev`.',
    inputSchema: obj(
      {
        title: str,
        folder: { type: 'string', description: 'Папка внутри documents, например «Квесты». Без неё — в корне.' },
        text: { type: 'string', description: 'Markdown.' },
        fields: obj({
          summary: str,
          status: { type: 'string', enum: [...DOC_STATUSES] },
          tags: { type: 'array', items: str },
        }),
        author,
      },
      ['title', 'author'],
    ),
  },
  {
    name: 'search',
    description:
      'Поиск по документам, узлам и репликам, карточкам и задачам. Возвращает вид, id, якорь раздела (для документов) и кусок текста до 200 знаков.',
    inputSchema: obj(
      {
        query: str,
        kinds: { type: 'array', items: { type: 'string', enum: ['document', 'node', 'entity', 'task', 'chapter'] } },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      ['query'],
    ),
  },
  {
    name: 'read_graph',
    description: 'Граф: узлы, стрелки, группы как в файле и `rev`.',
    inputSchema: obj({ id: { type: 'string', description: 'id графа или его название.' } }, ['id']),
  },
  {
    name: 'patch_graph',
    description:
      'Правит граф: ops — список операций, применяются вместе или никак. add_node {node:{kind,title,text,…}, near?, group?} (место можно не указывать: рядом с near или в свободном месте группы), update_node {id, set}, delete_node {id}, add_edge {from, to, label?, condition?} (from/to — id узла или {node, port}), update_edge {id, set}, delete_edge {id} или {from, to}, add_to_group {group, nodes}, add_group {title, nodes}. Нужен base_rev из read_graph.',
    inputSchema: obj(
      {
        id: str,
        base_rev: baseRev,
        ops: { type: 'array', items: { type: 'object' } },
        author,
      },
      ['id', 'base_rev', 'ops', 'author'],
    ),
  },
  {
    name: 'tasks',
    description:
      'Задачи досок: доска, список, id, название, описание, чек-лист, исполнитель, статус (свой или по списку готового), ссылки, `rev` каждой задачи.',
    inputSchema: obj({
      board: { type: 'string', description: 'id или название доски.' },
      filter: { type: 'string', description: 'Часть названия или описания.' },
    }),
  },
  {
    name: 'create_task',
    description: 'Новая задача в конце списка доски (без list — в первом списке).',
    inputSchema: obj(
      {
        board: str,
        list: { type: 'string', description: 'id или название списка.' },
        title: str,
        description: str,
        ...taskFields,
        links,
        author,
      },
      ['board', 'title', 'author'],
    ),
  },
  {
    name: 'update_task',
    description:
      'Меняет поля задачи: title, description, list (перенести в другой список), assignee, status, session, result, checks, links. Пустая строка убирает поле. Нужен base_rev из tasks.',
    inputSchema: obj(
      {
        id: str,
        fields: obj({ title: str, description: str, list: str, ...taskFields, links }),
        base_rev: baseRev,
        author,
      },
      ['id', 'fields', 'base_rev', 'author'],
    ),
  },
  {
    name: 'ask',
    description:
      'Вопрос владельцу: он увидит его во вкладке «Вопросы» и ответит кликом по варианту. Дайте варианты и отметьте рекомендуемый. Ответ — в questions().',
    inputSchema: obj(
      {
        title: { type: 'string', description: 'Сам вопрос, коротко.' },
        body: { type: 'string', description: 'Подробности, Markdown.' },
        options: {
          type: 'array',
          items: { type: 'object', properties: { id: str, text: str }, required: ['text'] },
          description: 'Варианты ответа: [{id?, text}]; id по умолчанию a, b, c…',
        },
        recommended: { type: 'string', description: 'id рекомендуемого варианта.' },
        links,
        author,
      },
      ['title', 'author'],
    ),
  },
  {
    name: 'questions',
    description: 'Вопросы владельцу с ответами: status open (по умолчанию), answered, closed или all.',
    inputSchema: obj({ status: { type: 'string', enum: ['open', 'answered', 'closed', 'all'] } }),
  },
  {
    name: 'add_decision',
    description:
      'Записывает решение владельца: что решено, из какого вопроса, какие документы и разделы оно меняет, какое прежнее решение отменяет.',
    inputSchema: obj(
      {
        title: { type: 'string', description: 'Что решено, одной фразой.' },
        body: str,
        question: { type: 'string', description: 'id вопроса, на который это ответ.' },
        links,
        supersedes: { type: 'string', description: 'id решения, которое это отменяет.' },
        author,
      },
      ['title', 'author'],
    ),
  },
  {
    name: 'decisions',
    description:
      'Решения владельца, новые сначала: query — часть текста, document — id документа (только решения о нём). Отменённые помечены supersededBy.',
    inputSchema: obj({ query: str, document: str, limit: { type: 'integer', minimum: 1, maximum: 500 } }),
  },
  {
    name: 'create_checks',
    description:
      'Список «что проверить в игре» в конце задачи: владелец отвечает на каждый пункт кликом. Без options — «работает» или «сломано»; если этого мало («слишком быстро», «в самый раз», «слишком медленно»), дайте свои варианты. Ненужный пункт владелец пропустит сам. С task список привязывается к задаче.',
    inputSchema: obj(
      {
        title: str,
        items: {
          type: 'array',
          items: {
            anyOf: [
              str,
              obj({ text: str, options: checkOptions('Варианты ответа этого пункта; [] — «работает» и «сломано».') }, [
                'text',
              ]),
            ],
          },
          description:
            'Пункты: что сделать в игре и что должно получиться. Строка или {text, options} — пункт со своими вариантами ответа.',
        },
        options: checkOptions(
          'Варианты ответа для всех пунктов без своих options: [{id?, text, means?}]; id по умолчанию a, b, c… means: works — вариант значит «всё в порядке», broken — «сломано», без means — ни то ни другое.',
        ),
        task: { type: 'string', description: 'id задачи.' },
        session: { type: 'string', description: 'Ветка или сессия агента.' },
        author,
      },
      ['title', 'items', 'author'],
    ),
  },
  {
    name: 'checks',
    description:
      'Списки «что проверить» и что владелец ответил: status pending (есть непроверенное, по умолчанию), broken (есть сломанное) или all. У пункта status — pending, works, broken, answered (выбран ваш вариант без means), skipped (пропущен); answer — id выбранного варианта из options; note — заметка владельца.',
    inputSchema: obj({ status: { type: 'string', enum: ['pending', 'broken', 'all'] }, task: str }),
  },
  {
    name: 'check',
    description:
      'Проверка проекта: битые стрелки и ссылки, повторные id, неизвестные виды и цвета, ссылки на удалённое, проверки сюжета. scope — id графа или документа, чтобы оставить только его.',
    inputSchema: obj({ scope: str }),
  },
  {
    name: 'render',
    description:
      'Рисует граф (или одну группу) как в HErPlan и возвращает путь к картинке PNG: узлы, группы, стрелки по портам.',
    inputSchema: obj({ graph: str, group: str }, ['graph']),
  },
];

// ---------- helpers ----------

const AUTHOR_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.@-]{0,39}$/u;

function authorOf(args: Args): string {
  const a = typeof args.author === 'string' ? args.author.trim() : '';
  if (!AUTHOR_RE.test(a)) throw new ToolError('bad_author', 'author — имя агента: буквы и цифры, до 40 знаков.');
  return a;
}

function need(args: Args, key: string): string {
  const v = args[key];
  if (typeof v !== 'string' || !v.trim()) throw new ToolError('bad_args', `Нужен параметр ${key}.`);
  return v;
}

const opt = (args: Args, key: string): string | null =>
  typeof args[key] === 'string' && args[key] ? (args[key] as string) : null;

const docRev = (doc: DocumentFile) => revOf(documentFileText(doc));
const graphRev = (g: GraphDoc) => revOf(serializeJson(g));
const taskRev = (task: Task) => revOf(JSON.stringify(task));

function docOf(data: ProjectData, id: string): DocumentFile {
  const doc = findDocument(data, id);
  if (!doc) throw new ToolError('not_found', `Документа «${id}» нет. Список — в index().`);
  return doc;
}

function graphOf(data: ProjectData, id: string): GraphDoc {
  const g =
    (data.graphs[id] as unknown as GraphDoc | undefined) ??
    allGraphs(data).find((x) => String(x.name ?? '').toLowerCase() === id.trim().toLowerCase());
  if (!g) throw new ToolError('not_found', `Графа «${id}» нет. Список — в index().`);
  return g;
}

function stale(rev: string, current: Record<string, unknown>): never {
  throw new ToolError(
    'stale',
    'Объект изменился с тех пор, как вы его прочитали: ничего не записано. Вот текущая версия — сверьтесь и повторите с новым base_rev.',
    { rev, current },
  );
}

function docView(doc: DocumentFile) {
  const fields = frontFields(doc.front);
  return {
    id: doc.id,
    title: docTitle(doc),
    path: documentFilePath(doc),
    rev: docRev(doc),
    status: fields.status,
    summary: fields.summary,
    tags: fields.tags,
    updatedBy: fields.updatedBy,
    sections: sectionsOf(doc.body).map((s) => ({ level: s.level, text: s.text, anchor: s.anchor, line: s.line })),
  };
}

function applyFields(front: string[], fields: unknown): string[] {
  if (fields === undefined || fields === null) return front;
  if (typeof fields !== 'object') throw new ToolError('bad_args', 'fields — объект.');
  let out = front;
  for (const [key, value] of Object.entries(fields as Args)) {
    if (key === 'tags') {
      if (!Array.isArray(value)) throw new ToolError('bad_args', 'tags — список строк.');
      out = withFrontList(out, 'tags', value.map(String));
    } else if (key === 'status') {
      if (value !== null && !DOC_STATUSES.includes(value as DocStatus))
        throw new ToolError('bad_args', `status — одно из: ${DOC_STATUSES.join(', ')}.`);
      out = withFront(out, 'status', value as string | null);
    } else if (key === 'title' || key === 'summary') {
      if (value !== null && typeof value !== 'string') throw new ToolError('bad_args', `${key} — строка.`);
      const v = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : null;
      out = withFront(out, key, v || null);
    } else throw new ToolError('bad_args', `Поле «${key}» так не меняется.`);
  }
  return out;
}

function boardOf(data: ProjectData, id: string) {
  const key = id.trim().toLowerCase();
  const b = listBoards(data).find((x) => x.id === id) ?? listBoards(data).find((x) => x.name.toLowerCase() === key);
  if (!b) throw new ToolError('not_found', `Доски «${id}» нет.`);
  return b;
}

const SNIPPET = 200;

function linksOf(value: unknown): CollabLink[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ToolError('bad_args', 'links — список [{kind, id, anchor?}].');
  const out = asLinks(value);
  if (out.length !== value.length)
    throw new ToolError('bad_args', `links: kind — одно из ${COLLAB_LINK_KINDS.join(', ')}, id — строка.`);
  return out;
}

/** Options of a question or of a point to check: texts, or {id?, text}; no id may repeat. */
function optionsOf(value: unknown): (Args & { id?: string; text: string })[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ToolError('bad_args', 'options — список вариантов.');
  const options = value.map((o) => {
    const raw = (typeof o === 'string' ? { text: o } : o) as Args | null;
    if (!raw || typeof raw !== 'object' || typeof raw.text !== 'string' || !raw.text.trim())
      throw new ToolError('bad_args', 'Вариант — {id?, text}.');
    return { ...raw, id: typeof raw.id === 'string' ? raw.id.trim() : undefined, text: raw.text };
  });
  const given = options.map((o, i) => o.id || optionId(i));
  const twice = given.find((x, i) => given.indexOf(x) !== i);
  if (twice) throw new ToolError('bad_args', `Вариант «${twice}» повторяется.`);
  return options;
}

/** Answers of the agent's own to a point to check (1.0.2). */
function checkOptionsOf(value: unknown): NewCheckOption[] {
  return optionsOf(value).map(({ id, text, means }) => {
    if (means !== undefined && means !== null && means !== 'works' && means !== 'broken')
      throw new ToolError('bad_args', 'means варианта — works, broken или ничего.');
    return { id, text, ...(means ? { means } : {}) };
  });
}

/** Points to check: texts, or {text, options}; `common` are the options of those without their own. */
function checkItemsOf(value: unknown, common: NewCheckOption[]): { text: string; options: NewCheckOption[] }[] {
  if (!Array.isArray(value) || !value.length)
    throw new ToolError('bad_args', 'items — непустой список: строки или {text, options}.');
  return value.map((x) => {
    const raw = (typeof x === 'string' ? { text: x } : x) as Args | null;
    if (!raw || typeof raw !== 'object' || typeof raw.text !== 'string')
      throw new ToolError('bad_args', 'Пункт — строка или {text, options}.');
    return { text: raw.text, options: raw.options === undefined ? common : checkOptionsOf(raw.options) };
  });
}

function taskLinksOf(value: unknown): TaskLink[] {
  const out = linksOf(value);
  const bad = out.find((l) => !TASK_LINK_KINDS.includes(l.kind as TaskLinkKind));
  if (bad) throw new ToolError('bad_args', `У задачи ссылки только на: ${TASK_LINK_KINDS.join(', ')}.`);
  return out.map((l) => ({ kind: l.kind as TaskLinkKind, id: l.id, ...(l.anchor ? { anchor: l.anchor } : {}) }));
}

const TASK_EXTRA = ['assignee', 'status', 'session', 'result', 'checks'] as const;

/** The fields of 1.0 a call may set on a task: checked, then applied in a recipe. */
function taskPatch(fields: Args): Partial<Record<(typeof TASK_EXTRA)[number], string | null>> {
  const patch: Partial<Record<(typeof TASK_EXTRA)[number], string | null>> = {};
  for (const key of TASK_EXTRA) {
    if (!(key in fields)) continue;
    const v = fields[key];
    if (v !== null && typeof v !== 'string') throw new ToolError('bad_args', `${key} — строка.`);
    if (key === 'status' && v && !TASK_STATUSES.includes(v as never))
      throw new ToolError('bad_args', `status — одно из: ${TASK_STATUSES.join(', ')}.`);
    patch[key] = typeof v === 'string' ? v.trim() || null : null;
  }
  return patch;
}

const collabRev = (x: unknown) => revOf(serializeJson(x));

function taskView(list: { done?: boolean } | null, x: Task) {
  return { ...x, status: taskStatus(list, x), rev: taskRev(x) };
}

// ---------- the tools ----------

export function runTool(ctx: ToolContext, name: string, raw: unknown): ToolResult {
  const args = (raw && typeof raw === 'object' ? raw : {}) as Args;
  const done = (result: unknown, touched: Touched[] = [], who: string | null = null): ToolResult => ({
    result,
    touched,
    author: who,
  });
  const data = ctx.data();
  switch (name) {
    case 'index':
      return done(buildIndex(data, { app: ctx.app, now: ctx.now(), assets: ctx.assets(), outside: ctx.outside() }));

    case 'read_doc': {
      const doc = docOf(data, need(args, 'id'));
      const anchor = opt(args, 'anchor');
      const view = docView(doc);
      if (!anchor) return done({ ...view, text: doc.body });
      const span = sectionSpan(doc.body, anchor);
      if (!span) throw new ToolError('no_section', `В документе «${view.title}» нет раздела «${anchor}».`, view);
      return done({
        ...view,
        anchor: span.section.anchor,
        heading: span.section.text,
        text: sectionText(doc.body, span),
      });
    }

    case 'write_doc': {
      const who = authorOf(args);
      const doc = docOf(data, need(args, 'id'));
      const rev = docRev(doc);
      const anchor = opt(args, 'anchor');
      if (need(args, 'base_rev') !== rev) {
        const span = anchor ? sectionSpan(doc.body, anchor) : null;
        stale(rev, { ...docView(doc), text: span ? sectionText(doc.body, span) : doc.body });
      }
      const mode = (opt(args, 'mode') ?? 'replace') as WriteMode;
      if (!['replace', 'append', 'insert_after'].includes(mode))
        throw new ToolError('bad_args', 'mode — replace, append или insert_after.');
      let body = doc.body;
      let at: string | null = anchor;
      if (typeof args.text === 'string') {
        const written = writeSection(doc.body, anchor, mode, args.text);
        if (!written)
          throw new ToolError(
            'no_section',
            anchor ? `В документе нет раздела «${anchor}».` : 'insert_after нужен anchor раздела.',
            docView(doc),
          );
        body = written.body;
        at = written.anchor;
      } else if (args.fields === undefined) throw new ToolError('bad_args', 'Нужен text или fields.');
      const front = withFront(applyFields(doc.front, args.fields), 'updated-by', who);
      ctx.change(who, (d) => {
        const target = d.documents[doc.id];
        if (target.body !== body) target.body = body;
        if (JSON.stringify(target.front) !== JSON.stringify(front)) target.front = front;
      });
      const next = asDocument(ctx.data().documents[doc.id])!;
      return done(
        { id: doc.id, path: documentFilePath(next), rev: docRev(next), anchor: at },
        [{ kind: 'document', id: doc.id }],
        who,
      );
    }

    case 'create_doc': {
      const who = authorOf(args);
      const title = need(args, 'title').replace(/\s+/g, ' ').trim();
      const folder = (opt(args, 'folder') ?? '')
        .split(/[\\/]/)
        .map((p) => cleanName(p))
        .filter(Boolean)
        .join('/');
      const text = typeof args.text === 'string' ? args.text : '';
      let id = '';
      ctx.change(who, (d) => {
        id = addDocument(d, folder, title, '');
        const draft = d.documents[id];
        const front = applyFields(withFront([], 'title', cleanName(title) === title ? null : title), args.fields);
        draft.front = withFront(front, 'updated-by', who);
        const written = writeSection('', null, 'replace', text);
        draft.body = written?.body ?? '';
      });
      const doc = asDocument(ctx.data().documents[id])!;
      return done(
        { id, path: documentFilePath(doc), rev: docRev(doc), title: docTitle(doc) },
        [{ kind: 'document', id }],
        who,
      );
    }

    case 'search': {
      const query = need(args, 'query');
      const limit = Math.min(200, Math.max(1, Number(args.limit) || 20));
      const kinds = Array.isArray(args.kinds) ? new Set(args.kinds.map(String)) : null;
      const index = searchIndex(data).filter((it) => !kinds || kinds.has(it.kind));
      const hits = search(index, query, limit * 2)
        .filter((h) => (['document', 'node', 'entity', 'task', 'chapter'] as SearchKind[]).includes(h.item.kind))
        .slice(0, limit);
      const q = query.trim().toLowerCase();
      return done(
        hits.map((h) => {
          const it = h.item;
          const base = { kind: it.kind, id: it.id, title: it.name, where: it.where };
          if (it.kind === 'document') {
            const doc = asDocument(data.documents[it.id]);
            const body = doc?.body ?? '';
            const at = body.toLowerCase().indexOf(q);
            const before = at < 0 ? [] : sectionsOf(body.slice(0, at));
            const section = before.at(-1);
            return {
              ...base,
              anchor: section?.anchor ?? null,
              section: section?.text ?? null,
              snippet: excerpt(it.text, h.at, q.length, SNIPPET) || it.text.slice(0, SNIPPET),
            };
          }
          if (it.kind === 'node') {
            const [graph, node] = it.id.split('/');
            const n = asStory(
              ((data.graphs[graph]?.nodes as JsonObject[] | undefined) ?? []).find((x) => x.id === node) as never,
            );
            const line = [...(n?.lines ?? []), ...(n?.options ?? [])].find((l) => l.text.toLowerCase().includes(q));
            return {
              ...base,
              graph,
              node,
              ...(line ? { line: line.id } : {}),
              snippet: excerpt(it.text, h.at, q.length, SNIPPET) || it.text.slice(0, SNIPPET),
            };
          }
          return { ...base, snippet: excerpt(it.text, h.at, q.length, SNIPPET) || it.text.slice(0, SNIPPET) };
        }),
      );
    }

    case 'read_graph': {
      const g = graphOf(data, need(args, 'id'));
      return done({ ...g, rev: graphRev(g) });
    }

    case 'patch_graph': {
      const who = authorOf(args);
      const g = graphOf(data, need(args, 'id'));
      const rev = graphRev(g);
      if (need(args, 'base_rev') !== rev) stale(rev, { ...g, rev });
      if (!Array.isArray(args.ops) || !args.ops.length)
        throw new ToolError('bad_args', 'ops — непустой список операций.');
      // Tried on a copy first: one wrong operation leaves the graph as it was.
      const copy = JSON.parse(JSON.stringify(g)) as GraphDoc;
      let outcome;
      try {
        outcome = patchGraph(copy, args.ops as GraphOp[]);
      } catch (e) {
        if (e instanceof PatchError)
          throw new ToolError('bad_op', `Операция ${e.op + 1}: ${e.message}. Граф не изменён.`);
        throw e;
      }
      const mentions = outcome.deleted.length
        ? mentionsOf(data, idsOfNodes(data, g.id, outcome.deleted), { graph: g.id, nodes: new Set(outcome.deleted) })
        : [];
      ctx.change(who, (d) => {
        d.graphs[g.id] = copy as unknown as JsonObject;
      });
      const next = ctx.data().graphs[g.id] as unknown as GraphDoc;
      return done(
        {
          id: g.id,
          rev: graphRev(next),
          added: outcome.added,
          ...(mentions.length
            ? {
                warning: 'Удалённое ещё упоминается — поправьте эти места:',
                mentions: mentions.map((m) => ({ place: m.place, what: m.what, snippet: m.snippet })),
              }
            : {}),
        },
        [{ kind: 'graph', id: g.id }],
        who,
      );
    }

    case 'tasks': {
      const filter = (opt(args, 'filter') ?? '').toLowerCase();
      const boards = opt(args, 'board') ? [boardOf(data, opt(args, 'board')!)] : listBoards(data);
      return done(
        boards.map((b) => ({
          id: b.id,
          name: b.name,
          lists: b.lists.map((l) => ({
            id: l.id,
            name: l.name,
            ...(l.done ? { done: true } : {}),
            tasks: l.tasks
              .filter((x) => !filter || `${x.title}\n${x.description}`.toLowerCase().includes(filter))
              .map((x) => taskView(l, x)),
          })),
        })),
      );
    }

    case 'create_task': {
      const who = authorOf(args);
      const b = boardOf(data, need(args, 'board'));
      const wanted = opt(args, 'list');
      const list = wanted
        ? b.lists.find((l) => l.id === wanted || l.name.toLowerCase() === wanted.toLowerCase())
        : b.lists[0];
      if (!list)
        throw new ToolError('not_found', wanted ? `Списка «${wanted}» нет на доске.` : 'На доске нет списков.');
      let id: string | null = null;
      const extra = taskPatch(args);
      const taskLinks = args.links === undefined ? null : taskLinksOf(args.links);
      ctx.change(who, (d) => {
        const at = ctx.now();
        id = addTask(d, b.id, list.id, need(args, 'title'), undefined, at);
        if (!id) return;
        const description = opt(args, 'description');
        updateTask(d, b.id, id, { ...(description ? { description } : {}), ...extra });
        const lists = (d.boards[b.id] as unknown as { lists: { tasks: Task[] }[] }).lists;
        const task = lists.flatMap((l) => l.tasks).find((x) => x.id === id);
        if (task && taskLinks) task.links = taskLinks;
        touchTask(d, b.id, id, at);
      });
      if (!id) throw new ToolError('not_found', 'Задачу не удалось добавить.');
      const task = findTask(ctx.data(), id)!.task;
      return done({ id, board: b.id, list: list.id, rev: taskRev(task) }, [{ kind: 'board', id: b.id }], who);
    }

    case 'update_task': {
      const who = authorOf(args);
      const id = need(args, 'id');
      const found = findTask(data, id);
      if (!found || found.trashed) throw new ToolError('not_found', `Задачи «${id}» нет.`);
      const boardId = found.board.id;
      const rev = taskRev(found.task);
      if (need(args, 'base_rev') !== rev) stale(rev, { ...found.task, rev });
      const fields = (args.fields && typeof args.fields === 'object' ? args.fields : {}) as Args;
      const board = asBoard(data.boards[boardId])!;
      const to =
        typeof fields.list === 'string'
          ? board.lists.find((l) => l.id === fields.list || l.name === fields.list)
          : null;
      if (typeof fields.list === 'string' && !to)
        throw new ToolError('not_found', `Списка «${fields.list}» нет на доске.`);
      for (const key of Object.keys(fields))
        if (!['title', 'description', 'list', 'links', ...TASK_EXTRA].includes(key))
          throw new ToolError('bad_args', `Поле «${key}» так не меняется.`);
      const extra = taskPatch(fields);
      const taskLinks = fields.links === undefined ? null : taskLinksOf(fields.links);
      ctx.change(who, (d) => {
        updateTask(d, boardId, id, extra);
        const b = d.boards[boardId] as unknown as { lists: { id: string; tasks: Task[] }[] };
        const from = b.lists.find((l) => l.tasks.some((x) => x.id === id))!;
        const task = from.tasks.find((x) => x.id === id)!;
        if (typeof fields.title === 'string') task.title = fields.title.trim();
        if (typeof fields.description === 'string') task.description = fields.description;
        if (taskLinks) task.links = taskLinks;
        if (to && to.id !== from.id) {
          from.tasks = from.tasks.filter((x) => x.id !== id);
          b.lists.find((l) => l.id === to.id)!.tasks.push(task);
        }
        touchTask(d, boardId, id, ctx.now());
      });
      const after = findTask(ctx.data(), id)!;
      return done(
        { id, status: taskStatus(after.list, after.task), rev: taskRev(after.task) },
        [{ kind: 'board', id: boardId }],
        who,
      );
    }

    case 'ask': {
      const who = authorOf(args);
      const options = optionsOf(args.options);
      const given = options.map((o, i) => o.id || optionId(i));
      const recommended = opt(args, 'recommended');
      if (recommended && !given.includes(recommended))
        throw new ToolError('bad_args', `recommended — id одного из вариантов: ${given.join(', ')}.`);
      const title = need(args, 'title');
      const about = linksOf(args.links);
      let id = '';
      ctx.change(who, (d) => {
        id = addQuestion(
          d,
          {
            title,
            body: opt(args, 'body') ?? '',
            options: options.map(({ id: own, text }) => ({ id: own, text })),
            recommended,
            links: about,
            askedBy: who,
          },
          ctx.now(),
        );
      });
      const q = asQuestion(ctx.data().questions[id])!;
      return done(
        { id, path: `data/questions/${id}.json`, options: q.options, rev: collabRev(q) },
        [{ kind: 'question', id }],
        who,
      );
    }

    case 'questions': {
      const status = opt(args, 'status') ?? 'open';
      const all = listQuestions(data).filter((q) => status === 'all' || q.status === status);
      return done(all.map((q) => ({ ...q, path: `data/questions/${q.id}.json`, rev: collabRev(q) })));
    }

    case 'add_decision': {
      const who = authorOf(args);
      const supersedes = opt(args, 'supersedes');
      if (supersedes && !data.decisions[supersedes]) throw new ToolError('not_found', `Решения «${supersedes}» нет.`);
      const question = opt(args, 'question');
      if (question && !data.questions[question]) throw new ToolError('not_found', `Вопроса «${question}» нет.`);
      const title = need(args, 'title');
      const about = linksOf(args.links);
      let id = '';
      ctx.change(who, (d) => {
        id = addDecision(
          d,
          {
            title,
            body: opt(args, 'body') ?? '',
            by: who,
            question,
            links: about,
            supersedes,
          },
          ctx.now(),
        );
      });
      return done({ id, path: `data/decisions/${id}.json` }, [{ kind: 'decision', id }], who);
    }

    case 'decisions': {
      const query = (opt(args, 'query') ?? '').toLowerCase();
      const docId = opt(args, 'document');
      const doc = docId ? docOf(data, docId) : null;
      const cancelled = supersededBy(data);
      const limit = typeof args.limit === 'number' ? args.limit : 100;
      return done(
        listDecisions(data)
          .filter((x) => !doc || x.links.some((l) => l.kind === 'document' && l.id === doc.id))
          .filter((x) => !query || `${x.title}\n${x.body}`.toLowerCase().includes(query))
          .slice(0, limit)
          .map((x) => ({
            ...x,
            path: `data/decisions/${x.id}.json`,
            ...(cancelled.has(x.id) ? { supersededBy: cancelled.get(x.id)!.id } : {}),
          })),
      );
    }

    case 'create_checks': {
      const who = authorOf(args);
      const items = checkItemsOf(args.items, checkOptionsOf(args.options));
      const taskId = opt(args, 'task');
      const found = taskId ? findTask(data, taskId) : null;
      if (taskId && (!found || found.trashed)) throw new ToolError('not_found', `Задачи «${taskId}» нет.`);
      const title = need(args, 'title');
      let id = '';
      ctx.change(who, (d) => {
        const at = ctx.now();
        id = addCheckList(
          d,
          {
            title,
            items,
            createdBy: who,
            task: taskId,
            session: opt(args, 'session'),
          },
          at,
        );
        if (found) {
          updateTask(d, found.board.id, found.task.id, { checks: id });
          touchTask(d, found.board.id, found.task.id, at);
        }
      });
      const touched: Touched[] = [{ kind: 'checks', id }];
      if (found) touched.push({ kind: 'board', id: found.board.id });
      return done(
        { id, path: `data/checks/${id}.json`, items: asCheckList(ctx.data().checks[id])!.items },
        touched,
        who,
      );
    }

    case 'checks': {
      const status = opt(args, 'status') ?? 'pending';
      const task = opt(args, 'task');
      return done(
        listCheckLists(data)
          .filter((l) => !task || l.task === task)
          .filter(
            (l) =>
              status === 'all' ||
              (status === 'pending' ? pendingIn(l) > 0 : l.items.some((x) => x.status === 'broken')),
          )
          .map((l) => ({
            ...l,
            path: `data/checks/${l.id}.json`,
            counts: Object.fromEntries(CHECK_STATUSES.map((s) => [s, l.items.filter((x) => x.status === s).length])),
          })),
      );
    }

    case 'check':
      return done(ctx.check(opt(args, 'scope')));

    case 'render': {
      const g = graphOf(data, need(args, 'graph'));
      const picture = renderGraph(data, g, opt(args, 'group'));
      return done({ graph: g.id, ...picture });
    }

    default:
      throw new ToolError('unknown_tool', `Инструмента «${name}» нет.`);
  }
}
