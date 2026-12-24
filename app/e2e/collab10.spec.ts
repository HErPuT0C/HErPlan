import { expect, test, type Page } from '@playwright/test';
import { allFiles } from '../src/core/project/files';
import { sampleProject } from '../src/story/sample';

// 1.0 (spec "ИИ-агенты", stage 5): an agent asks, the owner answers with a click and the answer becomes a
// decision; the agent leaves a list of what to check in the game; numbers from the game in documents; fields
// of tasks and "A task for Claude".

type Files = Record<string, string>;

const DOC = [
  '---',
  'herplan-id: d-fight',
  '---',
  '# Бой {#top001}',
  '',
  'За такт приходит {{cfg.ap_regen}} ОД, а броня режет {{cfg.no_such}}.',
  '',
  '## Броня {#arm001}',
  '',
  'Снижает урон.',
  '',
].join('\n');

const VALUES = JSON.stringify({
  source: 'scr_config',
  exportedAt: '2026-12-20T08:00:00Z',
  values: { 'cfg.ap_regen': 2 },
});

const BOARD = JSON.stringify({
  id: 'bd-plan',
  name: 'План',
  order: 0,
  lists: [
    { id: 'ls-todo', name: 'Сделать', tasks: [] },
    { id: 'ls-done', name: 'Готово', tasks: [], done: true },
  ],
  trash: [],
});

async function open(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem(
      'herplan.web.settings.v1',
      JSON.stringify({ locale: 'ru', canvasHintsOpen: false, tourSeen: true }),
    );
  });
  await page.reload();
  await page.getByRole('button', { name: 'Создать проект' }).click();
  await page.getByLabel('Название').fill('Совместно');
  await page.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(page.getByRole('button', { name: /Сценарий/ })).toBeVisible();
  await page.getByRole('button', { name: 'Закрыть проект' }).click();
  await expect(page.getByRole('button', { name: 'Создать проект' })).toBeVisible();
  const files = [
    ...allFiles(sampleProject()).filter((f) => f.path !== 'project.json'),
    { path: 'documents/Бой.md', text: DOC },
    { path: 'data/game_values.json', text: VALUES },
    { path: 'data/boards/bd-plan.json', text: BOARD },
  ];
  await page.evaluate((list) => {
    const fs = JSON.parse(localStorage.getItem('herplan.web.fs.v1') ?? '{}') as { files: Files };
    const meta = Object.keys(fs.files).find((p) => p.endsWith('/project.json'))!;
    const dir = meta.slice(0, -'/project.json'.length);
    for (const f of list) fs.files[`${dir}/${f.path}`] = f.text;
    localStorage.setItem('herplan.web.fs.v1', JSON.stringify(fs));
  }, files);
  await page.reload();
  await page
    .getByRole('button', { name: /Совместно/ })
    .first()
    .click();
  await expect(page.getByRole('button', { name: /Документы/ })).toBeVisible();
  return { errors };
}

async function projectFiles(page: Page): Promise<Files> {
  return page.evaluate(() => {
    const fs = JSON.parse(localStorage.getItem('herplan.web.fs.v1') ?? '{}') as { files: Files };
    const meta = Object.keys(fs.files).find((p) => p.endsWith('/project.json'))!;
    const dir = meta.slice(0, -'project.json'.length);
    const out: Files = {};
    for (const [p, t] of Object.entries(fs.files)) if (p.startsWith(dir)) out[p.slice(dir.length)] = t;
    return out;
  });
}

const inFolder = async (page: Page, folder: string) =>
  Object.entries(await projectFiles(page))
    .filter(([p]) => p.startsWith(folder))
    .map(([, text]) => JSON.parse(text) as Record<string, unknown>);

/** The autosave writes a few seconds after the last change. */
const SAVED = { timeout: 20_000 };

type Reply = { ok: boolean; result: Record<string, unknown>; error: { code: string } };

async function agent(page: Page, tool: string, args: unknown): Promise<Reply> {
  return page.evaluate(
    async ([name, a]) => {
      const fs = JSON.parse(localStorage.getItem('herplan.web.fs.v1') ?? '{}') as { files: Files };
      const meta = Object.keys(fs.files).find((k) => k.endsWith('/project.json'))!;
      const dir = meta.slice(0, -'/project.json'.length);
      const test = (
        window as unknown as { herplanTest: { agent: (d: string, t: string, a: unknown) => Promise<Reply> } }
      ).herplanTest;
      return test.agent(dir, name as string, a);
    },
    [tool, args] as const,
  );
}

test('an agent asks, the owner answers with a click, the decision marks the section; points to check (1.0, 7.1–7.3)', async ({
  page,
}) => {
  const { errors } = await open(page);
  const asked = await agent(page, 'ask', {
    title: 'Броня снижает урон вдвое?',
    body: 'Сейчас — на треть.',
    options: [{ text: 'Да, вдвое' }, { text: 'Оставить треть' }],
    recommended: 'b',
    links: [{ kind: 'document', id: 'd-fight', anchor: 'arm001' }],
    author: 'claude',
  });
  expect(asked.ok).toBe(true);
  const checks = await agent(page, 'create_checks', {
    title: 'Броня в бою',
    items: ['Надеть шлем', 'Получить удар'],
    author: 'claude',
  });
  expect(checks.ok).toBe(true);

  // The dashboard says what waits for the owner.
  const card = page.getByRole('button', { name: /Совместная работа/ });
  await expect(card).toContainText('3 ждут вас');
  await card.click();
  const tabs = page.getByRole('tablist', { name: 'Совместная работа' });
  await expect(tabs.getByRole('tab', { name: 'Вопросы · 1' })).toBeVisible();
  const question = page.getByRole('article', { name: 'Броня снижает урон вдвое?' });
  await expect(question.getByRole('button', { name: 'Бой › Броня' })).toBeVisible();
  await expect(question.getByRole('radio', { name: /Оставить треть/ })).toContainText('рекомендую');
  await question.getByRole('radio', { name: /Да, вдвое/ }).click();
  await question.getByLabel('Комментарий (необязательно)').fill('и только для шлемов');
  await expect(question.getByRole('checkbox', { name: 'Записать как решение' })).toBeChecked();
  await question.getByRole('button', { name: 'Ответить' }).click();
  await expect(tabs.getByRole('tab', { name: 'Вопросы', exact: true })).toBeVisible();
  await expect.poll(async () => (await inFolder(page, 'data/questions/'))[0]?.status, SAVED).toBe('answered');
  const [saved] = await inFolder(page, 'data/questions/');
  expect(saved.answer).toMatchObject({ option: 'a', text: 'и только для шлемов', by: 'owner' });
  await expect.poll(async () => (await inFolder(page, 'data/decisions/')).length, SAVED).toBe(1);
  const [decision] = await inFolder(page, 'data/decisions/');
  expect(decision).toMatchObject({
    title: 'Броня снижает урон вдвое?',
    body: 'Да, вдвое. и только для шлемов',
    question: saved.id,
    links: [{ kind: 'document', id: 'd-fight', anchor: 'arm001' }],
  });
  // The agent sees the answer.
  const answered = await agent(page, 'questions', { status: 'answered' });
  expect(JSON.stringify(answered.result)).toContain('и только для шлемов');

  // Decisions: the list, and the section of the document carries a mark.
  await tabs.getByRole('tab', { name: 'Решения' }).click();
  await expect(page.getByRole('article', { name: 'Броня снижает урон вдвое?' })).toContainText('и только для шлемов');
  await page
    .getByRole('article', { name: 'Броня снижает урон вдвое?' })
    .getByRole('button', { name: 'Бой › Броня' })
    .click();
  const text = page.getByLabel('Текст документа');
  await expect(text.locator('h2', { hasText: 'Броня' }).locator('.doc-decisions-mark')).toHaveText('1 решение');
  await expect(page.locator('.doc-head .doc-decisions')).toContainText('1 решение');

  // Numbers from the game: the value, its source on hover; an unknown key is red. The file keeps {{…}}.
  const value = text.locator('[data-value="cfg.ap_regen"]');
  await expect(value).toHaveText('2');
  await expect(value).toHaveAttribute('title', /scr_config/);
  await expect(text.locator('[data-value="cfg.no_such"]')).toHaveClass(/doc-embed-missing/);
  expect((await projectFiles(page))['documents/Бой.md']).toBe(DOC);
  const problems = await agent(page, 'check', {});
  expect(JSON.stringify(problems.result)).toContain('cfg.no_such');

  // What to check: works, broken with a note.
  await text.locator('.doc-decisions-mark').click();
  await page.getByRole('tablist', { name: 'Совместная работа' }).getByRole('tab', { name: 'Проверить · 2' }).click();
  const list = page.getByRole('article', { name: 'Броня в бою' });
  await list.getByRole('group', { name: 'Надеть шлем' }).getByRole('button', { name: 'Работает' }).click();
  await list.getByRole('group', { name: 'Получить удар' }).getByRole('button', { name: 'Сломано' }).click();
  await list.getByLabel('Заметка к пункту «Получить удар»').fill('урон не меняется');
  await expect(list).toContainText('проверено 2 из 2');
  await expect
    .poll(async () => JSON.stringify((await inFolder(page, 'data/checks/'))[0]?.items), SAVED)
    .toContain('урон не меняется');
  const [points] = await inFolder(page, 'data/checks/');
  expect(points.items).toMatchObject([
    { text: 'Надеть шлем', status: 'works' },
    { text: 'Получить удар', status: 'broken', note: 'урон не меняется' },
  ]);

  // The agent's own answers instead of the two (1.0.2), and the cross in the corner to skip a point.
  const tuned = await agent(page, 'create_checks', {
    title: 'Скорость боя',
    items: [
      { text: 'Удар мечом', options: ['Медленно', { text: 'В самый раз', means: 'works' }, 'Быстро'] },
      'Перекат',
    ],
    author: 'claude',
  });
  expect(tuned.ok).toBe(true);
  const speed = page.getByRole('article', { name: 'Скорость боя' });
  const hit = speed.getByRole('listitem').filter({ hasText: 'Удар мечом' });
  const roll = speed.getByRole('listitem').filter({ hasText: 'Перекат' });
  await expect(hit.getByRole('group').getByRole('button')).toHaveText(['Медленно', 'В самый раз', 'Быстро']);
  await expect(roll.getByRole('group').getByRole('button')).toHaveText(['Работает', 'Сломано']);
  await hit.getByRole('button', { name: 'Быстро' }).click();
  await expect(hit.getByRole('button', { name: 'Быстро' })).toHaveAttribute('aria-pressed', 'true');
  await roll.getByRole('button', { name: 'Пропустить пункт' }).click();
  await expect(roll.getByRole('group')).toHaveCount(0);
  await expect(speed).toContainText('проверено 2 из 2');
  await roll.getByRole('button', { name: 'Вернуть пункт' }).click();
  await expect(speed).toContainText('проверено 1 из 2');
  await roll.getByRole('button', { name: 'Пропустить пункт' }).click();
  const seen = await agent(page, 'checks', { status: 'all' });
  expect(
    (seen.result as unknown as { title: string; items: unknown[] }[]).find((l) => l.title === 'Скорость боя'),
  ).toMatchObject({
    counts: { answered: 1, skipped: 1, pending: 0 },
    items: [{ status: 'answered', answer: 'c' }, { status: 'skipped' }],
  });
  // Nothing of this is marked "changed outside".
  await expect(page.getByRole('button', { name: /Изменено снаружи/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('fields of a task and "A task for Claude" with what changed since last time (1.0, 7.4)', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { errors } = await open(page);
  await page.getByRole('button', { name: /Задачи/ }).click();
  await expect(page.locator('.tasks-list').first()).toBeVisible();
  const board = 'bd-plan';
  const made = await agent(page, 'create_task', {
    board,
    title: 'Броня',
    assignee: 'claude',
    links: [{ kind: 'document', id: 'd-fight', anchor: 'arm001' }],
    author: 'claude',
  });
  expect(made.ok).toBe(true);
  const card = page.locator('.task-card', { hasText: 'Броня' });
  await expect(card).toContainText('claude');
  await card.click();
  const dialog = page.getByRole('dialog', { name: 'Задача' });
  await expect(dialog.getByLabel('Исполнитель')).toHaveValue('claude');
  await expect(dialog.getByRole('button', { name: 'Бой › Броня', exact: true })).toBeVisible();
  await dialog.getByLabel('Статус').selectOption('doing');
  await dialog.getByRole('textbox', { name: 'Что сделано' }).fill('Шлем режет урон');

  await dialog.getByRole('button', { name: 'Задание для Claude' }).click();
  const first = await page.evaluate(() => navigator.clipboard.readText());
  expect(first).toContain(`Задача «Броня» (id ${String(made.result.id)}, статус: в работе)`);
  expect(first).toContain(`файл data/boards/${board}.json`);
  expect(first).toContain('Задание впервые.');
  await dialog.getByRole('textbox', { name: 'Что сделано' }).fill('Шлем режет урон вдвое');
  await dialog.getByRole('button', { name: 'Задание для Claude' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('изменилось: что сделано');
  await dialog.getByRole('button', { name: 'Готово' }).click();

  await expect
    .poll(async () => JSON.stringify(await inFolder(page, 'data/boards/')), SAVED)
    .toContain('Шлем режет урон вдвое');
  const [saved] = await inFolder(page, 'data/boards/');
  const task = (saved.lists as { tasks: Record<string, unknown>[] }[])[0].tasks[0];
  expect(task).toMatchObject({ assignee: 'claude', status: 'doing', result: 'Шлем режет урон вдвое' });
  expect(typeof task.updatedAt).toBe('string');
  expect(Object.keys(JSON.parse((await projectFiles(page))['.herplan/briefs.json']).briefs)).toEqual([
    `task:${String(made.result.id)}`,
  ]);
  expect(errors).toEqual([]);
});
