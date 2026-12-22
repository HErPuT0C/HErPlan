// Numbers from the game in documents (1.0, spec "ИИ-агенты" 7.5): the game's script exports its settings into
// data/game_values.json; a document writes `{{cfg.ap_regen_per_tact}}` and HErPlan shows the value. The file
// keeps `{{…}}`: HErPlan never puts the number in its place, so the text follows the game.

export const GAME_VALUES_FILE = 'data/game_values.json';

export interface GameValues {
  /** Where the values come from, e.g. "scr_config". */
  source: string;
  exportedAt: string;
  values: Record<string, string | number | boolean | null>;
}

/** A key of a value: dotted words, `cfg.ap_regen_per_tact`. */
export const VALUE_KEY = '[A-Za-z_][A-Za-z0-9_]*(?:\\.[A-Za-z0-9_-]+)+';
/** `{{key}}` at the start of a text (the document's tokenizer). */
export const VALUE_START_RE = new RegExp(`^\\{\\{(${VALUE_KEY})\\}\\}`);
const VALUE_ALL_RE = new RegExp(`\\{\\{(${VALUE_KEY})\\}\\}`, 'g');

/** The file as read: null when it is missing; `ok` false when it is there but does not read. */
export function parseGameValues(text: string | null): { values: GameValues | null; ok: boolean } {
  if (text === null) return { values: null, ok: true };
  try {
    const raw = JSON.parse(text.replace(/^\uFEFF/, '')) as Record<string, unknown>;
    const values: GameValues['values'] = {};
    const source = raw && typeof raw === 'object' ? raw.values : null;
    if (!source || typeof source !== 'object' || Array.isArray(source)) return { values: null, ok: false };
    for (const [key, v] of Object.entries(source as Record<string, unknown>)) {
      if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) values[key] = v as string;
    }
    return {
      values: {
        source: typeof raw.source === 'string' ? raw.source : '',
        exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : '',
        values,
      },
      ok: true,
    };
  } catch {
    return { values: null, ok: false };
  }
}

/** The keys a text names, each once, in order. */
export function valueKeysIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(VALUE_ALL_RE)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** A value as the document shows it: 2, 0.5, "да"/"нет" stays as written by the game. */
export function valueText(v: GameValues['values'][string]): string {
  if (v === null) return '—';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  return String(v);
}
