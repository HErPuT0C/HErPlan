// A graph drawn as HErPlan shows it (1.0, spec "ИИ-агенты" 6.3), as SVG: cards with their headers and colours,
// pictures of chapters and drawings, groups, stickers and figures, edges between the same ports along the same
// curves (canvas/graphIndex.ts). Simpler than the canvas (no icons, no marks of the game), but the layout, the
// groups and the edges match. The console program turns it into PNG.

import { GraphIndex } from '../canvas/graphIndex';
import { endDirection, type Curve } from '../canvas/geometry';
import { kindOf, portsOf } from '../canvas/kinds';
import { boundsOf, colorHex, HEADER_H, type GraphDoc, type GraphNode } from '../canvas/model';
import type { ProjectData } from '../core/project/types';
import { asDocument } from '../documents/model';
import { t } from '../i18n';
import { REF_COLORS, REF_NODE, refLabel, refOf } from '../map/model';
import { asEntity } from '../story/entities';
import { asStory } from '../story/model';

/** The dark theme's colours (ui/tokens.css). */
const THEME = {
  bg: '#121418',
  surface: '#1a1d23',
  surface2: '#22262e',
  line: '#2e333d',
  text: '#e7e9ee',
  muted: '#9aa1ae',
  edge: '#5f6570',
};
const FONT = "'Segoe UI', 'Noto Sans', 'DejaVu Sans', Arial, sans-serif";
const MARGIN = 40;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const mix = (a: string, b: string, t: number) => {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `#${x
    .map((v, i) =>
      Math.round(v + (y[i] - v) * t)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
};

/** Lines of a text that fit a width, at most `max` lines (an ellipsis when cut). */
function wrap(text: string, width: number, size: number, max: number): string[] {
  const perLine = Math.max(4, Math.floor(width / (size * 0.56)));
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (next.length <= perLine) line = next;
      else {
        if (line) out.push(line);
        line = word.length > perLine ? `${word.slice(0, perLine - 1)}…` : word;
      }
      if (out.length >= max) break;
    }
    if (line && out.length < max) out.push(line);
    if (out.length >= max) break;
  }
  const all = text.trim().split(/\s+/).join(' ').length;
  const shown = out.join(' ').length;
  if (out.length && shown < all - 1 && !out[out.length - 1].endsWith('…')) {
    const last = out[out.length - 1];
    out[out.length - 1] = `${last.slice(0, Math.max(0, perLine - 1))}…`;
  }
  return out;
}

/** A card of the project map: the object's name now, a few words of it, its picture. */
function refCard(data: ProjectData, n: GraphNode): { color: string; body: string; picture: string | null } | null {
  const ref = refOf(n);
  if (!ref) return null;
  const color = typeof n.color === 'string' && n.color ? n.color : REF_COLORS[ref.kind];
  const name = refLabel(data, ref);
  if (name === null) return { color, body: t('map.missing'), picture: null };
  if (ref.kind === 'entity') {
    const e = asEntity(data.entities[ref.id]);
    return { color, body: [name, e?.description ?? ''].filter(Boolean).join('\n'), picture: e?.image ?? null };
  }
  if (ref.kind === 'document') {
    const words = (asDocument(data.documents[ref.id])?.body ?? '')
      .replace(/[ \t]*\{#[A-Za-z0-9_-]+\}[ \t]*$/gm, '')
      .replace(/<[^>]+>/g, '')
      .replace(/[#*_`>~|-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160);
    return { color, body: [name, words].filter(Boolean).join('\n'), picture: null };
  }
  return { color, body: name, picture: ref.kind === 'asset' ? ref.id : null };
}

/** What a card shows under its header. */
function bodyText(data: ProjectData, n: GraphNode): string {
  const s = asStory(n as never);
  const who = (id: string | null) => (id ? (asEntity(data.entities[id])?.name ?? id) : '');
  if (s.lines?.length) return s.lines.map((l) => (l.speaker ? `${who(l.speaker)}: ${l.text}` : l.text)).join('\n');
  if (s.options?.length) return s.options.map((o, i) => `${i + 1}. ${o.text}`).join('\n');
  if (typeof s.expr === 'string' && s.expr) return s.expr;
  if (s.ref) return who(s.ref);
  return typeof n.text === 'string' ? n.text : '';
}

/** A picture the card shows: a chapter's image or a drawing (assets/…). */
function pictureOf(n: GraphNode): string | null {
  for (const key of ['image', 'drawing']) {
    const v = n[key];
    if (typeof v === 'string' && v.startsWith('assets/')) return v;
  }
  return null;
}

function text(x: number, y: number, s: string, size: number, color: string, extra = ''): string {
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${color}"${extra}>${esc(s)}</text>`;
}

function shapePath(shape: string, x: number, y: number, w: number, h: number): string {
  if (shape === 'ellipse') return `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}"`;
  if (shape === 'diamond')
    return `<polygon points="${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}"`;
  if (shape === 'para') {
    const k = Math.min(w * 0.2, h * 0.5);
    return `<polygon points="${x + k},${y} ${x + w},${y} ${x + w - k},${y + h} ${x},${y + h}"`;
  }
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${shape === 'rect' ? 2 : 12}"`;
}

function node(data: ProjectData, n: GraphNode, connected: ReadonlySet<string>): string {
  const kind = kindOf(n.kind);
  const card = n.kind === REF_NODE ? refCard(data, n) : null;
  const head = colorHex(card?.color ?? n.color, kind.color);
  const out: string[] = [];
  const title = typeof n.title === 'string' ? n.title : '';
  const body = card ? card.body : bodyText(data, n);
  if (kind.shape) {
    const bare = kind.shape === 'none';
    out.push(
      `${shapePath(kind.shape, n.x, n.y, n.w, n.h)} fill="${bare ? 'none' : mix(THEME.surface, head, 0.3)}" stroke="${bare ? 'none' : head}" stroke-width="1.5"/>`,
    );
    const words = wrap(title || body, n.w - 16, 13, Math.max(1, Math.floor((n.h - 8) / 17)));
    const top = n.y + n.h / 2 - ((words.length - 1) * 17) / 2 + 4;
    words.forEach((w, i) => out.push(text(n.x + n.w / 2, top + i * 17, w, 13, THEME.text, ' text-anchor="middle"')));
    return out.join('');
  }
  const sticker = kind.sticker === true;
  const fill = sticker ? mix(THEME.surface, head, 0.35) : THEME.surface;
  out.push(
    `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="8" fill="${fill}" stroke="${THEME.line}" stroke-width="1"/>`,
  );
  let top = n.y + 8;
  if (!sticker) {
    out.push(
      `<path d="M${n.x},${n.y + HEADER_H} v${-(HEADER_H - 8)} a8,8 0 0 1 8,-8 h${n.w - 16} a8,8 0 0 1 8,8 v${HEADER_H - 8} z" fill="${head}"/>`,
    );
    const head1 = wrap(title, n.w - 20, 13, 1)[0] ?? '';
    out.push(text(n.x + 10, n.y + 19, head1, 13, '#ffffff', ' font-weight="600"'));
    top = n.y + HEADER_H + 8;
  }
  const picture = card ? card.picture : pictureOf(n);
  if (picture && card && card.body) {
    // A card of the map: its name above the picture.
    out.push(text(n.x + 10, top + 11, wrap(card.body, n.w - 20, 12, 1)[0] ?? '', 12, THEME.text));
    top += 18;
  }
  if (picture) {
    const h = n.y + n.h - top - 6;
    if (h > 10)
      out.push(
        `<image href="${esc(picture)}" x="${n.x + 6}" y="${top - 2}" width="${n.w - 12}" height="${h}" preserveAspectRatio="xMidYMid meet"/>`,
      );
  } else {
    const shown = sticker ? [title, body].filter(Boolean).join('\n') : body;
    const lines = wrap(shown, n.w - 20, 12, Math.max(0, Math.floor((n.y + n.h - top - 4) / 16)));
    lines.forEach((l, i) => out.push(text(n.x + 10, top + 11 + i * 16, l, 12, sticker ? THEME.text : THEME.muted)));
  }
  for (const port of portsOf(n)) {
    if (port.anchor && !connected.has(`${n.id}:${port.id}`)) continue;
    out.push(
      `<circle cx="${n.x + port.x}" cy="${n.y + port.y}" r="4.5" fill="${THEME.surface2}" stroke="${mix(THEME.bg, THEME.muted, 0.8)}" stroke-width="1.5"/>`,
    );
  }
  return out.join('');
}

function edge(curve: Curve, color: string, label: string | undefined): string {
  const d = endDirection(curve);
  const len = 10;
  const wing = 5;
  const bx = curve.x2 - d.x * len;
  const by = curve.y2 - d.y * len;
  const head = `${curve.x2},${curve.y2} ${bx - d.y * wing},${by + d.x * wing} ${bx + d.y * wing},${by - d.x * wing}`;
  const out = [
    `<path d="M${curve.x1},${curve.y1} C${curve.c1x},${curve.c1y} ${curve.c2x},${curve.c2y} ${bx},${by}" fill="none" stroke="${color}" stroke-width="2"/>`,
    `<polygon points="${head}" fill="${color}"/>`,
  ];
  if (label) {
    // The middle of the curve (t = 0.5).
    const mx = (curve.x1 + 3 * curve.c1x + 3 * curve.c2x + curve.x2) / 8;
    const my = (curve.y1 + 3 * curve.c1y + 3 * curve.c2y + curve.y2) / 8;
    const w = Math.min(200, label.length * 7 + 12);
    out.push(
      `<rect x="${mx - w / 2}" y="${my - 10}" width="${w}" height="20" rx="4" fill="${THEME.surface2}" stroke="${THEME.line}"/>`,
      text(mx, my + 4, wrap(label, w - 8, 12, 1)[0] ?? '', 12, THEME.text, ' text-anchor="middle"'),
    );
  }
  return out.join('');
}

export interface RenderedGraph {
  svg: string;
  width: number;
  height: number;
  nodes: number;
  edges: number;
  groups: number;
}

/** The graph, or one of its groups with its members and the edges between them. */
export function renderGraph(data: ProjectData, graph: GraphDoc, groupId?: string | null): RenderedGraph {
  let g = graph;
  if (groupId) {
    const group = graph.groups.find((x) => x.id === groupId);
    if (!group) throw new Error(`группы «${groupId}» нет в графе`);
    const members = new Set(group.members);
    g = {
      ...graph,
      groups: [group],
      nodes: graph.nodes.filter((n) => members.has(n.id)),
      edges: graph.edges.filter((e) => members.has(e.from.node) && members.has(e.to.node)),
    };
  }
  const index = new GraphIndex(g);
  const b = boundsOf([...g.nodes, ...g.groups]) ?? { minX: 0, minY: 0, maxX: 400, maxY: 300 };
  const x0 = Math.floor(b.minX - MARGIN);
  const y0 = Math.floor(b.minY - MARGIN);
  const width = Math.ceil(b.maxX - b.minX + MARGIN * 2);
  const height = Math.ceil(b.maxY - b.minY + MARGIN * 2);
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x0} ${y0} ${width} ${height}" font-family="${esc(FONT)}">`,
    `<rect x="${x0}" y="${y0}" width="${width}" height="${height}" fill="${THEME.bg}"/>`,
  ];
  for (const group of g.groups) {
    const c = colorHex(group.color, '#5b6474');
    out.push(
      `<rect x="${group.x}" y="${group.y}" width="${group.w}" height="${group.h}" rx="10" fill="${c}" fill-opacity="0.08" stroke="${c}" stroke-opacity="0.6" stroke-width="1.5"/>`,
      `<path d="M${group.x},${group.y + HEADER_H} v${-(HEADER_H - 10)} a10,10 0 0 1 10,-10 h${group.w - 20} a10,10 0 0 1 10,10 v${HEADER_H - 10} z" fill="${c}" fill-opacity="0.22"/>`,
      text(
        group.x + 10,
        group.y + 19,
        wrap(group.title ?? '', group.w - 20, 13, 1)[0] ?? '',
        13,
        THEME.text,
        ' font-weight="600"',
      ),
    );
  }
  g.edges.forEach((e, i) => {
    const curve = index.curves[i];
    if (!curve) return;
    const color = e.color ? colorHex(e.color, THEME.edge) : mix(THEME.bg, THEME.muted, 0.55);
    out.push(edge(curve, color, typeof e.label === 'string' && e.label ? e.label : undefined));
  });
  const connected = new Set(g.edges.flatMap((e) => [`${e.from.node}:${e.from.port}`, `${e.to.node}:${e.to.port}`]));
  for (const n of g.nodes) out.push(node(data, n, connected));
  out.push('</svg>');
  return { svg: out.join('\n'), width, height, nodes: g.nodes.length, edges: g.edges.length, groups: g.groups.length };
}
