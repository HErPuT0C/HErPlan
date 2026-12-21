// The anchor of a heading (1.0, spec "ИИ-агенты" 5.4): `## Раздел {#k3f9qz}` at the end of the heading's line.
// Kept apart from the editor's Markdown so the console program reads sections without the editor.

export const ANCHOR_RE = /[ \t]*\{#([A-Za-z0-9_-]+)\}[ \t]*$/;

/** The anchor at the end of a heading's line and the line without it. */
export function headingAnchor(text: string): { text: string; anchor: string | null } {
  const m = ANCHOR_RE.exec(text);
  return m ? { text: text.slice(0, m.index), anchor: m[1] } : { text, anchor: null };
}
