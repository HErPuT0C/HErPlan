import { expect, test, type Page } from '@playwright/test';
import { allFiles } from '../src/core/project/files';
import { sampleProject } from '../src/story/sample';

// 1.0 (spec "ИИ-агенты"): HErPlan and AI agents work on one project folder. Opening a project changes no file;
// a document is written only where it was edited; escapes are written only where they are needed.

type Files = Record<string, string>;

const AGENT_DOC = [
  '---',
  'herplan-id: d-agent',
  'title: Комната kel',
  'tags: [geo, rm_kel_1]',
  '---',
  '# Комната rm\\_kel\\_1',
  '',
  'Первый абзац про \\[есть\\] и a\\*b, ~5 минут.',
  '',
  '* пункт один',
  '* пункт два',
  '',
  '',
  '',
  '|a|b|',
  '|-|-|',
  '|1|2|',
  '',
  '- [x] сделано',
  '- [ ] задача',
  '',
  '```',
  'D:\\gamak\\TactGameTest\\_tools',
  '```',
  '',
].join('\n');

// Written by another tool on Windows: CRLF, no front matter, no escapes.
const WINDOWS_DOC = ['# Заметки', '', 'Строка с текстом.', '', '|x|y|', '|-|-|', '|1|2|', ''].join('\r\n');

async function openWithDocs(
  page: Page,
  tweak: (data: ReturnType<typeof sampleProject>) => void = () => undefined,
  more: { path: string; text: string }[] = [],
) {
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
  await page.getByLabel('Название').fill('Агенты');
  await page.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(page.getByRole('button', { name: /Сценарий/ })).toBeVisible();
  // Closed first, so that nothing the open project writes overwrites the files put in below.
  await page.getByRole('button', { name: 'Закрыть проект' }).click();
  await expect(page.getByRole('button', { name: 'Создать проект' })).toBeVisible();
  const data = sampleProject();
  tweak(data);
  const sample = allFiles(data).filter((f) => f.path !== 'project.json');
  const extra = [
    { path: 'documents/Агент.md', text: AGENT_DOC },
    { path: 'documents/Заметки.md', text: WINDOWS_DOC },
    ...more,
  ];
  await page.evaluate(
    (files) => {
      const fs = JSON.parse(localStorage.getItem('herplan.web.fs.v1') ?? '{}') as { files: Files };
      const meta = Object.keys(fs.files).find((p) => p.endsWith('/project.json'))!;
      const dir = meta.slice(0, -'/project.json'.length);
      // As a project of HErPlan 0.9: no snapshots, no marks of 1.0.
      for (const p of Object.keys(fs.files)) {
        if (p.startsWith(`${dir}/data/`) || p.startsWith(`${dir}/backups/`) || p.startsWith(`${dir}/.herplan/`)) {
          delete fs.files[p];
        }
      }
      for (const f of files) fs.files[`${dir}/${f.path}`] = f.text;
      localStorage.setItem('herplan.web.fs.v1', JSON.stringify(fs));
    },
    [...sample, ...extra],
  );
  await page.reload();
  await page
    .getByRole('button', { name: /Агенты/ })
    .first()
    .click();
  await expect(page.getByRole('button', { name: /Документы/ })).toBeVisible();
  return { errors };
}

/** The files of the project, relative to its folder. */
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

const content = (files: Files) =>
  Object.fromEntries(Object.entries(files).filter(([p]) => !p.startsWith('.herplan/') && !p.startsWith('backups/')));

test('opening and looking through a project changes no file; escapes cleaned once after a snapshot (1.0)', async ({
  page,
}) => {
  const { errors } = await openWithDocs(page);
  // The one-time cleanup: the escapes that change nothing are gone, the rest of the file is as it was.
  await expect.poll(async () => (await projectFiles(page))['.herplan/migrations.json'] ?? '').toContain('escapes');
  let files = await projectFiles(page);
  const agent = files['documents/Агент.md'];
  expect(agent).toBe(
    AGENT_DOC.replace('rm\\_kel\\_1', 'rm_kel_1').replace('\\[есть\\]', '[есть]').replace('a\\*b', 'a*b'),
  );
  expect(files['documents/Заметки.md']).toBe(WINDOWS_DOC);
  // A snapshot was made on start, before the cleanup.
  expect(Object.keys(files).some((p) => p.startsWith('backups/auto/') && p.endsWith('.zip'))).toBe(true);

  const before = content(files);
  // Everything opened, nothing changed: the documents, the story, the world.
  await page.getByRole('button', { name: /Документы/ }).click();
  const tree = page.getByRole('navigation', { name: 'Документы' });
  for (const name of ['Агент', 'Заметки']) {
    await tree.getByRole('button', { name, exact: true }).click();
    await expect(page.getByLabel('Текст документа')).toBeVisible();
    await page.getByLabel('Текст документа').click();
  }
  await expect(page.getByLabel('Текст документа')).toContainText('Строка с текстом');
  for (const editor of [/Сценарий/, /База данных|Мир/]) {
    await page.getByRole('tab', { name: 'Дом' }).click();
    await page.getByRole('button', { name: editor }).first().click();
    await page.waitForTimeout(800);
  }
  await page.keyboard.press('Control+S');
  await page.waitForTimeout(6500);
  files = await projectFiles(page);
  expect(content(files)).toEqual(before);
  expect(errors).toEqual([]);
});

test('an edit of one paragraph leaves the other blocks of the file byte for byte (1.0)', async ({ page }) => {
  const { errors } = await openWithDocs(page);
  await expect.poll(async () => (await projectFiles(page))['.herplan/migrations.json'] ?? '').toContain('escapes');
  const original = (await projectFiles(page))['documents/Агент.md'];
  await page.getByRole('button', { name: /Документы/ }).click();
  await page.getByRole('navigation', { name: 'Документы' }).getByRole('button', { name: 'Агент', exact: true }).click();
  await page.getByLabel('Текст документа').getByText('Первый абзац').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Дописано rm_x_2 и [ок].');
  await page.keyboard.press('Control+S');
  // Written for an edit: the heading gets its anchor (hidden in the editor) and the front matter says who
  // edited it (1.0, 5.3, 5.4); everything else stays as it was.
  await expect.poll(async () => (await projectFiles(page))['documents/Агент.md']).toContain('Дописано');
  const anchor = /^# Комната rm_kel_1 \{#([0-9a-z]{6})\}$/m.exec((await projectFiles(page))['documents/Агент.md'])?.[1];
  expect(anchor).toBeTruthy();
  expect((await projectFiles(page))['documents/Агент.md']).toBe(
    original
      .replace('~5 минут.', '~5 минут. Дописано rm_x_2 и [ок].')
      .replace('tags: [geo, rm_kel_1]\n', 'tags: [geo, rm_kel_1]\nupdated-by: owner\n')
      .replace('# Комната rm_kel_1\n', `# Комната rm_kel_1 {#${anchor}}\n`),
  );
  await expect(page.getByLabel('Текст документа').getByRole('heading', { level: 1 })).toHaveText('Комната rm_kel_1');

  // The checklist: a box ticked in the editor is written as "- [x]", and nothing else moves.
  const now = (await projectFiles(page))['documents/Агент.md'];
  await page.getByRole('checkbox').nth(1).check();
  await page.keyboard.press('Control+S');
  await expect
    .poll(async () => (await projectFiles(page))['documents/Агент.md'])
    .toBe(now.replace('- [ ] задача', '- [x] задача'));
  // The other document was not touched.
  expect((await projectFiles(page))['documents/Заметки.md']).toBe(WINDOWS_DOC);
  expect(errors).toEqual([]);
});

/** Another program writes a file of the open project (the web build plays it). */
async function writeOutside(page: Page, path: string, text: string | null) {
  await page.evaluate(
    ([p, t]) => {
      const fs = JSON.parse(localStorage.getItem('herplan.web.fs.v1') ?? '{}') as { files: Files };
      const meta = Object.keys(fs.files).find((k) => k.endsWith('/project.json'))!;
      const dir = meta.slice(0, -'/project.json'.length);
      const test = (
        window as unknown as { herplanTest: { writeOutside: (d: string, p: string, t: string | null) => void } }
      ).herplanTest;
      test.writeOutside(dir, p as string, t);
    },
    [path, text] as const,
  );
}

test('a file changed outside comes in by itself, is marked, shows its difference and rolls back (1.0, 4.1, 4.3)', async ({
  page,
}) => {
  const { errors } = await openWithDocs(page);
  await expect.poll(async () => (await projectFiles(page))['.herplan/migrations.json'] ?? '').toContain('escapes');
  const original = (await projectFiles(page))['documents/Агент.md'];
  await page.getByRole('button', { name: /Документы/ }).click();
  const tree = page.getByRole('navigation', { name: 'Документы' });
  await tree.getByRole('button', { name: 'Агент', exact: true }).click();
  const text = page.getByLabel('Текст документа');
  await expect(text).toContainText('Первый абзац');

  // An agent rewrites a paragraph: the open document shows it without a question.
  await writeOutside(page, 'documents/Агент.md', original.replace('Первый абзац', 'Абзац агента'));
  await expect(text).toContainText('Абзац агента');
  await expect(page.getByRole('button', { name: 'Изменено снаружи: 1' })).toBeVisible();
  await expect(
    tree.getByRole('button', { name: /^Агент/ }).getByRole('img', { name: 'Изменено снаружи' }),
  ).toBeVisible();
  // A document an agent made appears without being registered anywhere.
  await writeOutside(page, 'documents/Мир/Келья.md', '# Келья\n\nНаписано агентом.\n');
  await expect(tree.getByRole('button', { name: /^Келья/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Изменено снаружи: 2' })).toBeVisible();

  // The difference, then back to the version seen before.
  await page.getByRole('button', { name: 'Изменено снаружи: 2' }).click();
  const dialog = page.getByRole('dialog', { name: 'Изменено снаружи' });
  const row = dialog.getByRole('listitem').filter({ hasText: 'Агент.md' });
  await row.getByRole('button', { name: 'Разница' }).click();
  const diff = dialog.getByRole('region', { name: 'Что изменилось в «Агент.md»' });
  await expect(diff.locator('.diff-removed')).toContainText('Первый абзац');
  await expect(diff.locator('.diff-added')).toContainText('Абзац агента');
  await row.getByRole('button', { name: 'Откатить' }).click();
  await expect(dialog.getByRole('listitem')).toHaveCount(1);
  await expect.poll(async () => (await projectFiles(page))['documents/Агент.md']).toBe(original);
  // The new document is accepted: the mark goes, the file stays.
  await dialog.getByRole('button', { name: 'Принять', exact: true }).click();
  await expect(dialog.getByRole('listitem')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Закрыть' }).last().click();
  await expect(page.getByRole('button', { name: /Изменено снаружи/ })).toHaveCount(0);
  await expect(text).toContainText('Первый абзац');
  expect((await projectFiles(page))['documents/Мир/Келья.md']).toContain('Написано агентом');
  expect(JSON.parse((await projectFiles(page))['.herplan/seen.json']).files).toEqual({});
  expect(errors).toEqual([]);
});

test('a document changed here and outside at once: merged by blocks on request (1.0, 4.2)', async ({ page }) => {
  const { errors } = await openWithDocs(page);
  await expect.poll(async () => (await projectFiles(page))['.herplan/migrations.json'] ?? '').toContain('escapes');
  const original = (await projectFiles(page))['documents/Агент.md'];
  await page.getByRole('button', { name: /Документы/ }).click();
  await page.getByRole('navigation', { name: 'Документы' }).getByRole('button', { name: 'Агент', exact: true }).click();
  // Typed, not yet saved (autosave waits five seconds).
  await page.getByLabel('Текст документа').getByText('Первый абзац').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Моя правка.');
  await writeOutside(page, 'documents/Агент.md', original.replace('# Комната rm_kel_1', '# Комната rm_kel_1 (агент)'));
  const dialog = page.getByRole('dialog', { name: 'Файл изменён и здесь, и снаружи' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Правки не пересекаются');
  await dialog.getByRole('button', { name: 'Объединить' }).click();
  await expect(page.getByLabel('Текст документа')).toContainText('(агент)');
  await expect(page.getByLabel('Текст документа')).toContainText('Моя правка.');
  await page.keyboard.press('Control+S');
  await expect
    .poll(async () => (await projectFiles(page))['documents/Агент.md'])
    .toBe(
      original
        .replace('tags: [geo, rm_kel_1]\n', 'tags: [geo, rm_kel_1]\nupdated-by: owner\n')
        .replace('# Комната rm_kel_1', '# Комната rm_kel_1 (агент)')
        .replace('~5 минут.', '~5 минут. Моя правка.'),
    );
  expect(errors).toEqual([]);
});

test('files for agents, the index, fields of a document, links to sections and what links here (1.0, 5.1–5.4)', async ({
  page,
}) => {
  const linking = [
    '---',
    'herplan-id: d-plan',
    '---',
    '# План',
    '',
    'См. [[Комната kel#Комната rm_kel_1]] и [[d-agent]].',
    '',
  ].join('\n');
  const { errors } = await openWithDocs(page, () => undefined, [{ path: 'documents/План.md', text: linking }]);
  // Written when the project opened: AGENTS.md, FORMAT.md, the schemas and the index.
  await expect.poll(async () => (await projectFiles(page))['.herplan/index.json'] ?? '').toContain('d-agent');
  const files = await projectFiles(page);
  expect(files['AGENTS.md']).toContain('.herplan/lock');
  expect(files['.herplan/FORMAT.md']).toContain('shape-diamond');
  expect(Object.keys(files).filter((p) => p.startsWith('.herplan/schema/'))).toHaveLength(9);
  const index = JSON.parse(files['.herplan/index.json']);
  expect(index.documents.find((d: { id: string }) => d.id === 'd-agent')).toMatchObject({
    title: 'Комната kel',
    path: 'documents/Агент.md',
    tags: ['geo', 'rm_kel_1'],
    headings: [{ level: 1, text: 'Комната rm_kel_1', anchor: null, line: 6 }],
  });
  // Opening wrote no content file: the documents are as they were.
  expect(files['documents/План.md']).toBe(linking);

  // A link by title shows the document and the section as they are called now; a click opens it.
  await page.getByRole('button', { name: /Документы/ }).click();
  const tree = page.getByRole('navigation', { name: 'Документы' });
  await tree.getByRole('button', { name: /^План/ }).click();
  const text = page.getByLabel('Текст документа');
  await expect(text.locator('[data-wiki]').first()).toHaveText('Комната kel › Комната rm_kel_1');
  await expect(text.locator('[data-wiki]').nth(1)).toHaveText('Комната kel');
  await text.locator('[data-wiki]').first().click();
  await expect(page.getByLabel('Название документа')).toHaveValue('Агент');
  // What links here, by section.
  const back = page.getByRole('region', { name: 'Ссылаются на этот документ' });
  await expect(
    back.getByRole('group', { name: 'Раздел «Комната rm_kel_1»' }).getByRole('button', { name: 'План' }),
  ).toBeVisible();

  // The status and the summary go into the front matter; an outdated document is dimmed in the list.
  await page.getByLabel('Статус').selectOption({ label: 'Устарело' });
  await page.getByLabel('Кратко о документе').fill('Комната келий');
  await page.getByLabel('Кратко о документе').press('Enter');
  await page.keyboard.press('Control+S');
  await expect.poll(async () => (await projectFiles(page))['documents/Агент.md']).toContain('status: outdated');
  const agent = (await projectFiles(page))['documents/Агент.md'];
  expect(agent).toContain('summary: Комната келий');
  expect(agent).toContain('updated-by: owner');
  // Only the front matter changed: the body is as the agent wrote it.
  const before = files['documents/Агент.md'];
  expect(agent.slice(agent.indexOf('# Комната'))).toBe(before.slice(before.indexOf('# Комната')));
  await expect(tree.getByRole('button', { name: /^Агент/ })).toHaveClass(/docs-item-outdated/);
  await expect
    .poll(
      async () =>
        JSON.parse((await projectFiles(page))['.herplan/index.json']).documents.find(
          (d: { id: string }) => d.id === 'd-agent',
        ).status,
    )
    .toBe('outdated');
  expect(errors).toEqual([]);
});

test('deleting a line a condition mentions asks first and shows where (1.0, 5.5)', async ({ page }) => {
  const { errors } = await openWithDocs(page, (data) => {
    const g = data.graphs['g-ch1'] as unknown as { nodes: { id: string; options?: { condition: string }[] }[] };
    g.nodes.find((n) => n.id === 'a-choice')!.options![0].condition = 'видел(l2)';
  });
  await page.getByRole('tab', { name: 'Дом' }).click();
  await page.getByRole('button', { name: /Сценарий/ }).click();
  const chapter = page.locator('.cnode', { hasText: 'Глава 1. Мельница' }).first();
  await chapter.locator('.cnode-head').click();
  await page.keyboard.press('Enter');
  await expect(page.locator('.story-crumb-btn', { hasText: 'Глава 1. Мельница' })).toBeVisible();
  await page.getByRole('application', { name: 'Холст' }).focus();
  await page.keyboard.press('Control+f');
  const search = page.getByRole('textbox', { name: 'Поиск по холсту (Ctrl+F)' });
  await search.fill('Встреча');
  await search.press('Enter');
  await search.press('Escape');
  await page.locator('.cnode', { hasText: 'Встреча' }).first().locator('.cnode-head').click();
  await page.getByRole('button', { name: 'Открыть реплику 2 в окне' }).click();
  const win = page.getByRole('dialog', { name: /^Реплика 2/ });
  await win.getByRole('button', { name: 'Удалить реплику' }).click();
  const warn = page.getByRole('dialog', { name: 'На это ссылаются' });
  await expect(warn).toContainText('Вариант «Помочь с мешками»');
  await expect(warn).toContainText('условие');
  await expect(warn).toContainText('видел(l2)');
  await warn.getByRole('button', { name: 'Отмена' }).click();
  await expect(warn).toHaveCount(0);
  await expect(win.getByRole('textbox', { name: 'Реплика 2', exact: true })).toHaveValue(
    'Над дверью висит старое ружьё.',
  );
  // Deleted anyway when asked.
  await win.getByRole('button', { name: 'Удалить реплику' }).click();
  await warn.getByRole('button', { name: 'Удалить всё равно' }).click();
  await expect(page.locator('.cnode', { hasText: 'Встреча' }).first()).not.toContainText('старое ружьё');
  expect(errors).toEqual([]);
});

// What the tools answer, loosely: the test reads only a few fields.
type Reply = {
  ok: boolean;
  result: { rev: string; graphs: { id: string; kind: string }[]; nodes: { id: string }[] };
  error: { code: string };
};

async function agent(page: Page, tool: string, args: unknown): Promise<Reply> {
  return page.evaluate(
    async ([name, a]) => {
      const fs = JSON.parse(localStorage.getItem('herplan.web.fs.v1') ?? '{}') as { files: Files };
      const meta = Object.keys(fs.files).find((k) => k.endsWith('/project.json'))!;
      const dir = meta.slice(0, -'/project.json'.length);
      const test = (
        window as unknown as {
          herplanTest: { agent: (d: string, t: string, a: unknown) => Promise<Reply> };
        }
      ).herplanTest;
      return test.agent(dir, name as string, a);
    },
    [tool, args] as const,
  );
}

test('an agent through the connector: the edit shows at once, is marked with its name and undone with Ctrl+Z (1.0, 6.4)', async ({
  page,
}) => {
  const { errors } = await openWithDocs(page);
  await page.getByRole('button', { name: /Документы/ }).click();
  const tree = page.getByRole('navigation', { name: 'Документы' });
  await tree.getByRole('button', { name: 'Агент', exact: true }).click();
  const text = page.getByLabel('Текст документа');
  await expect(text).toContainText('Первый абзац');

  await expect.poll(async () => (await projectFiles(page))['.herplan/migrations.json'] ?? '').toContain('escapes');
  const before = (await projectFiles(page))['documents/Агент.md'];
  const read = await agent(page, 'read_doc', { id: 'd-agent' });
  expect(read.ok).toBe(true);
  const stale = await agent(page, 'write_doc', {
    id: 'd-agent',
    mode: 'append',
    text: 'Не должно попасть.',
    base_rev: 'old',
    author: 'claude',
  });
  expect(stale.error.code).toBe('stale');
  const written = await agent(page, 'write_doc', {
    id: 'd-agent',
    mode: 'append',
    text: '## Итоги\n\nДописано агентом.',
    base_rev: read.result.rev,
    author: 'claude',
  });
  expect(written.ok).toBe(true);
  await expect(text).toContainText('Дописано агентом');
  await expect.poll(async () => (await projectFiles(page))['documents/Агент.md']).toContain('Дописано агентом');
  const file = (await projectFiles(page))['documents/Агент.md'];
  expect(file).toContain('updated-by: claude');
  // Untouched blocks keep their bytes.
  expect(file.replace('updated-by: claude\n', '').startsWith(`${before.trimEnd()}\n\n## Итоги {#`)).toBe(true);

  // A node added beside another one in the open graph.
  const graphs = await agent(page, 'index', {});
  const chapter = graphs.result.graphs.find((g) => g.kind === 'chapter')!;
  const graph = await agent(page, 'read_graph', { id: chapter.id });
  const near = graph.result.nodes[0].id;
  const patched = await agent(page, 'patch_graph', {
    id: chapter.id,
    base_rev: graph.result.rev,
    author: 'claude',
    ops: [{ op: 'add_node', node: { kind: 'scene', title: 'Сцена агента' }, near }],
  });
  expect(patched.ok).toBe(true);

  // The owner sees who changed what.
  await page.getByRole('button', { name: 'Изменено снаружи: 2' }).click();
  const dialog = page.getByRole('dialog', { name: 'Изменено снаружи' });
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Агент.md' })).toContainText('Изменил агент claude');
  await dialog.getByRole('button', { name: 'Закрыть' }).last().click();

  // Both steps are in the history: Ctrl+Z takes back the node, then the paragraph.
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(text).not.toContainText('Дописано агентом');
  await expect
    .poll(async () => (await projectFiles(page))['documents/Агент.md'], { timeout: 20_000 })
    .not.toContain('Дописано агентом');

  // Settings show how to connect an agent to this project.
  await page.getByRole('button', { name: 'Настройки' }).click();
  const settings = page.getByRole('dialog', { name: 'Настройки' });
  await settings.getByRole('tab', { name: 'Проект' }).click();
  const connector = settings.getByRole('region', { name: 'Коннектор для ИИ-агентов' });
  await expect(connector).toContainText('Коннектор работает в программе для Windows.');
  await expect(connector.getByRole('textbox')).toHaveValue(/"args": \[\s*"mcp",\s*"--project",/);
  expect(errors).toEqual([]);
});
