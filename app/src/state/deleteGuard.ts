// Deleting what the text of the project mentions (1.0, spec "ИИ-агенты" 5.5): the owner is asked first and sees
// where the id is written. Any part of the interface asks through `confirmDelete`; one dialog answers.

import { mentionsOf, type Mention, type Skip } from '../agents/mentions';
import { atom } from '../core/atom';
import type { ProjectData } from '../core/project/types';

export interface DeleteQuestion {
  mentions: Mention[];
  answer: (ok: boolean) => void;
}

export const deleteQuestion = atom<DeleteQuestion | null>(null);

/** True at once when nothing mentions the ids; otherwise what the owner answers. */
export function confirmDelete(data: ProjectData, ids: readonly string[], skip: Skip = {}): true | Promise<boolean> {
  const mentions = mentionsOf(data, ids, skip);
  if (!mentions.length) return true;
  deleteQuestion.get()?.answer(false);
  return new Promise<boolean>((resolve) => {
    deleteQuestion.set({
      mentions,
      answer: (ok) => {
        deleteQuestion.set(null);
        resolve(ok);
      },
    });
  });
}

/** Runs `remove` when the owner agrees (or nothing mentions the ids). */
export function guardedDelete(data: ProjectData, ids: readonly string[], skip: Skip, remove: () => void): void {
  const ok = confirmDelete(data, ids, skip);
  if (ok === true) remove();
  else void ok.then((yes) => yes && remove());
}
