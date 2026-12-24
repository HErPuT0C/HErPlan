# HErPlan

**RU** · [EN](#english)

**HErPlan — бесплатный офлайн-редактор для геймдизайна под Windows.** Сюжет, герои и места, документы и задачи живут в одном проекте и связаны между собой. Всё хранится в обычной папке на вашем компьютере, интернет не нужен.

> Сейчас это ранняя версия: программа уже работает, но ещё дорабатывается. Если что-то пойдёт не так, откройте «Историю версий» в шапке проекта или нажмите Ctrl+Z.

## Что умеет

- **Сценарий.** Схема истории на холсте: главы, сцены, диалоги, выборы игрока, переменные и условия. Любую ветку можно пройти прямо в программе, а встроенные проверки найдут тупики и ошибки.
- **Герои, места, предметы.** База данных с карточками: свои поля, свои типы, связи между карточками, картинки и теги.
- **Документы.** Текстовые документы с картинками и ссылками на карточки героев и главы сюжета; экспорт в PDF и Markdown.
- **Задачи.** Доски с колонками, списками дел, метками и ссылками на сюжет, героев и документы.
- **Карта проекта.** Одна доска, на которой видно главы, документы, героев и заметки вместе.
- **Поиск по всему проекту** (Ctrl+K), **библиотека картинок** и файлов.
- **Ничего не теряется.** Автосохранение, резервные копии, история версий, восстановление после сбоя.
- **Экспорт для движка.** Сюжет и данные сохраняются в открытый формат JSON.
- **Интерфейс на русском и английском.**

## Попробовать

1. Откройте раздел **Releases** справа на странице репозитория и скачайте `HErPlan-<версия>-setup.exe`.
2. Запустите установщик. Права администратора не нужны, программа ставится только для вас, а новая версия встаёт поверх старой без потери данных.
3. Если Windows покажет «Windows защитил ваш компьютер» — нажмите **Подробнее → Выполнить в любом случае**. Установщик пока не подписан сертификатом, поэтому Windows настороженно относится к любой новой программе.
4. При первом запуске программа предложит **тур по возможностям** и **учебный проект «Последний фонарь»**: короткую готовую историю, на которой видно, как всё устроено. Тур можно пройти ещё раз в **Настройки → Обучение**.

**Без установки (портативная версия).** В том же релизе есть `HErPlan-<версия>-portable.zip`: распакуйте его куда угодно, хоть на флешку, и запустите `HErPlan.exe`. Настройки программа хранит в папке `data` рядом с собой, новые проекты по умолчанию в папке `Projects` там же. Для обновления замените `HErPlan.exe` новым. Подробности в файле `portable.txt` в архиве.

## ИИ-агенты (Claude Code и другие)

Вместе с HErPlan ставится консольная программа **`herplan-cli.exe`** — коннектор для ИИ-агентов и скриптов. Она лежит рядом с `HErPlan.exe`: в установленной версии обычно `%LOCALAPPDATA%\HErPlan\herplan-cli.exe`, в портативной — в той же папке. Точный путь и готовую настройку показывает сама программа: **Настройки → Проект → Коннектор для ИИ-агентов**, кнопка «Копировать».

Чтобы подключить проект к Claude Code, положите в папку, где вы запускаете агента, файл `.mcp.json`:

```json
{
  "mcpServers": {
    "herplan": {
      "command": "C:\\Users\\<вы>\\AppData\\Local\\HErPlan\\herplan-cli.exe",
      "args": ["mcp", "--project", "D:\\Projects\\Мой проект"]
    }
  }
}
```

Агент сможет читать и править разделы документов, узлы и связи графов, задачи, искать по проекту, проверять его и рисовать графы в PNG. Если HErPlan открыт, правки сразу видны в нём, их можно отменить (Ctrl+Z), а файл помечается «Изменил агент …». Без агента тоже пригодится:

- `herplan-cli check --project <папка>` — проверить проект (битые связи, ссылки, повторы id и т. п.; код выхода 1, если есть ошибки);
- `herplan-cli render --project <папка> --graph <id> [--group <id>] --out граф.png` — картинка графа;
- `herplan-cli index --project <папка>` — пересобрать оглавление `.herplan/index.json`.

Работать вместе с агентом помогает модуль **«Совместная работа»**: агент задаёт вопросы с вариантами — вы отвечаете кликом, а ответ можно сразу записать как решение; решения ищутся и фильтруются по документу, а разделы, о которых есть решения, помечены; в конце задачи агент оставляет список «что проверить в игре» — вы отвечаете «работает», «сломано» или одним из вариантов, которые предложил агент, а ненужный пункт пропускаете крестиком. У задачи есть исполнитель, статус, «что сделано» и ссылка на этот список. Кнопка **«Задание для Claude»** у задачи, документа, графа и узла копирует фразу для чата: название, id, файл, раздел и что изменилось с прошлого раза. Числа из игры пишутся в документе как `{{cfg.ключ}}` и берутся из `data/game_values.json`, который выгружает игра.

`--json` даёт ответ для программ, `herplan-cli help` — все команды. Формат проекта для агентов описан в `AGENTS.md` и `.herplan/FORMAT.md`, которые HErPlan кладёт в папку проекта.

## Лицензия

[MIT](LICENSE): пользуйтесь, изменяйте и делитесь свободно.

Если вы разработчик и хотите собрать программу из исходников, см. [`docs/development.md`](docs/development.md).

---

## English

**HErPlan is a free, offline game design editor for Windows.** Your story, characters and places, documents and tasks live in one project and link to each other. Everything is kept in an ordinary folder on your computer; no internet is needed.

> This is an early version: it already works, but it is still being polished. If something goes wrong, open **Version history** in the project header or press Ctrl+Z.

### What it does

- **Story.** Draw your story on a canvas: chapters, scenes, dialogue, player choices, variables and conditions. Play any branch right in the app; built-in checks find dead ends and mistakes.
- **Characters, places, items.** A database of cards with your own fields and types, relations between cards, pictures and tags.
- **Documents.** Text documents with pictures and links to character cards and story chapters; export to PDF and Markdown.
- **Tasks.** Boards with columns, checklists, labels and links to the story, characters and documents.
- **Project map.** One board that shows chapters, documents, characters and notes together.
- **Search across the whole project** (Ctrl+K) and an **asset library** for pictures and files.
- **Nothing gets lost.** Autosave, backups, version history, crash recovery.
- **Export for your engine.** The story and data are saved in an open JSON format.
- **Russian and English interface.**

### Try it

1. Open **Releases** on the right of this page and download `HErPlan-<version>-setup.exe`.
2. Run the installer. No administrator rights are needed; it installs just for you, and a new version installs over the old one without losing your data.
3. If Windows shows "Windows protected your PC", click **More info → Run anyway**. The installer is not signed with a certificate yet, so Windows is cautious about any new program.
4. On first launch the app offers a **tour of its features** and the **tutorial project "The Last Lantern"**, a short ready-made story that shows how everything fits together. You can take the tour again in **Settings → Learning**.

**Without installing (portable version).** The same release has `HErPlan-<version>-portable.zip`: unpack it anywhere, a USB stick included, and run `HErPlan.exe`. The program keeps its settings in a `data` folder beside it and new projects in a `Projects` folder there by default. To update, replace `HErPlan.exe` with the new one. See `portable.txt` in the archive for details.

### AI agents (Claude Code and others)

HErPlan installs a console program, **`herplan-cli.exe`**, a connector for AI agents and scripts. It sits next to `HErPlan.exe`: usually `%LOCALAPPDATA%\HErPlan\herplan-cli.exe` when installed, the same folder in the portable version. The app shows the exact path and a ready configuration in **Settings → Project → Connector for AI agents** (the Copy button).

To connect a project to Claude Code, put a `.mcp.json` in the folder where you run the agent:

```json
{
  "mcpServers": {
    "herplan": {
      "command": "C:\\Users\\<you>\\AppData\\Local\\HErPlan\\herplan-cli.exe",
      "args": ["mcp", "--project", "D:\\Projects\\My project"]
    }
  }
}
```

The agent can read and rewrite sections of documents, nodes and edges of graphs and tasks, search the project, check it and render graphs to PNG. While HErPlan is open, its edits show up there at once, can be undone (Ctrl+Z), and the file is marked "Changed by the agent …". Without an agent:

- `herplan-cli check --project <folder>` checks the project (broken edges and links, repeated ids and so on; exit code 1 on errors);
- `herplan-cli render --project <folder> --graph <id> [--group <id>] --out graph.png` draws a graph;
- `herplan-cli index --project <folder>` rebuilds `.herplan/index.json`.

The **Working together** module helps with that: the agent asks questions with options, you answer with a click and can record the answer as a decision at once; decisions are searched and filtered by document, and sections with decisions are marked; at the end of a task the agent leaves a list of what to check in the game, and you answer each point with "works", "broken" or one of the answers the agent offers, or skip it with the cross. A task has an assignee, a status, "what was done" and a link to that list. The **Task for Claude** button on a task, a document, a graph and a node copies a phrase for the chat: the name, id, file, section and what changed since last time. Numbers from the game are written in a document as `{{cfg.key}}` and come from `data/game_values.json`, which the game exports.

`--json` gives output for programs; `herplan-cli help` lists every command. The project format for agents is described in `AGENTS.md` and `.herplan/FORMAT.md`, which HErPlan puts into the project folder.

### License

[MIT](LICENSE): use, change and share freely.

If you are a developer and want to build from source, see [`docs/development.md`](docs/development.md).
