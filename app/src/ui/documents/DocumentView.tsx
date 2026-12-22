// One open document (F5-02, F5-03): its name, the formatting bar and the text. The text is TipTap with its own
// undo (Ctrl+Z in the text never "comes back"); every pause in typing writes the document through the
// self-checking Markdown save. Links to project objects open with a click, where the link leads (0.5).

import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import {
  AtSign,
  Bold,
  Brush,
  Code,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Minus,
  Pilcrow,
  Quote,
  Redo2,
  Strikethrough,
  Table as TableIcon,
  Underline,
  Undo2,
  FileDown,
  Palette,
  Type,
  Check,
  ExternalLink,
  SquareCheck,
  Trash,
  SeparatorHorizontal,
  FileType,
  ClipboardCopy,
  Gavel,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAtom, useStore } from '../../core/useStore';
import {
  documentExtensions,
  parseMarkdown,
  refreshPictures,
  setImageDrawer,
  TEXT_COLORS,
  type ImageDrawer,
  type LinkKind,
} from '../../documents/markdown';
import { documentsLinkingTo } from '../../documents/links';
import { linksToDocument, sectionKey } from '../../documents/sections';
import { DOC_STATUSES, OWNER, STATUS_NAMES, frontFields } from '../../documents/front';
import {
  asDocument,
  docName,
  editBody,
  listDocuments,
  newAnchor,
  renameDocument,
  setFront,
  type DocumentFile,
} from '../../documents/model';
import { writeKeeping } from '../../documents/keep';
import { searchKey } from '../../canvas/ops';
import { graphTitle } from '../../story/flow';
import { listEntities } from '../../story/entities';
import { allGraphs, asStory } from '../../story/model';
import { typesFile } from '../../world/schema';
import { typeName } from '../world/typeNames';
import { mentionExtension, type MentionItem } from './mention';
import { getLocale, t, type MessageKey } from '../../i18n';
import { openCollab, openDocument, openTask, sectionRequest } from '../../state/navigation';
import { decisionsAbout, supersededBy } from '../../collab/model';
import { copyBrief } from '../collab/brief';
import { DecisionMarks, decisionMarksKey } from './decisionMarks';
import { tasksLinkingTo } from '../../tasks/model';
import { onFlushEdits } from '../../state/pendingEdits';
import type { OpenProject } from '../../state/project';
import type { ProjectData } from '../../core/project/types';
import { IconButton, Menu, toast, type MenuEntry } from '../components';
import { PromptDialog, type PromptRequest } from '../canvas/PromptDialog';
import { AssetPicker } from '../world/AssetPicker';
import { useFileDrop } from '../useFileDrop';
import { attach, attachmentContent } from './attachments';
import { SelectionHeading } from './editing';
import { Pages } from './pages';
import { useDrawingWindow } from '../drawing/DrawingHost';
import { drawingsFolder, newDrawing, openPicture } from '../drawing/drawFile';

// 0.9: pictures of documents get a "draw on it" button; a click goes to the open document's toolbar.
let activeDraw: ImageDrawer['draw'] | null = null;
setImageDrawer({
  get label() {
    return t('docs.drawOnImage');
  },
  draw: (src, replace) => activeDraw?.(src, replace),
});
import { useAssetDropTarget } from '../assetDrag';
import { exportDocx, exportPdf } from './exportDocs';
import { openLink, openWiki, placeLabel } from './places';
import { linkTarget, placeKey, placesOf } from '../../documents/places';
import { platform } from '../../platform';
import { InsertPicker } from './InsertPicker';

const COLOR_NAMES: Record<string, MessageKey> = {
  red: 'docs.color.red',
  orange: 'docs.color.orange',
  green: 'docs.color.green',
  blue: 'docs.color.blue',
  violet: 'docs.color.violet',
  grey: 'docs.color.grey',
};

/** Files of the assets by project folder, offered by "@". */
const assetFiles = new Map<string, string[]>();

/** A pause in typing this long writes the document. */
const SAVE_DELAY_MS = 400;

/** How many decisions in force there are about each section of a document: by the anchor and by the title. */
function sectionDecisions(data: Pick<ProjectData, 'decisions'>, id: string): Map<string, number> {
  const cancelled = supersededBy(data);
  const m = new Map<string, number>();
  for (const d of decisionsAbout(data, id)) {
    if (cancelled.has(d.id)) continue;
    for (const l of d.links)
      if (l.kind === 'document' && l.id === id && l.anchor)
        for (const k of new Set([l.anchor, sectionKey(l.anchor)])) m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

export function DocumentView({ project, id }: { project: OpenProject; id: string }) {
  const { store, readOnly } = project;
  const raw = useStore(store, (s) => s.documents[id]);
  const doc = useMemo(() => asDocument(raw), [raw]);
  const written = useRef(doc?.body ?? '');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const save = (editor: Editor) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    // 1.0: blocks that were not edited stay in the file as they were written (by an agent, by hand).
    let out = writeKeeping(editor.getJSON(), written.current);
    if (out.text === written.current) return;
    // Headings get anchors when the document is written for an edit, never just for being opened.
    if (giveAnchors(editor)) out = writeKeeping(editor.getJSON(), written.current);
    if (!out.exact) console.warn('document written with a difference on reading back', id);
    written.current = out.text;
    // Typing has its own undo in the editor; the project's undo steps keep the latest text (store.refreshHistory).
    store.dispatch(t('docs.step.edit'), (d) => editBody(d, id, out.text), { history: false });
    store.refreshHistory(['documents', id, 'body']);
  };

  // Files of the assets, for "@" (listed when a document opens).
  useEffect(() => {
    void platform()
      .listAssets(project.dir)
      .then((list) =>
        assetFiles.set(
          project.dir,
          list.filter((f) => f.kind === 'file').map((f) => f.path),
        ),
      )
      .catch(() => undefined);
  }, [project.dir]);

  // "@" offers cards, documents, story nodes and files by name.
  const mentionItems = (query: string): MentionItem[] => {
    const data = store.getState();
    const schema = typesFile(data);
    const q = searchKey(query.trim());
    const all: MentionItem[] = [
      ...listEntities(data).map((e) => ({
        kind: 'ent' as const,
        ref: e.id,
        label: e.name || t('story.untitled'),
        hint: typeName(schema.types.find((x) => x.id === e.type)),
      })),
      ...listDocuments(data)
        .filter((d) => d.id !== id)
        .map((d) => ({ kind: 'doc' as const, ref: d.id, label: docName(d.path), hint: t('docs.kind.doc') })),
      ...allGraphs(data)
        .filter((g) => g.kind === 'story' || g.kind === 'chapter')
        .flatMap((g) =>
          g.nodes
            .filter((n) => n.kind !== 'sticker' && asStory(n).title)
            .map((n) => ({
              kind: 'node' as const,
              ref: `${g.id}/${n.id}`,
              label: asStory(n).title,
              hint: graphTitle(data, g.id),
            })),
        ),
      ...(assetFiles.get(project.dir) ?? []).map((path) => ({
        kind: 'asset' as const,
        ref: path,
        label: path.slice(path.lastIndexOf('/') + 1),
        hint: t('docs.kind.asset'),
      })),
    ];
    const hits = all.filter((x) => !q || searchKey(x.label).includes(q));
    return [
      ...hits.filter((x) => searchKey(x.label).startsWith(q)),
      ...hits.filter((x) => !searchKey(x.label).startsWith(q)),
    ];
  };

  const [linkMenu, setLinkMenu] = useState<{ x: number; y: number; pos: number } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Editor | null>(null);

  /** Copies the files into the attachments and puts them into the text at `at` (or where the cursor is). */
  const attachHere = async (source: Parameters<typeof attach>[1], at: number | null) => {
    const copied = await attach(project, source);
    if (!copied.length) return;
    assetFiles.set(project.dir, [...(assetFiles.get(project.dir) ?? []), ...copied]);
    placeFiles(copied, at);
  };
  /** Files of the assets into the text: pictures as pictures, other files as links to them. */
  const placeFiles = (paths: string[], at: number | null) => {
    const ed = editorRef.current;
    if (!paths.length || !ed || ed.isDestroyed) return;
    // Dropped on a paragraph or a heading: the files go after it rather than cut it in two, or in place of
    // it when it is empty.
    const $at = at === null ? null : ed.state.doc.resolve(at);
    const block = !!$at && $at.parent.isTextblock && $at.depth > 0;
    const where = !$at
      ? ed.state.selection.to
      : block && $at.parent.content.size === 0
        ? { from: $at.before(), to: $at.after() }
        : block
          ? $at.after()
          : $at.pos;
    ed.chain().focus().insertContentAt(where, attachmentContent(paths)).run();
  };
  const posAt = (point: { x: number; y: number }) => {
    const ed = editorRef.current;
    return ed && !ed.isDestroyed ? (ed.view.posAtCoords({ left: point.x, top: point.y })?.pos ?? null) : null;
  };
  // Files from the explorer (desktop build): the platform tells where they were dropped.
  const drop = useFileDrop(scroll, {
    disabled: readOnly,
    onPaths: (paths, point) => void attachHere({ paths }, posAt(point)),
    onFiles: (files) => void attachHere({ files }, null),
  });
  // A file dragged from the assets tab (0.7.3): it is in the assets already, so it goes into the text as is.
  const assetOver = useAssetDropTarget(scroll, {
    accepts: (_path, folder) => !readOnly && !!doc && !folder,
    // Several picked files go in together (0.7.5).
    drop: (_path, point, group) =>
      placeFiles(
        group.filter((g) => !g.folder).map((g) => g.path),
        posAt(point),
      ),
  });

  // Decisions about this document (1.0, 7.2): the ones still in force, by the section they are about.
  const decisions = useStore(store, (s) => s.decisions);
  const about = useMemo(() => {
    const cancelled = supersededBy({ decisions });
    return decisionsAbout({ decisions }, id).filter((d) => !cancelled.has(d.id));
  }, [decisions, id]);

  const editor = useEditor({
    extensions: documentExtensions([
      mentionExtension(mentionItems, t('docs.insert.none')),
      Pages,
      SelectionHeading,
      DecisionMarks.configure({
        counts: () => sectionDecisions(store.getState(), id),
        label: (count) => t('collab.decisionsHere', { count }),
        open: () => openCollab('decisions', { doc: id }),
      }),
    ]),
    content: parseMarkdown(doc?.body ?? ''),
    editable: !readOnly,
    editorProps: {
      attributes: {
        class: 'doc-text',
        spellcheck: 'true',
        lang: getLocale(),
        'aria-label': t('docs.text'),
        // The page break's caption in the text (CSS shows it, see documents.css).
        style: `--doc-break-label: "${t('docs.pageBreak.label')}"`,
      },
      // The line being typed stays well above the bottom of the window (0.7.4: it went down to the very edge).
      scrollThreshold: { top: 80, right: 0, bottom: Math.round(window.innerHeight * 0.3), left: 0 },
      scrollMargin: { top: 80, right: 0, bottom: Math.round(window.innerHeight * 0.3), left: 0 },
      // Files dropped or pasted into the text go into the assets ("Document attachments") and into the text.
      handleDrop: (view, event) => {
        const files = [...(event.dataTransfer?.files ?? [])];
        if (!files.length || readOnly) return false;
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null;
        void attachHere({ files }, at);
        return true;
      },
      handlePaste: (_view, event) => {
        const data = event.clipboardData;
        const files = [...(data?.files ?? [])];
        // Text from Word or a browser may come with a picture of itself: the text wins.
        if (!files.length || readOnly || data?.getData('text/html') || data?.getData('text/plain')) return false;
        void attachHere({ files }, null);
        return true;
      },
      handleDOMEvents: {
        // A click on a link to a project object opens it where the link leads (0.5: a plain click, as the
        // owner expected; Ctrl+click still works). A web link is text to edit: Ctrl+click opens it.
        click: (_view, e) => {
          const target = e.target as HTMLElement;
          const wiki = target.closest<HTMLElement>('[data-wiki]');
          if (wiki) {
            if (!openWiki(store.getState(), wiki.dataset.wiki ?? ''))
              toast({ kind: 'error', text: t('docs.link.nowhere') });
            e.preventDefault();
            return true;
          }
          const el = target.closest<HTMLElement>('[data-link]');
          if (el) {
            const [kind, ...rest] = (el.dataset.link ?? '').split(':');
            openLink(store.getState(), kind as LinkKind, rest.join(':'), el.dataset.place ?? '');
            e.preventDefault();
            return true;
          }
          const a = target.closest<HTMLAnchorElement>('a[href]');
          if (a && (e.ctrlKey || e.metaKey)) {
            void platform()
              .openUrl(a.href)
              .catch(() => undefined);
            e.preventDefault();
            return true;
          }
          return false;
        },
        mouseover: (_view, e) => {
          const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href]');
          if (a) a.title = `${a.getAttribute('href')} — ${t('docs.link.webHint')}`;
          return false;
        },
        // Right click on a link: open it, choose where it leads, or take it out.
        contextmenu: (view, e) => {
          const el = (e.target as HTMLElement).closest<HTMLElement>('[data-link]');
          if (!el) return false;
          e.preventDefault();
          const pos = view.posAtDOM(el, 0);
          setLinkMenu({ x: e.clientX, y: e.clientY, pos });
          return true;
        },
      },
    },
    onUpdate: ({ editor: ed }) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => save(ed), SAVE_DELAY_MS);
    },
    onBlur: ({ editor: ed }) => save(ed),
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // Ctrl+S, exports and closing the project take the text typed just now.
  useEffect(
    () =>
      onFlushEdits(() => {
        if (timer.current && editor && !editor.isDestroyed) save(editor);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editor],
  );

  // Written when the document closes (another document opened, the tab closed).
  useEffect(
    () => () => {
      if (timer.current && editor && !editor.isDestroyed) save(editor);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editor],
  );

  // A link to a section of this document (1.0): its heading comes into view.
  const wantedSection = useAtom(sectionRequest);
  useEffect(() => {
    if (!editor || !wantedSection || wantedSection.id !== id) return;
    const wanted = wantedSection.anchor;
    const headings = [...editor.view.dom.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')];
    const heading =
      headings.find((h) => h.dataset.anchor === wanted) ??
      headings.find((h) => sectionKey(h.textContent ?? '') === sectionKey(wanted));
    if (heading) {
      heading.scrollIntoView({ block: 'start' });
      heading.classList.add('doc-section-shown');
      setTimeout(() => heading.classList.remove('doc-section-shown'), 1600);
    }
    sectionRequest.set(null);
  }, [editor, wantedSection, id]);

  // The marks of decisions follow the decisions.
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(decisionMarksKey, true));
  }, [editor, decisions]);

  // "A task for Claude" (1.0, 7.4): about the section the cursor is in, or the whole document.
  const brief = () => {
    let anchor: string | null = null;
    if (editor) {
      const at = editor.state.selection.from;
      editor.state.doc.nodesBetween(0, at, (node) => {
        if (node.type.name === 'heading') {
          anchor = (typeof node.attrs.anchor === 'string' && node.attrs.anchor) || node.textContent.trim() || null;
          return false;
        }
        return node.isBlock && node.type.name !== 'paragraph';
      });
    }
    void copyBrief(project, { kind: 'document', id, anchor });
  };

  // The file changed from elsewhere (undo of a step that replaced the document): show the new text.
  useEffect(() => {
    if (!editor || !doc || doc.body === written.current) return;
    written.current = doc.body;
    editor.commands.setContent(parseMarkdown(doc.body), { emitUpdate: false });
  }, [editor, doc]);

  if (!doc) return null;
  return (
    <div className="doc-view">
      <header className="doc-head">
        <NameField
          key={doc.path}
          value={docName(doc.path)}
          readOnly={readOnly}
          onCommit={(name) => store.dispatch(t('docs.step.rename'), (d) => renameDocument(d, id, name))}
        />
        <IconButton
          size="sm"
          label={t('docs.export.pdf')}
          icon={<FileDown size={16} />}
          onClick={() => void exportPdf(project, id)}
        />
        <IconButton
          size="sm"
          label={t('docs.export.docx')}
          icon={<FileType size={16} />}
          onClick={() => void exportDocx(project, id)}
        />
        {about.length > 0 && (
          <button
            type="button"
            className="chip doc-decisions"
            title={t('collab.decisionsAbout')}
            onClick={() => openCollab('decisions', { doc: id })}
          >
            <Gavel size={12} aria-hidden="true" /> {t('collab.decisionsHere', { count: about.length })}
          </button>
        )}
        <IconButton size="sm" label={t('task.button')} icon={<ClipboardCopy size={16} />} onClick={brief} />
      </header>
      <DocProps project={project} doc={doc} />
      {editor && !readOnly && <Toolbar project={project} editor={editor} doc={id} />}
      <div
        ref={scroll}
        className={['doc-scroll', (drop.over || assetOver) && 'doc-scroll-over'].filter(Boolean).join(' ')}
        onClick={(e) => e.target === e.currentTarget && editor?.commands.focus('end')}
        {...drop.dropProps}
        // Drops on the text itself are the editor's (handleDrop); this takes those beside it.
        onDrop={(e) => {
          if (!e.defaultPrevented) drop.dropProps.onDrop(e);
        }}
      >
        <EditorContent editor={editor} className="doc-page" />
        <Backlinks project={project} id={id} />
      </div>
      {linkMenu && editor && (
        <LinkMenu
          project={project}
          editor={editor}
          {...linkMenu}
          readOnly={readOnly}
          onClose={() => setLinkMenu(null)}
        />
      )}
    </div>
  );
}

/** Every heading without an anchor gets one (1.0, spec "ИИ-агенты" 5.4); false when all had one. */
function giveAnchors(editor: Editor): boolean {
  const taken = new Set<string>();
  const bare: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== 'heading') return true;
    if (node.attrs.anchor) taken.add(String(node.attrs.anchor));
    else bare.push(pos);
    return false;
  });
  if (!bare.length) return false;
  const tr = editor.state.tr;
  for (const pos of bare) {
    const anchor = newAnchor(taken);
    taken.add(anchor);
    tr.setNodeAttribute(pos, 'anchor', anchor);
  }
  editor.view.dispatch(tr.setMeta('addToHistory', false).setMeta('preventUpdate', true));
  return true;
}

/** The menu of a link to a project object: open it, choose which of the object's places it leads to, remove it. */
function LinkMenu({
  project,
  editor,
  x,
  y,
  pos,
  readOnly,
  onClose,
}: {
  project: OpenProject;
  editor: Editor;
  x: number;
  y: number;
  pos: number;
  readOnly: boolean;
  onClose: () => void;
}) {
  const node = editor.state.doc.nodeAt(pos);
  if (!node || node.type.name !== 'objectLink') return null;
  const { kind, ref, place } = node.attrs as { kind: LinkKind; ref: string; place: string };
  const data = project.store.getState();
  const places = placesOf(data, kind, ref);
  const current = placeKey(linkTarget(data, kind, ref, place));
  const setPlace = (next: string) =>
    editor
      .chain()
      .command(({ tr }) => {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, place: next });
        return true;
      })
      .run();
  const entries: MenuEntry[] = [
    {
      id: 'open',
      label: t('docs.link.open'),
      icon: <ExternalLink size={16} />,
      onSelect: () => openLink(data, kind, ref, place),
    },
    ...(places.length > 1
      ? [
          { id: 'sep1', separator: true as const },
          { id: 'title', label: t('docs.place.title'), disabled: true, onSelect: () => undefined },
          ...places.map((p, i) => ({
            id: `p:${placeKey(p)}`,
            label: i === 0 ? `${placeLabel(data, p)} (${t('docs.place.own')})` : placeLabel(data, p),
            icon: placeKey(p) === current ? <Check size={16} /> : <span />,
            disabled: readOnly,
            onSelect: () => void setPlace(i === 0 ? '' : placeKey(p)),
          })),
        ]
      : []),
    ...(readOnly
      ? []
      : [
          { id: 'sep2', separator: true as const },
          {
            id: 'remove',
            label: t('docs.link.remove'),
            icon: <Trash size={16} />,
            danger: true,
            onSelect: () =>
              editor
                .chain()
                .focus()
                .deleteRange({ from: pos, to: pos + node.nodeSize })
                .run(),
          },
        ]),
  ];
  return <Menu entries={entries} x={x} y={y} label={t('docs.place.title')} onClose={onClose} />;
}

function NameField({
  value,
  readOnly,
  onCommit,
}: {
  value: string;
  readOnly: boolean;
  onCommit: (name: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const commit = () => {
    if (draft.trim() && draft.trim() !== value) onCommit(draft.trim());
    else setDraft(value);
  };
  return (
    <input
      className="input doc-name"
      value={draft}
      disabled={readOnly}
      aria-label={t('docs.name')}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setDraft(value);
          requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
        }
      }}
    />
  );
}

function Toolbar({ project, editor, doc }: { project: OpenProject; editor: Editor; doc: string }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      underline: e.isActive('underline'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      link: e.isActive('link'),
      h1: e.isActive('heading', { level: 1 }),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      quote: e.isActive('blockquote'),
      table: e.isActive('table'),
      color: (e.getAttributes('textColor').color as string | undefined) ?? null,
      font: (e.getAttributes('textFont').font as string | undefined) ?? null,
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const [picker, setPicker] = useState(false);
  const [images, setImages] = useState(false);
  // Drawing (0.9): a new drawing put into the text, or a picture of the text drawn on (a copy, see drawFile).
  const drawing = useDrawingWindow();
  const drawRef = useRef(drawing.draw);
  useEffect(() => {
    drawRef.current = drawing.draw;
  });
  useEffect(() => {
    if (project.readOnly) return;
    activeDraw = (src, replace) =>
      drawRef.current(
        () => openPicture(project, src),
        (path) => (path === src ? refreshPictures(path) : replace(path)),
      );
    return () => {
      activeDraw = null;
    };
  }, [project]);
  const newDrawingHere = () =>
    drawing.draw(
      async () => newDrawing(project, await drawingsFolder(project), t('draw.newName')),
      (path) => {
        // The caret goes on below the drawing, so what is typed or put next does not replace it.
        chain()
          .insertContent([
            { type: 'image', attrs: { src: path, alt: path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '') } },
            { type: 'paragraph' },
          ])
          .run();
      },
    );
  const [prompt, setPrompt] = useState<PromptRequest | null>(null);
  const [tableMenu, setTableMenu] = useState<{ x: number; y: number } | null>(null);
  const [styleMenu, setStyleMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);
  const openMenu = (e: { currentTarget: HTMLElement }, entries: MenuEntry[]) => {
    const r = e.currentTarget.getBoundingClientRect();
    setStyleMenu({ x: r.left, y: r.bottom + 4, entries });
  };
  const colorEntries: MenuEntry[] = [
    ...Object.entries(TEXT_COLORS).map(([name, value]) => ({
      id: name,
      label: t(COLOR_NAMES[name] ?? 'docs.color.none'),
      icon: <span className="doc-swatch" style={{ background: value }} />,
      onSelect: () => chain().setMark('textColor', { color: name }).run(),
    })),
    { id: 'sep', separator: true },
    { id: 'none', label: t('docs.color.none'), onSelect: () => chain().unsetMark('textColor').run() },
  ];
  const fontEntries: MenuEntry[] = [
    { id: 'default', label: t('docs.font.default'), onSelect: () => chain().unsetMark('textFont').run() },
    { id: 'serif', label: t('docs.font.serif'), onSelect: () => chain().setMark('textFont', { font: 'serif' }).run() },
    { id: 'mono', label: t('docs.font.mono'), onSelect: () => chain().setMark('textFont', { font: 'mono' }).run() },
  ];
  const chain = () => editor.chain().focus();

  const button = (label: string, icon: ReactNode, active: boolean, run: () => void, disabled = false) => (
    <IconButton
      size="sm"
      label={label}
      icon={icon}
      pressed={active}
      className={active ? 'doc-tool-on' : undefined}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    />
  );

  const link = () => {
    const current = String(editor.getAttributes('link').href ?? '');
    setPrompt({
      title: t('docs.link'),
      label: t('docs.linkUrl'),
      value: current || 'https://',
      allowEmpty: true,
      onSubmit: (href) => {
        const url = href.trim();
        if (!url || url === 'https://') chain().extendMarkRange('link').unsetLink().run();
        else chain().extendMarkRange('link').setLink({ href: url }).run();
      },
    });
  };

  const tableEntries: MenuEntry[] = state.table
    ? [
        { id: 'row', label: t('docs.table.rowAfter'), onSelect: () => chain().addRowAfter().run() },
        { id: 'col', label: t('docs.table.colAfter'), onSelect: () => chain().addColumnAfter().run() },
        { id: 'delRow', label: t('docs.table.deleteRow'), onSelect: () => chain().deleteRow().run() },
        { id: 'delCol', label: t('docs.table.deleteCol'), onSelect: () => chain().deleteColumn().run() },
        { id: 'sep', separator: true },
        { id: 'del', label: t('docs.table.delete'), danger: true, onSelect: () => chain().deleteTable().run() },
      ]
    : [];

  return (
    <div className="doc-toolbar" role="toolbar" aria-label={t('docs.toolbar')}>
      {button(t('docs.undo'), <Undo2 size={16} />, false, () => chain().undo().run(), !state.canUndo)}
      {button(t('docs.redo'), <Redo2 size={16} />, false, () => chain().redo().run(), !state.canRedo)}
      <span className="doc-tool-sep" />
      {button(t('docs.paragraph'), <Pilcrow size={16} />, false, () => chain().setParagraph().run())}
      {button(t('docs.h1'), <Heading1 size={16} />, state.h1, () => chain().headingOfSelection(1).run())}
      {button(t('docs.h2'), <Heading2 size={16} />, state.h2, () => chain().headingOfSelection(2).run())}
      {button(t('docs.h3'), <Heading3 size={16} />, state.h3, () => chain().headingOfSelection(3).run())}
      <span className="doc-tool-sep" />
      {button(t('docs.bold'), <Bold size={16} />, state.bold, () => chain().toggleBold().run())}
      {button(t('docs.italic'), <Italic size={16} />, state.italic, () => chain().toggleItalic().run())}
      {button(t('docs.underline'), <Underline size={16} />, state.underline, () =>
        chain().toggleMark('underline').run(),
      )}
      {button(t('docs.strike'), <Strikethrough size={16} />, state.strike, () => chain().toggleStrike().run())}
      {button(t('docs.code'), <Code size={16} />, state.code, () => chain().toggleCode().run())}
      {button(t('docs.link'), <LinkIcon size={16} />, state.link, link)}
      <IconButton
        size="sm"
        label={t('docs.color')}
        icon={<Palette size={16} style={state.color ? { color: TEXT_COLORS[state.color] } : undefined} />}
        pressed={!!state.color}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => openMenu(e, colorEntries)}
      />
      <IconButton
        size="sm"
        label={t('docs.font')}
        icon={<Type size={16} />}
        pressed={!!state.font}
        className={state.font ? 'doc-tool-on' : undefined}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => openMenu(e, fontEntries)}
      />
      <span className="doc-tool-sep" />
      {button(t('docs.bullet'), <List size={16} />, state.bullet, () => chain().toggleBulletList().run())}
      {button(t('docs.ordered'), <ListOrdered size={16} />, state.ordered, () => chain().toggleOrderedList().run())}
      {button(t('docs.quote'), <Quote size={16} />, state.quote, () => chain().toggleBlockquote().run())}
      {button(t('docs.rule'), <Minus size={16} />, false, () => chain().setHorizontalRule().run())}
      {button(t('docs.pageBreak'), <SeparatorHorizontal size={16} />, false, () => chain().setPageBreak().run())}
      <IconButton
        size="sm"
        label={state.table ? t('docs.table.menu') : t('docs.table.insert')}
        icon={<TableIcon size={16} />}
        className={state.table ? 'doc-tool-on' : undefined}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          if (!state.table) return chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
          const r = e.currentTarget.getBoundingClientRect();
          setTableMenu({ x: r.left, y: r.bottom + 4 });
        }}
      />
      {button(t('docs.image'), <ImageIcon size={16} />, false, () => setImages(true))}
      {button(t('docs.drawing'), <Brush size={16} />, false, newDrawingHere, project.readOnly)}
      <span className="doc-tool-sep" />
      {button(t('docs.insert.object'), <AtSign size={16} />, false, () => setPicker(true))}

      {picker && (
        <InsertPicker
          project={project}
          except={doc}
          onPick={(content) => chain().insertContent(content).insertContent(' ').run()}
          onClose={() => setPicker(false)}
        />
      )}
      {images && (
        <AssetPicker
          project={project}
          title={t('docs.image')}
          onPick={(src) => {
            chain()
              .setImage({
                src,
                alt:
                  src
                    .split('/')
                    .pop()
                    ?.replace(/\.[^.]+$/, '') ?? '',
              })
              .run();
            toast({ kind: 'success', text: t('docs.imageAdded') }, 1500);
          }}
          onClose={() => setImages(false)}
        />
      )}
      {styleMenu && (
        <Menu
          entries={styleMenu.entries}
          x={styleMenu.x}
          y={styleMenu.y}
          label={t('docs.toolbar')}
          onClose={() => setStyleMenu(null)}
        />
      )}
      {tableMenu && (
        <Menu
          entries={tableEntries}
          x={tableMenu.x}
          y={tableMenu.y}
          label={t('docs.table.menu')}
          onClose={() => setTableMenu(null)}
        />
      )}
      <PromptDialog request={prompt} onClose={() => setPrompt(null)} />
      {drawing.window}
    </div>
  );
}

/** Fields of the front matter (1.0, spec "ИИ-агенты" 5.3): status and summary to edit, tags and the last editor. */
function DocProps({ project, doc }: { project: OpenProject; doc: DocumentFile }) {
  const { store, readOnly } = project;
  const fields = frontFields(doc.front);
  const [summary, setSummary] = useState(fields.summary ?? '');
  const [shown, setShown] = useState(fields.summary);
  if (shown !== fields.summary) {
    setShown(fields.summary);
    setSummary(fields.summary ?? '');
  }
  const set = (key: string, value: string | null) =>
    store.dispatch(t('docs.step.props'), (d) => {
      setFront(d, doc.id, key, value);
      setFront(d, doc.id, 'updated-by', OWNER);
    });
  return (
    <div className="doc-props">
      <select
        className="input doc-props-status"
        aria-label={t('docs.status')}
        value={fields.status ?? ''}
        disabled={readOnly}
        data-status={fields.status ?? ''}
        onChange={(e) => set('status', e.target.value || null)}
      >
        <option value="">{t('docs.status.none')}</option>
        {DOC_STATUSES.map((s) => (
          <option key={s} value={s}>
            {t(STATUS_NAMES[s])}
          </option>
        ))}
      </select>
      <input
        className="input doc-props-summary"
        aria-label={t('docs.summary')}
        placeholder={t('docs.summary.placeholder')}
        value={summary}
        readOnly={readOnly}
        onChange={(e) => setSummary(e.target.value)}
        onBlur={() => {
          const next = summary.trim() || null;
          if (next !== fields.summary) set('summary', next);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
      {fields.tags.length > 0 && (
        <span className="doc-props-tags" aria-label={t('docs.tags')}>
          {fields.tags.map((tag) => (
            <span key={tag} className="doc-tag">
              #{tag}
            </span>
          ))}
        </span>
      )}
      {fields.updatedBy && fields.updatedBy !== OWNER && (
        <span className="doc-props-by">{t('docs.updatedBy', { name: fields.updatedBy })}</span>
      )}
    </div>
  );
}

/** Documents and tasks that link to this one (F5-04, F6-04). */
function Backlinks({ project, id }: { project: OpenProject; id: string }) {
  const documents = useStore(project.store, (s) => s.documents);
  const boards = useStore(project.store, (s) => s.boards);
  const from = useMemo(
    () => documentsLinkingTo({ documents }, 'doc', id).filter(({ doc }) => doc.id !== id),
    [documents, id],
  );
  // 1.0: links to sections, by section (spec "ИИ-агенты" 5.4).
  const sections = useMemo(() => {
    const by = new Map<string, { title: string; from: DocumentFile[] }>();
    for (const link of linksToDocument({ documents }, id)) {
      if (!link.section) continue;
      const key = link.section.anchor ?? link.section.text;
      const entry = by.get(key) ?? { title: link.section.text, from: [] };
      entry.from.push(link.from);
      by.set(key, entry);
    }
    return [...by.values()];
  }, [documents, id]);
  const tasks = useMemo(() => tasksLinkingTo({ boards }, 'document', id), [boards, id]);
  if (!from.length && !tasks.length && !sections.length) return null;
  return (
    <section className="doc-backlinks doc-page" aria-label={t('docs.backlinks')}>
      <h3 className="insp-heading">{t('docs.backlinks')}</h3>
      {from.map(({ doc }) => (
        <button key={doc.id} type="button" className="entity-link doc-backlink" onClick={() => openDocument(doc.id)}>
          <FileText size={13} aria-hidden="true" /> {docName(doc.path)}
        </button>
      ))}
      {sections.map((s) => (
        <div
          key={s.title}
          className="doc-backlink-section"
          role="group"
          aria-label={t('docs.backlinkSection', { name: s.title })}
        >
          <span className="doc-backlink-title">{t('docs.backlinkSection', { name: s.title })}</span>
          {s.from.map((doc) => (
            <button
              key={doc.id}
              type="button"
              className="entity-link doc-backlink"
              onClick={() => openDocument(doc.id)}
            >
              <FileText size={13} aria-hidden="true" /> {docName(doc.path)}
            </button>
          ))}
        </div>
      ))}
      {tasks.map(({ task, board }) => (
        <button key={task.id} type="button" className="entity-link doc-backlink" onClick={() => openTask(task.id)}>
          <SquareCheck size={13} aria-hidden="true" /> {t('docs.backlinkTask', { name: task.title, board: board.name })}
        </button>
      ))}
    </section>
  );
}
