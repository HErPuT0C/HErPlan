// Open tabs of a project (FR-PRJ-04). Kept in .herplan/workspace.json: a cache, safe to delete,
// so a broken file simply means "start with the home tab".

import { newId } from '../core/ids';

export type ModuleKind = 'map' | 'story' | 'database' | 'documents' | 'tasks' | 'assets' | 'collab';
export const MODULE_KINDS: readonly ModuleKind[] = [
  'map',
  'story',
  'database',
  'documents',
  'tasks',
  'assets',
  'collab',
];

export const HOME = 'home';
export const WORKSPACE_FILE = '.herplan/workspace.json';

export interface WorkspaceTab {
  id: string;
  kind: ModuleKind;
  /** Story tabs: the graph on the canvas (each tab is a place of its own). */
  graph?: string;
  /** Documents tabs: the open document. */
  doc?: string;
  /** Tasks tabs: the open board. */
  board?: string;
  /** Database tabs: the open card (0.7.3: it stays open when the tab is left and come back to). */
  entity?: string;
  /** Assets tabs: the open folder (0.7.3). */
  folder?: string;
}

export interface WorkspaceState {
  tabs: WorkspaceTab[];
  /** HOME or the id of an open tab. */
  active: string;
}

export const EMPTY_WORKSPACE: WorkspaceState = { tabs: [], active: HOME };

export function parseWorkspace(text: string | null): WorkspaceState {
  try {
    const raw = JSON.parse(text ?? '') as Partial<WorkspaceState>;
    const tabs = Array.isArray(raw.tabs)
      ? raw.tabs.filter(
          (tab): tab is WorkspaceTab => typeof tab?.id === 'string' && MODULE_KINDS.includes(tab.kind as ModuleKind),
        )
      : [];
    const active = tabs.some((tab) => tab.id === raw.active) ? (raw.active as string) : HOME;
    return {
      tabs: tabs.map(({ id, kind, graph, doc, board, entity, folder }) => ({
        id,
        kind,
        ...(typeof graph === 'string' ? { graph } : {}),
        ...(typeof doc === 'string' ? { doc } : {}),
        ...(typeof board === 'string' ? { board } : {}),
        ...(typeof entity === 'string' ? { entity } : {}),
        ...(typeof folder === 'string' ? { folder } : {}),
      })),
      active,
    };
  } catch {
    return EMPTY_WORKSPACE;
  }
}

export function serializeWorkspace(state: WorkspaceState): string {
  return `${JSON.stringify(state, null, 2)}\n`;
}

export function openTab(state: WorkspaceState, kind: ModuleKind): WorkspaceState {
  const tab = { id: newId(), kind };
  return { tabs: [...state.tabs, tab], active: tab.id };
}

/** Closing the active tab activates its right neighbour, else the left one, else home. */
export function closeTab(state: WorkspaceState, id: string): WorkspaceState {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (state.active !== id) return { ...state, tabs };
  const neighbour = tabs[index] ?? tabs[index - 1];
  return { tabs, active: neighbour?.id ?? HOME };
}

export function closeOtherTabs(state: WorkspaceState, id: string): WorkspaceState {
  return { tabs: state.tabs.filter((tab) => tab.id === id), active: id };
}

/** Next or previous tab, home included, wrapping around. */
export function cycleTab(state: WorkspaceState, step: 1 | -1): WorkspaceState {
  const order = [HOME, ...state.tabs.map((tab) => tab.id)];
  const index = order.indexOf(state.active);
  return { ...state, active: order[(index + step + order.length) % order.length] };
}

/** "Story", "Story 2", …: the number tells several tabs of one editor apart. */
export function tabNumber(state: WorkspaceState, tab: WorkspaceTab): number {
  return state.tabs.filter((t) => t.kind === tab.kind).indexOf(tab) + 1;
}

/** Remembers where a tab is (the graph of a story tab). */
export function setTabGraph(state: WorkspaceState, id: string, graph: string): WorkspaceState {
  const tab = state.tabs.find((t) => t.id === id);
  if (!tab || tab.graph === graph) return state;
  return { ...state, tabs: state.tabs.map((t) => (t.id === id ? { ...t, graph } : t)) };
}

/** Remembers the open document of a documents tab (null: none). */
export function setTabDoc(state: WorkspaceState, id: string, doc: string | null): WorkspaceState {
  const tab = state.tabs.find((t) => t.id === id);
  if (!tab || (tab.doc ?? null) === doc) return state;
  return {
    ...state,
    tabs: state.tabs.map((t) => {
      if (t.id !== id) return t;
      const rest = { ...t };
      delete rest.doc;
      return doc ? { ...rest, doc } : rest;
    }),
  };
}

/** Remembers the open card of a database tab or the open folder of an assets tab (null: none). */
export function setTabPlace(
  state: WorkspaceState,
  id: string,
  key: 'entity' | 'folder',
  value: string | null,
): WorkspaceState {
  const tab = state.tabs.find((t) => t.id === id);
  if (!tab || (tab[key] ?? null) === value) return state;
  return {
    ...state,
    tabs: state.tabs.map((t) => {
      if (t.id !== id) return t;
      const rest = { ...t };
      delete rest[key];
      return value ? { ...rest, [key]: value } : rest;
    }),
  };
}

/** Remembers the open board of a tasks tab. */
export function setTabBoard(state: WorkspaceState, id: string, board: string): WorkspaceState {
  const tab = state.tabs.find((t) => t.id === id);
  if (!tab || tab.board === board) return state;
  return { ...state, tabs: state.tabs.map((t) => (t.id === id ? { ...t, board } : t)) };
}
