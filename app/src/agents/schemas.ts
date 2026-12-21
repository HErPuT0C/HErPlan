// JSON Schemas of the project's files (1.0, spec "ИИ-агенты" 5.1), written to .herplan/schema/. They say what
// HErPlan needs to open a file as meant; every object may carry more fields (they are kept as they were).

import { NODE_COLORS } from '../canvas/model';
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
                tasks: {
                  type: 'array',
                  items: open(
                    {
                      id: str,
                      title: str,
                      description: str,
                      labels: { type: 'array', items: str },
                      checklist: { type: 'array', items: open({ text: str, done: { type: 'boolean' } }, ['text']) },
                      links: {
                        type: 'array',
                        items: open({ kind: { enum: ['entity', 'document', 'graph', 'node', 'asset'] }, id: str }, [
                          'kind',
                          'id',
                        ]),
                      },
                      createdAt: str,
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
