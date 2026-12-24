// Files for agents in a project (1.0, spec "ИИ-агенты" 5.1): AGENTS.md at the top of the project folder,
// .herplan/FORMAT.md with the whole format, .herplan/schema/*.json. HErPlan writes them when a project is opened
// and they differ from what this version would write; AGENTS.md only while it still carries HErPlan's first line
// (the owner takes it over by deleting that line).

import projectFormat from '../../../docs/format/project-v1.md?raw';
import dialogueFormat from '../../../docs/format/dialogue-v1.md?raw';
import { NODE_COLORS } from '../canvas/model';
import type { FileText } from '../platform/types';
import { schemaFiles } from './schemas';

export const AGENTS_FILE = 'AGENTS.md';
export const FORMAT_FILE = '.herplan/FORMAT.md';
/** The first line of an AGENTS.md written by HErPlan. */
export const AGENTS_MARK =
  '<!-- herplan:agents — этот файл пишет HErPlan и обновляет при смене версии. Чтобы HErPlan его больше не трогал, удалите эту строку. -->';

/** Icons a node can have (`icon`); the same as the canvas draws (ui/canvas/icons.tsx). */
export const NODE_ICON_IDS = [
  'user',
  'message',
  'pin',
  'flag',
  'star',
  'key',
  'sword',
  'shield',
  'gem',
  'heart',
  'skull',
  'zap',
] as const;

/** Kinds of nodes HErPlan draws, by where they live. */
export const NODE_KINDS = {
  story: [
    'start',
    'scene',
    'end',
    'node',
    'dialogue',
    'choice',
    'condition',
    'effect',
    'give',
    'jump',
    'chapter',
    'barks',
    'character',
    'location',
    'item',
    'sticker',
    'butterfly',
    'gun',
  ],
  map: [
    'node',
    'sticker',
    'ref',
    'shape-rect',
    'shape-round',
    'shape-ellipse',
    'shape-diamond',
    'shape-para',
    'shape-text',
    'table',
    'chart',
    'drawing',
    'ink',
  ],
} as const;

export const GRAPH_KINDS = ['projectMap', 'story', 'chapter', 'barks', 'tree', 'freeform'] as const;

export function agentsMd(name: string, app: string): string {
  return `${AGENTS_MARK}
# Проект HErPlan «${name}»

Это папка проекта ${app} — редактора геймдизайна: документы, сценарий (графы), база карточек, доски задач, ресурсы. Агенты могут читать и править файлы проекта напрямую, в том числе пока HErPlan открыт.

## С чего начать

- \`.herplan/index.json\` — оглавление: документы со статусом, кратким описанием и разделами (якорь и номер строки), графы, доски, карточки, ресурсы и список «изменено снаружи» — что поменяли без владельца с тех пор, как он последний раз смотрел. Пересобирается при каждом сохранении и при правке снаружи.
- \`.herplan/FORMAT.md\` — полное описание формата: папки, поля каждого файла, виды узлов и их порты, цвета, Markdown документов, правила id, изменения по версиям.
- \`.herplan/schema/*.json\` — JSON Schema графа, карточки, доски, вопроса, решения, списка проверки, \`data/game_values.json\`, \`project.json\` и полей документа.

## Коннектор: herplan-cli

Рядом с HErPlan.exe установлена консольная программа \`herplan-cli.exe\` (путь и готовый \`.mcp.json\` — в HErPlan: «Настройки → Проект → Коннектор для ИИ-агентов»). Если она есть, работайте через неё — это надёжнее, чем писать файлы самому:

- \`herplan-cli mcp --project <папка>\` — MCP-сервер (stdio): \`index\`, \`read_doc\`, \`write_doc\` (раздел по якорю: \`replace\`, \`append\`, \`insert_after\`), \`create_doc\`, \`search\`, \`read_graph\`, \`patch_graph\` (узлы, связи, группы; новый узел сам встаёт рядом с указанным или в рамку), \`tasks\`, \`create_task\`, \`update_task\`, \`ask\`, \`questions\`, \`add_decision\`, \`decisions\`, \`create_checks\`, \`checks\`, \`check\`, \`render\`.
- Чтение возвращает \`rev\`; запись передаёт его как \`base_rev\` и \`author\` (ваше имя). Если файл успели изменить, запись отклоняется с текущей версией — перечитайте и повторите.
- Пока HErPlan открыт, правки идут через него: владелец сразу видит их, может отменить (Ctrl+Z) и видит пометку «Изменил агент <author>».
- \`herplan-cli check --project <папка>\` — проверка проекта (код выхода 1, если есть ошибки); \`render --graph <id> [--group <id>] --out x.png\` — картинка графа; \`index\` — пересобрать \`.herplan/index.json\`. Добавьте \`--json\` для машинного вывода.

## Вопросы, решения, что проверить

- Нужен выбор владельца — задайте вопрос (\`ask\` или файл \`data/questions/<id>.json\`) с вариантами и рекомендуемым; он ответит кликом во вкладке «Совместная работа → Вопросы». Ответ — в \`questions\` (\`status: answered\`, \`answer.option\`, \`answer.text\`).
- Прежде чем менять документ, посмотрите решения о нём: \`decisions\` с \`document\` (или \`data/decisions/\`). Отменённое решение помечено \`supersededBy\`. Новое решение владельца записывайте через \`add_decision\`.
- В конце задачи заведите список «что проверить в игре» (\`create_checks\` с \`task\`): владелец ответит на каждый пункт кликом и оставит заметки — их видно в \`checks\`. Без своих вариантов ответы — «работает» и «сломано». Если пункт спрашивает о другом (скорость, громкость, какой из двух вариантов лучше), дайте ему \`options\` — короткие ответы на ваш вопрос: \`{ "text": "Скорость удара", "options": [{ "text": "Медленно" }, { "text": "В самый раз", "means": "works" }, { "text": "Быстро" }] }\`; \`options\` рядом с \`items\` — варианты для всех пунктов. \`means\`: \`works\` — вариант значит «всё в порядке», \`broken\` — «сломано». Вариант «пропустить» не нужен: ненужный пункт владелец закроет крестиком (\`status: skipped\`). Выбранный вариант — \`answer\` пункта (id из \`options\`).
- У задачи есть \`assignee\`, \`status\` (\`todo\`, \`doing\`, \`done\`), \`session\` (ваша ветка), \`result\` (что сделано) и \`checks\`; меняйте их через \`update_task\`.
- Числа из игры в документах пишутся как \`{{cfg.key}}\` и берутся из \`data/game_values.json\` — не подставляйте вместо них значения.

## Как безопасно писать без коннектора

1. Посмотрите \`.herplan/lock\`:
   - файла нет — HErPlan закрыт, пишите в файлы;
   - он есть, в нём \`"watching": true\` и \`"unsaved": false\` — HErPlan открыт и сам подхватит правку, пишите;
   - иначе у владельца несохранённые правки: подождите, пока он сохранит (\`unsaved\` станет \`false\`), или пишите через herplan-cli — он передаст правку открытому HErPlan. Если в lock \`pid\` процесса, которого нет, lock остался от сбоя — HErPlan закрыт.
2. Пишите атомарно (во временный файл рядом, потом замена) в UTF-8. HErPlan читает JSON с любым отступом, с BOM и без, с CRLF и LF; сам пишет UTF-8 без BOM, LF, отступ в два пробела.
3. Новый документ — файл \`.md\` в \`documents/\` или его подпапке с front matter \`herplan-id: <id>\`; регистрировать его нигде не нужно. Новый id — 16 знаков из \`0123456789abcdefghjkmnpqrstvwxyz\`.
4. Правя документ, ставьте во front matter \`updated-by: <ваше имя>\` (например \`claude\`), а в корне JSON-файла — \`"updatedBy": "<ваше имя>"\`: владелец увидит, кто правил.
5. На раздел документа ссылайтесь по якорю: \`[[<id документа>#<якорь>]]\`. Якорь — \`{#k3f9qz}\` в конце заголовка; HErPlan его не показывает и добавляет к заголовкам, когда владелец правит документ. Номера разделов меняются, якоря — нет.
6. Файлы, изменённые снаружи, HErPlan помечает для владельца: он видит разницу и может откатить правку.

## Чего не трогать

- id объектов: \`herplan-id\` документов, id графов, узлов, реплик, вариантов, карточек, задач. На них держатся ссылки, перевод и ключи игры.
- Раскладку папок и имена файлов: граф — \`data/graphs/<id>.json\`, карточка — \`data/entities/<id>.json\`, доска — \`data/boards/<id>.json\`, вопрос, решение, список проверки — \`data/questions/<id>.json\`, \`data/decisions/<id>.json\`, \`data/checks/<id>.json\`.
- \`backups/\` и \`.herplan/\` — их пишет HErPlan (читать можно).
- Неизвестные вам поля JSON и ключи front matter — оставляйте как есть.
`;
}

/** Links to files of the repository mean nothing inside a project: their text stays. */
const withoutRepoLinks = (md: string) => md.replace(/\[([^\]]+)\]\((?!https?:)[^)\s]+\)/g, '$1');
/** A document of docs/format as a part of FORMAT.md: its headings one level deeper, its status line out. */
const part = (md: string) =>
  withoutRepoLinks(md)
    .replace(/^Статус:.*\n+/m, '')
    .replace(/^Решения, на которых основан формат:.*\n+/m, '')
    .replace(/^(#{1,5}) /gm, '#$1 ')
    .trim();

export function formatMd(app: string): string {
  const colors = Object.entries(NODE_COLORS)
    .map(([id, hex]) => `| \`${id}\` | ${hex} |`)
    .join('\n');
  return `# Формат проекта HErPlan

Записано ${app}. Этот файл HErPlan обновляет сам при смене версии — не правьте его; описание правил для агентов — в \`AGENTS.md\` в корне проекта.

## Коротко

- Проект — обычная папка: \`project.json\`, \`data/\` (JSON), \`documents/\` (Markdown), \`assets/\` (картинки и файлы как есть).
- id — 16 знаков из \`0123456789abcdefghjkmnpqrstvwxyz\`. Узлы, созданные внешними инструментами, могут иметь свои id (например \`geo-rm-kel_1\`): HErPlan открывает и сохраняет их как есть. Внутри файла id не повторяются.
- JSON читается с любым отступом, с BOM и без, с CRLF и LF. Неизвестные поля и ключи front matter сохраняются.
- Файл, который владелец не правил в HErPlan, HErPlan не переписывает.

## Документы: что поддерживает Markdown

- GFM: заголовки, списки, цитаты, код и блоки кода, таблицы, зачёркивание, картинки \`![подпись](assets/…)\`, веб-ссылки.
- Чек-листы: \`- [ ] задача\`, \`- [x] сделано\`.
- Ссылки на объекты проекта: \`[[doc:<id>|Название]]\`, \`[[ent:<id>|Имя]]\`, \`[[node:<граф>/<узел>|Название]]\`, \`[[asset:<путь>|файл]]\`; живое значение поля карточки \`{{ent:<id>.<поле>}}\`.
- С 1.0 — короткие ссылки: \`[[<id документа>]]\`, \`[[<id документа>#<якорь>]]\`, \`[[Название документа#Название раздела]]\` (нумерация раздела вроде «4.2.» и регистр не важны), \`[[<id графа>/<id узла>]]\`; \`|подпись\` после цели — необязательно. HErPlan показывает текущее название документа и раздела. Ссылка на несуществующий документ или раздел показывается красным.
- Якорь раздела: \`## 4.2. Статус переноса {#k3f9qz}\` — в конце заголовка, буквы, цифры, \`-\` и \`_\`. HErPlan прячет его в редакторе, добавляет заголовкам без якоря при правке документа и не меняет при переименовании и перенумерации.
- С 1.0 — числа из игры: \`{{cfg.ap_regen_per_tact}}\` (ключ — слова через точку). HErPlan показывает значение из \`data/game_values.json\`, при наведении — откуда оно и когда выгружено; неизвестный ключ показывается красным и попадает в \`check\`. В файле остаётся \`{{…}}\`.
- Поля документа во front matter (все, кроме \`herplan-id\`, необязательные):

\`\`\`yaml
---
herplan-id: dz5tc8k2m7qx4w9r
title: Диздок TactiCall
summary: Обзор игры — столпы, механики, вещи, враги, сюжет, демо.
status: draft            # draft — черновик, approved — утверждено, outdated — устарело
tags: [диздок, обзор]
updated-by: claude       # кто правил последним; правка в HErPlan ставит owner
---
\`\`\`

## Цвета узлов, рамок и связей (\`color\`)

| id | цвет |
| --- | --- |
${colors}

Без \`color\` (или \`null\`) — цвет вида узла по умолчанию. Другие значения HErPlan читает, но рисует цветом по умолчанию.

## Иконки узлов (\`icon\`)

${NODE_ICON_IDS.map((i) => `\`${i}\``).join(', ')}.

## Виды графов и узлов

- Виды графов (\`kind\`): ${GRAPH_KINDS.map((k) => `\`${k}\``).join(', ')}. Карта проекта — один граф \`projectMap\`.
- Узлы сценария: ${NODE_KINDS.story.map((k) => `\`${k}\``).join(', ')}.
- Узлы карты проекта: ${NODE_KINDS.map.map((k) => `\`${k}\``).join(', ')}.
- Порты: у большинства узлов \`in\` (слева), \`out\` (справа), \`top\`, \`bottom\`. У выбора каждый вариант — свой выход (\`port\` = id варианта), у условия — \`yes\` и \`no\`, у «Отдать вещь» — \`given\`, \`cancel\`, \`empty\`; реплика диалога может иметь выход «перебили» (\`port\` = id реплики). \`start\` только отдаёт связи, \`end\` и \`jump\` только принимают.
- Группа (рамка): \`{ "id", "title", "x", "y", "w", "h", "color", "members": [id узлов] }\` — участники двигаются вместе с рамкой.

## Файлы, которые пишет только HErPlan

| файл | что это |
| --- | --- |
| \`.herplan/index.json\` | оглавление проекта для агентов (ниже) |
| \`.herplan/FORMAT.md\`, \`.herplan/schema/*.json\` | этот файл и схемы; обновляются при смене версии |
| \`.herplan/lock\` | пока проект открыт: \`pid\`, \`app\`, \`startedAt\`, \`unsaved\`, \`watching\`, \`ipc\` (\`port\` и \`token\` коннектора: herplan-cli передаёт через него правки открытому HErPlan) |
| \`.herplan/seen.json\` | файлы, изменённые снаружи и ещё не просмотренные владельцем; \`by\` — кто правил через коннектор |
| \`.herplan/render/\` | картинки графов, которые нарисовал \`render\` коннектора |
| \`.herplan/briefs.json\` | что было в задаче, документе, разделе, графе, узле, когда владелец нажал «Задание для Claude» (для «что изменилось с прошлого раза») |
| \`.herplan/migrations.json\`, \`.herplan/workspace.json\` | разовые преобразования и открытые вкладки |
| \`backups/\` | снимки проекта |
| \`AGENTS.md\` | пока в нём первая строка HErPlan |

### \`.herplan/index.json\`

\`\`\`json
{
  "format": "herplan-index",
  "version": 1,
  "generatedAt": "2026-12-21T10:00:00Z",
  "generatedBy": "HErPlan 1.0.0",
  "project": { "id": "…", "name": "…" },
  "documents": [
    { "id": "…", "title": "…", "path": "documents/….md", "status": "draft", "summary": "…", "tags": [],
      "updatedBy": "claude", "size": 63000,
      "headings": [ { "level": 2, "text": "5. Игровой процесс", "anchor": "k3f9qz", "line": 120 } ] }
  ],
  "graphs": [ { "id": "…", "kind": "projectMap", "name": "Карта проекта", "parent": null, "path": "data/graphs/….json", "nodes": 400, "edges": 120, "groups": 6 } ],
  "boards": [ { "id": "…", "name": "…", "path": "data/boards/….json", "lists": [ { "id": "…", "name": "…", "tasks": 2 } ] } ],
  "entities": [ { "id": "…", "type": "character", "name": "…", "path": "data/entities/….json" } ],
  "questions": [ { "id": "…", "title": "…", "status": "open", "askedBy": "claude", "path": "data/questions/….json" } ],
  "decisions": [ { "id": "…", "title": "…", "at": "…", "supersededBy": null, "path": "data/decisions/….json" } ],
  "checks": [ { "id": "…", "title": "…", "task": "…", "pending": 3, "broken": 0, "path": "data/checks/….json" } ],
  "assets": [ { "path": "assets/…", "size": 0 } ],
  "outsideChanges": [ { "path": "documents/….md", "change": "modified", "at": "…", "kind": "document", "id": "…", "by": "claude" } ]
}
\`\`\`

\`line\` — номер строки заголовка в файле, считая front matter. \`headings[].anchor\` — \`null\`, пока у заголовка нет якоря. \`outsideChanges\` — изменено снаружи и ещё не просмотрено владельцем (\`change\`: \`created\`, \`modified\`, \`deleted\`; \`by\` — если правил агент через коннектор).

## Что менялось

- 1.0.2 — свои варианты ответа у пунктов «что проверить»: \`options\`, \`answer\`, статус \`answered\` (\`data/checks/\`).
- 1.0 — агенты: экраны в Markdown только где нужны, файл не пишется без правки, \`.herplan/lock\`, снимки в хранилище по хешу, правки снаружи при открытой программе и \`.herplan/seen.json\`, \`AGENTS.md\`, этот файл и схемы, \`.herplan/index.json\`, поля документа во front matter, якоря разделов, короткие ссылки \`[[…]]\`, чек-листы; коннектор herplan-cli (проверка, картинки графов, MCP-сервер, \`ipc\` в lock); вопросы, решения, списки «что проверить» (\`data/questions/\`, \`data/decisions/\`, \`data/checks/\`), поля задач, список готового, числа из игры \`{{cfg.key}}\` и \`data/game_values.json\`, \`.herplan/briefs.json\`. \`formatVersion\` не менялся: проекты 1.0 открываются прежними версиями.
- 0.9 — рисунки (PNG с исходником), фигуры блок-схем, таблицы, графики и линии пером на карте проекта; 0.9.1 — текст в рисунках.
- 0.8 — диалоги для игры (см. «Формат диалогов» ниже), узел \`give\`, графы \`barks\`.
- 0.7 — учебный проект (\`tutorial\`).
- 0.6 — доски задач \`data/boards/\`.
- 0.5 — ссылки на файлы ресурсов и места ссылок.
- 0.4 — документы \`documents/\`, карта проекта.
- 0.3 — литературные приёмы (\`marks\`), переменные в тексте, \`data/assets.json\`.
- 0.2 — узлы сценария.

---

${part(projectFormat)}

---

${part(dialogueFormat)}
`;
}

/** Every file for agents this version writes, for a project called `name`. */
export function agentFiles(name: string, app: string): FileText[] {
  return [
    { path: AGENTS_FILE, text: agentsMd(name, app) },
    { path: FORMAT_FILE, text: formatMd(app) },
    ...schemaFiles(app),
  ];
}

/** The files to write: those that differ, and AGENTS.md only if it is missing or still HErPlan's own. */
export function agentFilesToWrite(wanted: FileText[], current: (path: string) => string | null): FileText[] {
  return wanted.filter((f) => {
    const now = current(f.path);
    if (f.path === AGENTS_FILE && now !== null && !now.replace(/^\uFEFF/, '').startsWith(AGENTS_MARK)) return false;
    return now !== f.text;
  });
}
