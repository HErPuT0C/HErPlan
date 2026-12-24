// JSON Schemas of the project's files (1.0, spec "ИИ-агенты" 5.1), written to .herplan/schema/. They say what
// HErPlan needs to open a file as meant; every object may carry more fields (they are kept as they were).

import { NODE_COLORS } from '../canvas/model';
import { CHECK_STATUSES } from '../collab/model';
import type { FileText } from '../platform/types';

export const SCHEMA_DIR = '.herplan/schema';

const ID = '^[0-9a-hjkmnp-tv-z]{16}$';
const GRAPH_KINDS = ['projectMap', 'story', 'chapter', 'barks', 'tree', 'freeform'];
const color = {
  type: ['string', 'null'],
  description: `Цвет: ${Object.keys(NODE_COLORS).join(', ')}; null — по умолчанию`,
};
const num = { type: 'number' };
const str = { type: 'string' };
const open = (properties: Record<string, unknown>, required: string[], extra: Record<string, unknown> = {}) => ({
  type: 'object',
  required,
  properties,
  additionalProperties: true,
  ...extra,
});
const ref = open(
  {
    kind: { enum: ['entity', 'type', 'graph', 'node', 'edge', 'document', 'board', 'task', 'asset', 'variable'] },
    id: str,
  },
  ['kind', 'id'],
);

/** A link of a question, a decision or a task (1.0): to a document and its section, a graph, a node… */
const collabLink = open(
  {
    kind: { enum: ['document', 'graph', 'node', 'entity', 'task', 'asset', 'question', 'decision'] },
    id: { type: 'string', minLength: 1, description: 'id объекта; узел — «<id графа>/<id узла>»' },
    anchor: { type: 'string', description: 'Якорь раздела документа (`{#…}`) или его заголовок' },
  },
  ['kind', 'id'],
);
const when = { type: 'string', description: 'Время в ISO 8601' };
const maybe = (s: Record<string, unknown>) => ({ ...s, type: [s.type as string, 'null'] });

function schema(name: string, title: string, body: Record<string, unknown>, app: string) {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: `https://herplan.local/schema/${name}.schema.json`,
    title,
    description: `${app}. Неизвестные поля допустимы и сохраняются.`,
    ...body,
  };
}

export function schemas(app: string): Record<string, unknown> {
  const node = open(
    {
      id: { type: 'string', minLength: 1, description: 'Уникален в графе; 16 знаков или свой (geo-rm-*)' },
      kind: { type: 'string', description: 'Вид узла, см. FORMAT.md' },
      title: str,
      x: num,
      y: num,
      w: { type: 'number', exclusiveMinimum: 0 },
      h: { type: 'number', exclusiveMinimum: 0 },
      text: str,
      color,
      icon: { type: ['string', 'null'] },
      comment: str,
    },
    ['id', 'kind', 'x', 'y', 'w', 'h'],
  );
  const port = open({ node: { type: 'string', minLength: 1 }, port: { type: 'string', minLength: 1 } }, [
    'node',
    'port',
  ]);
  const edge = open({ id: { type: 'string', minLength: 1 }, from: port, to: port, label: str, color, condition: str }, [
    'id',
    'from',
    'to',
  ]);
  const group = open(
    {
      id: { type: 'string', minLength: 1 },
      title: str,
      x: num,
      y: num,
      w: num,
      h: num,
      color,
      members: { type: 'array', items: str },
    },
    ['id', 'x', 'y', 'w', 'h', 'members'],
  );
  return {
    graph: schema(
      'graph',
      'Граф: data/graphs/<id>.json',
      open(
        {
          id: { type: 'string', pattern: ID },
          kind: { enum: GRAPH_KINDS },
          name: str,
          parent: { oneOf: [{ type: 'null' }, ref] },
          nodes: { type: 'array', items: node },
          edges: { type: 'array', items: edge },
          groups: { type: 'array', items: group },
          updatedBy: str,
        },
        ['id', 'kind', 'nodes', 'edges'],
      ),
      app,
    ),
    entity: schema(
      'entity',
      'Карточка: data/entities/<id>.json',
      open(
        {
          id: { type: 'string', pattern: ID },
          type: { type: 'string', description: 'character, location, item или id своего типа из data/types.json' },
          name: str,
          description: str,
          image: { type: ['string', 'null'] },
          order: num,
          values: { type: 'object' },
          relations: {
            type: 'array',
            items: open({ id: str, to: ref, label: str, inverseLabel: str, description: str }, ['id', 'to']),
          },
          updatedBy: str,
        },
        ['id', 'type', 'name'],
      ),
      app,
    ),
    board: schema(
      'board',
      'Доска задач: data/boards/<id>.json',
      open(
        {
          id: { type: 'string', pattern: ID },
          name: str,
          order: num,
          lists: {
            type: 'array',
            items: open(
              {
                id: str,
                name: str,
                done: { type: 'boolean', description: 'Список готового: его задачи без своего статуса — готовые' },
                tasks: {
                  type: 'array',
                  items: open(
                    {
                      id: str,
                      title: str,
                      description: str,
                      labels: { type: 'array', items: str },
                      checklist: { type: 'array', items: open({ text: str, done: { type: 'boolean' } }, ['text']) },
                      links: { type: 'array', items: collabLink },
                      createdAt: when,
                      assignee: { type: 'string', description: 'Кто делает: owner, claude или имя' },
                      status: { enum: ['todo', 'doing', 'done'] },
                      updatedAt: when,
                      session: { type: 'string', description: 'Ветка или сессия агента' },
                      result: { type: 'string', description: 'Что сделано' },
                      checks: { type: 'string', description: 'id списка data/checks/<id>.json' },
                    },
                    ['id', 'title'],
                  ),
                },
              },
              ['id', 'name', 'tasks'],
            ),
          },
          trash: { type: 'array' },
        },
        ['id', 'name', 'lists'],
      ),
      app,
    ),
    question: schema(
      'question',
      'Вопрос владельцу: data/questions/<id>.json',
      open(
        {
          id: str,
          title: str,
          body: { type: 'string', description: 'Markdown' },
          options: { type: 'array', items: open({ id: str, text: str }, ['id', 'text']) },
          recommended: maybe(str),
          status: { enum: ['open', 'answered', 'closed'] },
          answer: {
            oneOf: [
              { type: 'null' },
              open(
                {
                  option: maybe(str),
                  text: str,
                  at: when,
                  by: str,
                  decision: { type: 'string', description: 'id решения, записанного из ответа' },
                },
                ['at'],
              ),
            ],
          },
          askedBy: str,
          askedAt: when,
          links: { type: 'array', items: collabLink },
        },
        ['id', 'title', 'status'],
      ),
      app,
    ),
    decision: schema(
      'decision',
      'Решение: data/decisions/<id>.json',
      open(
        {
          id: str,
          title: { type: 'string', description: 'Что решено' },
          body: str,
          at: when,
          by: str,
          question: { ...maybe(str), description: 'id вопроса, из которого решение' },
          links: { type: 'array', items: collabLink, description: 'Какие документы и разделы оно меняет' },
          supersedes: { ...maybe(str), description: 'id прежнего решения, которое это отменяет' },
        },
        ['id', 'title'],
      ),
      app,
    ),
    checks: schema(
      'checks',
      'Что проверить в игре: data/checks/<id>.json',
      open(
        {
          id: str,
          title: str,
          createdBy: str,
          createdAt: when,
          task: maybe(str),
          session: maybe(str),
          items: {
            type: 'array',
            items: open(
              {
                id: str,
                text: str,
                options: {
                  type: 'array',
                  items: open(
                    {
                      id: str,
                      text: str,
                      means: {
                        enum: ['works', 'broken'],
                        description: 'Что значит вариант: «работает» или «сломано»; без поля — ни то ни другое',
                      },
                    },
                    ['id', 'text'],
                  ),
                  description: 'Свои варианты ответа (с 1.0.2); нет или пусто — «работает» и «сломано»',
                },
                answer: { ...maybe(str), description: 'id выбранного варианта из options' },
                status: {
                  enum: [...CHECK_STATUSES],
                  description: 'answered — выбран вариант из options без means; skipped — владелец пропустил пункт',
                },
                note: str,
                at: maybe(when),
              },
              ['id', 'text', 'status'],
            ),
          },
        },
        ['id', 'title', 'items'],
      ),
      app,
    ),
    'game-values': schema(
      'game-values',
      'Числа из игры: data/game_values.json (пишет игра)',
      open(
        {
          source: { type: 'string', description: 'Откуда числа, например scr_config' },
          exportedAt: when,
          values: {
            type: 'object',
            description: 'Ключ — как в документе {{cfg.key}}; значение — число, строка, да/нет',
            additionalProperties: { type: ['number', 'string', 'boolean', 'null'] },
          },
        },
        ['values'],
      ),
      app,
    ),
    project: schema(
      'project',
      'Паспорт проекта: project.json',
      open(
        {
          format: { const: 'herplan-project' },
          formatVersion: { type: 'integer', minimum: 1 },
          id: str,
          name: str,
          description: str,
          cover: { type: ['string', 'null'] },
          createdAt: str,
          updatedAt: str,
          createdWith: str,
          settings: { type: 'object' },
        },
        ['format', 'formatVersion', 'id', 'name'],
      ),
      app,
    ),
    'front-matter': schema(
      'front-matter',
      'Поля документа: front matter файла documents/**/*.md',
      open(
        {
          'herplan-id': { type: 'string', minLength: 1 },
          title: str,
          summary: str,
          status: { enum: ['draft', 'approved', 'outdated'] },
          tags: { type: 'array', items: str },
          'updated-by': str,
        },
        ['herplan-id'],
      ),
      app,
    ),
  };
}

export function schemaFiles(app: string): FileText[] {
  return Object.entries(schemas(app)).map(([name, body]) => ({
    path: `${SCHEMA_DIR}/${name}.schema.json`,
    text: `${JSON.stringify(body, null, 2)}\n`,
  }));
}
