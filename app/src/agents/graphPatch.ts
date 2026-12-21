// Changes an agent makes to a graph (1.0, spec "ИИ-агенты" 6.5, `patch_graph`): add, change or delete a node,
// add or delete an edge, put nodes into a group. All operations of one call apply together or not at all; a new
// node without a place goes next to the node named, or into a free spot of its group, or beside the graph.

import { kindOf, findPort } from '../canvas/kinds';
import { connect, createNode, defaultPort, deleteItems, groupNodes, usedStarts } from '../canvas/ops';
import {
  boundsOf,
  GRID,
  HEADER_H,
  snap,
  type GraphDoc,
  type GraphEdge,
  type GraphNode,
  type Rect,
} from '../canvas/model';
import { newId } from '../core/ids';

export class PatchError extends Error {
  constructor(
    readonly op: number,
    message: string,
  ) {
    super(message);
  }
}

type Json = Record<string, unknown>;
type End = string | { node: string; port?: string };

export type GraphOp =
  | { op: 'add_node'; node: Json; near?: string; group?: string }
  | { op: 'update_node'; id: string; set: Json }
  | { op: 'delete_node'; id: string }
  | { op: 'add_edge'; from: End; to: End; label?: string; condition?: string; color?: string | null; id?: string }
  | { op: 'update_edge'; id: string; set: Json }
  | { op: 'delete_edge'; id?: string; from?: string; to?: string }
  | { op: 'add_to_group'; group: string; nodes: string[] }
  | { op: 'add_group'; title: string; nodes: string[]; color?: string | null; id?: string };

export interface PatchResult {
  /** Ids of what was added, in the order of the operations. */
  added: { op: number; kind: 'node' | 'edge' | 'group'; id: string }[];
  /** Ids of the nodes deleted (for the warning about mentions). */
  deleted: string[];
}

const ID_RE = /^[^\s/#|[\]{}]+$/;
const GAP = GRID * 3;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

const overlaps = (a: Rect, b: Rect, margin = GRID) =>
  a.x < b.x + b.w + margin && b.x < a.x + a.w + margin && a.y < b.y + b.h + margin && b.y < a.y + a.h + margin;

/** A free place for a node of size w×h: right of `near`, then below it, then further along. */
function placeNear(g: GraphDoc, w: number, h: number, near: GraphNode): { x: number; y: number } {
  const free = (x: number, y: number) => !g.nodes.some((n) => overlaps({ x, y, w, h }, n));
  const right = snap(near.x + near.w + GAP);
  for (let i = 0; i < 40; i++) {
    const y = snap(near.y + i * (GRID * 2));
    if (free(right, y)) return { x: right, y };
  }
  const below = snap(near.y + near.h + GAP);
  for (let i = 0; i < 40; i++) {
    const x = snap(near.x + i * (w + GAP));
    if (free(x, below)) return { x, y: below };
  }
  return beside(g);
}

/** A free place inside a group, row by row; the group grows downwards when it is full. */
function placeInGroup(g: GraphDoc, w: number, h: number, groupId: string): { x: number; y: number } {
  const group = g.groups.find((x) => x.id === groupId)!;
  const pad = GRID;
  const free = (x: number, y: number) => !g.nodes.some((n) => overlaps({ x, y, w, h }, n, GRID / 2));
  for (let y = snap(group.y + HEADER_H + pad); y + h <= group.y + group.h - pad; y += GRID) {
    for (let x = snap(group.x + pad); x + w <= group.x + group.w - pad; x += GRID) if (free(x, y)) return { x, y };
  }
  // Full: below the members, lower still if something else lies there; the frame grows to it (fitGroup).
  const members = g.nodes.filter((n) => group.members.includes(n.id));
  const bottom = Math.max(group.y + HEADER_H, ...members.map((n) => n.y + n.h));
  const x = snap(group.x + pad);
  let y = snap(bottom + GAP);
  while (!free(x, y)) y += GRID;
  return { x, y };
}

/** Right of everything on the canvas, at the top. */
function beside(g: GraphDoc): { x: number; y: number } {
  const b = boundsOf([...g.nodes, ...g.groups]);
  return b ? { x: snap(b.maxX + GAP * 2), y: snap(b.minY) } : { x: 0, y: 0 };
}

/** The frame grows to hold its members. */
function fitGroup(g: GraphDoc, groupId: string): void {
  const group = g.groups.find((x) => x.id === groupId);
  if (!group) return;
  const members = g.nodes.filter((n) => group.members.includes(n.id));
  const b = boundsOf(members);
  if (!b) return;
  const pad = GRID * 2;
  const x0 = Math.min(group.x, b.minX - pad);
  const y0 = Math.min(group.y, b.minY - pad - HEADER_H);
  const x1 = Math.max(group.x + group.w, b.maxX + pad);
  const y1 = Math.max(group.y + group.h, b.maxY + pad);
  Object.assign(group, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
}

const endOf = (end: End): { node: string; port?: string } =>
  typeof end === 'string' ? { node: end } : { node: end.node, port: end.port };

/** Applies the operations to a graph in place (a copy, or a draft of the store). */
export function patchGraph(g: GraphDoc, ops: readonly GraphOp[]): PatchResult {
  const result: PatchResult = { added: [], deleted: [] };
  const node = (id: unknown, i: number): GraphNode => {
    const n = typeof id === 'string' ? g.nodes.find((x) => x.id === id) : undefined;
    if (!n) throw new PatchError(i, `узла «${String(id)}» нет в графе`);
    return n;
  };
  const freshId = (wanted: unknown, i: number, taken: (id: string) => boolean): string => {
    if (wanted === undefined || wanted === null || wanted === '') return newId();
    if (typeof wanted !== 'string' || !ID_RE.test(wanted)) throw new PatchError(i, `неверный id «${String(wanted)}»`);
    if (taken(wanted)) throw new PatchError(i, `id «${wanted}» уже занят`);
    return wanted;
  };
  ops.forEach((raw, i) => {
    if (!isObject(raw)) throw new PatchError(i, 'операция должна быть объектом');
    const op = raw as GraphOp;
    switch (op.op) {
      case 'add_node': {
        const spec = isObject(op.node) ? op.node : {};
        const kind = typeof spec.kind === 'string' ? spec.kind : 'node';
        if (kindOf(kind).id !== kind) throw new PatchError(i, `неизвестный вид узла «${kind}»`);
        if (op.group !== undefined && !g.groups.some((x) => x.id === op.group))
          throw new PatchError(i, `группы «${op.group}» нет в графе`);
        const near = op.near !== undefined ? node(op.near, i) : null;
        const id = freshId(spec.id, i, (x) => g.nodes.some((n) => n.id === x));
        const n = createNode(kind, 0, 0, typeof spec.title === 'string' ? spec.title : '');
        for (const [k, v] of Object.entries(spec)) if (k !== 'id' && k !== 'kind' && v !== undefined) n[k] = v;
        n.id = id;
        if (!(typeof spec.x === 'number' && typeof spec.y === 'number')) {
          const at = near ? placeNear(g, n.w, n.h, near) : op.group ? placeInGroup(g, n.w, n.h, op.group) : beside(g);
          n.x = at.x;
          n.y = at.y;
        }
        g.nodes.push(n);
        if (op.group) {
          g.groups.find((x) => x.id === op.group)!.members.push(id);
          fitGroup(g, op.group);
        }
        result.added.push({ op: i, kind: 'node', id });
        break;
      }
      case 'update_node': {
        const n = node(op.id, i);
        if (!isObject(op.set)) throw new PatchError(i, 'нужно поле set');
        for (const [k, v] of Object.entries(op.set)) {
          if (k === 'id') throw new PatchError(i, 'id узла не меняется');
          if (k === 'kind' && (typeof v !== 'string' || kindOf(v).id !== v))
            throw new PatchError(i, `неизвестный вид узла «${String(v)}»`);
          if (v === null && !['color', 'icon'].includes(k)) delete n[k];
          else n[k] = v;
        }
        for (const group of g.groups) if (group.members.includes(n.id)) fitGroup(g, group.id);
        break;
      }
      case 'delete_node': {
        const n = node(op.id, i);
        deleteItems(g, { nodes: new Set([n.id]), edges: new Set(), groups: new Set() });
        result.deleted.push(n.id);
        break;
      }
      case 'add_edge': {
        const from = endOf(op.from);
        const to = endOf(op.to);
        const a = node(from.node, i);
        const b = node(to.node, i);
        const fromPort =
          from.port ?? defaultPort(a, 'start', { x: b.x + b.w / 2, y: b.y + b.h / 2 }, usedStarts(g, a.id));
        const toPort = to.port ?? defaultPort(b, 'end', { x: a.x + a.w / 2, y: a.y + a.h / 2 });
        if (!fromPort || !findPort(a, fromPort))
          throw new PatchError(i, `у узла «${a.id}» нет выхода «${from.port ?? ''}»`);
        if (!toPort || !findPort(b, toPort)) throw new PatchError(i, `у узла «${b.id}» нет входа «${to.port ?? ''}»`);
        const made = connect(g, { node: a.id, port: fromPort }, { node: b.id, port: toPort });
        if (made === 'same-node') throw new PatchError(i, 'стрелка из узла в него же');
        if (made === 'duplicate') throw new PatchError(i, 'такая стрелка уже есть');
        if (made === 'bad-port') throw new PatchError(i, 'из этого порта стрелка не идёт или в этот не входит');
        const edge: GraphEdge = made;
        if (op.id !== undefined) edge.id = freshId(op.id, i, (x) => g.edges.some((e) => e !== edge && e.id === x));
        if (typeof op.label === 'string') edge.label = op.label;
        if (typeof op.condition === 'string') edge.condition = op.condition;
        if (op.color !== undefined) edge.color = op.color;
        result.added.push({ op: i, kind: 'edge', id: edge.id });
        break;
      }
      case 'update_edge': {
        const edge = g.edges.find((e) => e.id === op.id);
        if (!edge) throw new PatchError(i, `стрелки «${String(op.id)}» нет в графе`);
        if (!isObject(op.set)) throw new PatchError(i, 'нужно поле set');
        for (const [k, v] of Object.entries(op.set)) {
          if (k === 'id' || k === 'from' || k === 'to')
            throw new PatchError(i, 'концы стрелки не меняются: удалите её и добавьте новую');
          if (v === null && k !== 'color') delete edge[k];
          else edge[k] = v;
        }
        break;
      }
      case 'delete_edge': {
        const ids = g.edges
          .filter((e) => (op.id ? e.id === op.id : e.from.node === op.from && e.to.node === op.to))
          .map((e) => e.id);
        if (!ids.length) throw new PatchError(i, 'такой стрелки нет в графе');
        deleteItems(g, { nodes: new Set(), edges: new Set(ids), groups: new Set() });
        break;
      }
      case 'add_to_group': {
        const group = g.groups.find((x) => x.id === op.group);
        if (!group) throw new PatchError(i, `группы «${String(op.group)}» нет в графе`);
        for (const id of Array.isArray(op.nodes) ? op.nodes : []) {
          node(id, i);
          if (!group.members.includes(id)) group.members.push(id);
        }
        fitGroup(g, group.id);
        break;
      }
      case 'add_group': {
        const ids = Array.isArray(op.nodes) ? op.nodes : [];
        ids.forEach((id) => node(id, i));
        const group = groupNodes(g, ids, typeof op.title === 'string' ? op.title : '');
        if (!group) throw new PatchError(i, 'группе нужен хотя бы один узел');
        if (op.id !== undefined) group.id = freshId(op.id, i, (x) => g.groups.some((y) => y !== group && y.id === x));
        if (op.color !== undefined) group.color = op.color;
        result.added.push({ op: i, kind: 'group', id: group.id });
        break;
      }
      default:
        throw new PatchError(i, `неизвестная операция «${String((op as { op?: unknown }).op)}»`);
    }
  });
  return result;
}
