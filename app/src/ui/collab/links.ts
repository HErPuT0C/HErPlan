// Links of questions, decisions and tasks (1.0): what they are called now and where a click takes —
// a document opens on its section.

import { asCheckList, asDecision, asQuestion, type CollabLink } from '../../collab/model';
import type { ProjectData } from '../../core/project/types';
import { linkLabel } from '../../documents/lookups';
import { findSection } from '../../documents/sections';
import { asDocument } from '../../documents/model';
import { graphTitle } from '../../story/flow';
import { graphOf } from '../../story/model';
import { findTask } from '../../tasks/model';
import { openCollab, openDocument } from '../../state/navigation';
import { openItem } from '../search/searchUi';

/** The section of a document a link names (by anchor or heading text); null when it is not there. */
export function sectionTitle(data: ProjectData, doc: string, anchor: string): string | null {
  const d = asDocument(data.documents[doc]);
  return d ? (findSection(d, anchor)?.text ?? null) : null;
}

/** What the linked object is called now ("Диздок › Бой"); null when it is gone. */
export function collabLinkLabel(data: ProjectData, link: Pick<CollabLink, 'kind' | 'id' | 'anchor'>): string | null {
  switch (link.kind) {
    case 'document': {
      const name = linkLabel(data, 'doc', link.id);
      if (name === null || !link.anchor) return name;
      return `${name} › ${sectionTitle(data, link.id, link.anchor) ?? link.anchor}`;
    }
    case 'entity':
      return linkLabel(data, 'ent', link.id);
    case 'node':
      return linkLabel(data, 'node', link.id);
    case 'asset':
      return linkLabel(data, 'asset', link.id);
    case 'graph':
      return graphOf(data, link.id) ? graphTitle(data, link.id) : null;
    case 'task':
      return findTask(data, link.id)?.task.title ?? null;
    case 'question':
      return asQuestion(data.questions[link.id])?.title ?? null;
    case 'decision':
      return asDecision(data.decisions[link.id])?.title ?? null;
  }
}

export function openCollabLink(link: Pick<CollabLink, 'kind' | 'id' | 'anchor'>): void {
  switch (link.kind) {
    case 'document':
      return openDocument(link.id, link.anchor ?? null);
    case 'question':
      return openCollab('questions', { id: link.id });
    case 'decision':
      return openCollab('decisions', { id: link.id });
    case 'graph':
      return openItem({ kind: 'chapter', id: link.id });
    default:
      return openItem({ kind: link.kind, id: link.id });
  }
}

/** The title of a list of what to check, for a task that names it. */
export const checkListTitle = (data: ProjectData, id: string): string | null =>
  asCheckList(data.checks[id])?.title ?? null;
