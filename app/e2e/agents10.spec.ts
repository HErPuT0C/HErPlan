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

async function openWithDocs(page: Page) {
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
  const sample = allFiles(sampleProject()).filter((f) => f.path !== 'project.json');
  const extra = [
    { path: 'documents/Агент.md', text: AGENT_DOC },
    { path: 'documents/Заметки.md', text: WINDOWS_DOC },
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
  await expect
    .poll(async () => (await projectFiles(page))['documents/Агент.md'])
    .toBe(original.replace('~5 минут.', '~5 минут. Дописано rm_x_2 и [ок].'));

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
