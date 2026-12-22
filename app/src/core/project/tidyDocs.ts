// The one-time cleanup of escapes (1.0, spec "ИИ-агенты", 3.1): HErPlan before 1.0 wrote "rm\_kel\_1" and
// "\[есть\]", which agents and people do not find when they search for the text. Documents are written again
// without the escapes that change nothing; the front matter, line ends and every other byte stay. A snapshot
// of the project is made first, and a mark in .herplan/migrations.json keeps it from running twice.

import type { FileText } from '../../platform/types';
import { tidyEscapes } from '../../documents/keep';
import { bodyStart } from '../../documents/model';

export const MIGRATIONS_FILE = '.herplan/migrations.json';

const ESCAPED = /\\[!-/:-@[-`{-~]|&(?:amp|lt|gt|quot);|&#\d{2,3};/;

/** Larger documents keep their escapes: reading one again and again to compare would take minutes (1.0.1). */
const MAX_LENGTH = 300_000;

/**
 * Documents whose text changes, with their new text; null when `cancelled` said to stop. The window gets its
 * turn between documents (1.0.1): it must answer while a large project is tidied.
 */
export async function tidyDocumentTexts(
  files: readonly FileText[],
  cancelled: () => boolean = () => false,
): Promise<FileText[] | null> {
  const out: FileText[] = [];
  for (const f of files) {
    if (!f.path.startsWith('documents/') || !f.path.endsWith('.md') || !ESCAPED.test(f.text)) continue;
    if (f.text.length > MAX_LENGTH) continue;
    await new Promise((resolve) => setTimeout(resolve));
    if (cancelled()) return null;
    const at = bodyStart(f.text);
    const body = f.text.slice(at);
    const crlf = body.includes('\r\n');
    const lf = crlf ? body.replace(/\r\n/g, '\n') : body;
    let tidy: string;
    try {
      tidy = tidyEscapes(lf);
    } catch {
      continue;
    }
    if (tidy === lf) continue;
    out.push({ path: f.path, text: f.text.slice(0, at) + (crlf ? tidy.replace(/\n/g, '\r\n') : tidy) });
  }
  return out;
}

/** The migrations done, from .herplan/migrations.json ("escapes": when). */
export function readMigrations(text: string | null): Record<string, string> {
  if (!text) return {};
  try {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}
