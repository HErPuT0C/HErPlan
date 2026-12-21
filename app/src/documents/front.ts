// Fields of a document in its front matter (1.0, spec "ИИ-агенты" 5.3): title, summary, status, tags and who
// edited it last. All of them are optional; keys HErPlan does not know stay as they were, in their order.
// Only simple YAML is read: `key: value`, a quoted value, a list `[a, b]` or lines `  - a` under the key.

export type DocStatus = 'draft' | 'approved' | 'outdated';
export const DOC_STATUSES: readonly DocStatus[] = ['draft', 'approved', 'outdated'];
/** Names of the statuses in the interface. */
export const STATUS_NAMES = {
  draft: 'docs.status.draft',
  approved: 'docs.status.approved',
  outdated: 'docs.status.outdated',
} as const;

/** Who edits in HErPlan itself. */
export const OWNER = 'owner';

export interface FrontFields {
  title: string | null;
  summary: string | null;
  status: DocStatus | null;
  tags: string[];
  updatedBy: string | null;
}

const KEY = /^([A-Za-z0-9_-]+):(.*)$/;

const scalar = (raw: string): string => {
  const v = raw.trim();
  if (v.startsWith('"')) {
    try {
      return String(JSON.parse(v));
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length > 1) return v.slice(1, -1).replace(/''/g, "'");
  return v.replace(/\s+#.*$/, '');
};

const list = (raw: string): string[] => {
  const v = raw.trim();
  if (!v.startsWith('[')) return v ? [scalar(v)] : [];
  return v
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map(scalar)
    .filter(Boolean);
};

/** The lines of one key: its own and the indented ones after it (a block list). */
function keyLines(front: readonly string[], key: string): { at: number; count: number } | null {
  const at = front.findIndex((l) => KEY.exec(l)?.[1] === key);
  if (at < 0) return null;
  let count = 1;
  while (at + count < front.length && /^\s+(-|\S)/.test(front[at + count]) && !KEY.test(front[at + count])) count++;
  return { at, count };
}

export function frontValue(front: readonly string[], key: string): string | null {
  const at = keyLines(front, key);
  if (!at) return null;
  const v = scalar(KEY.exec(front[at.at])![2]);
  return v || null;
}

export function frontList(front: readonly string[], key: string): string[] {
  const at = keyLines(front, key);
  if (!at) return [];
  const head = KEY.exec(front[at.at])![2];
  if (head.trim()) return list(head);
  return front
    .slice(at.at + 1, at.at + at.count)
    .map((l) => /^\s+-\s*(.*)$/.exec(l)?.[1])
    .filter((x): x is string => x !== undefined)
    .map(scalar)
    .filter(Boolean);
}

export function frontFields(front: readonly string[]): FrontFields {
  const status = frontValue(front, 'status');
  return {
    title: frontValue(front, 'title'),
    summary: frontValue(front, 'summary'),
    status: DOC_STATUSES.includes(status as DocStatus) ? (status as DocStatus) : null,
    tags: frontList(front, 'tags'),
    updatedBy: frontValue(front, 'updated-by'),
  };
}

/** A value written as YAML reads it back: quoted when it would read otherwise. */
export function yamlScalar(value: string): string {
  return /^[\p{L}\p{N}_][\p{L}\p{N}_ .,()«»—–-]*$/u.test(value) && !/^(true|false|null|yes|no|~)$/i.test(value)
    ? value
    : JSON.stringify(value);
}

/** The front matter with `key` set (null removes it); the other lines stay as they were. */
export function withFront(front: readonly string[], key: string, value: string | null): string[] {
  const out = [...front];
  const at = keyLines(out, key);
  const line = value === null ? null : `${key}: ${yamlScalar(value)}`;
  if (at) {
    if (line === null) out.splice(at.at, at.count);
    else if (frontValue(out, key) !== value || at.count > 1) out.splice(at.at, at.count, line);
  } else if (line !== null) out.push(line);
  return out;
}

/** The front matter with a list `key: [a, b]` (an empty list removes the key). */
export function withFrontList(front: readonly string[], key: string, values: readonly string[]): string[] {
  // The list is read by splitting at commas: a tag keeps no commas or brackets.
  const clean = values
    .map((v) =>
      v
        .replace(/[,[\]]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean);
  if (!clean.length) return withFront(front, key, null);
  if (frontList(front, key).join('\n') === clean.join('\n')) return [...front];
  const out = withFront(front, key, null);
  const line = `${key}: [${clean.map(yamlScalar).join(', ')}]`;
  const at = keyLines(front, key);
  out.splice(at ? at.at : out.length, 0, line);
  return out;
}
