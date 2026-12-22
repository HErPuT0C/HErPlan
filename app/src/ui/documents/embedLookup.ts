// Keeps what the embeds of open documents show (F5-04) in step with the project: names of entities, titles of
// story nodes and documents, values of fields, where a link leads; embeds redraw when what they show changes.

import { useEffect } from 'react';
import type { ProjectData } from '../../core/project/types';
import { fieldText, linkLabel, wikiLabel } from '../../documents/lookups';
import { setAssetResolver, setEmbedLookup } from '../../documents/markdown';
import { linkTarget } from '../../documents/places';
import { formatDate, t } from '../../i18n';
import { GAME_VALUES_FILE, valueText } from '../../collab/gameValues';
import { gameFiles } from '../../state/gameFiles';
import { platform } from '../../platform';
import type { OpenProject } from '../../state/project';
import { placeLabel } from './places';
import { versioned } from '../assetVersion';

/** Keeps the embeds of every open document in step with the project. */
export function useEmbedLookup(project: OpenProject): void {
  useEffect(() => {
    const { store, dir } = project;
    // With the file's version: a drawing saved again shows anew (0.9).
    setAssetResolver((path) =>
      platform()
        .assetUrl(dir, path)
        .then((url) => versioned(url, path)),
    );
    let last: ProjectData | null = null;
    let lastValues = gameFiles.get().values;
    const sync = () => {
      const data = store.getState();
      // Typing in a document changes only its text: the embeds have nothing new to show.
      if (
        last &&
        lastValues === gameFiles.get().values &&
        last.entities === data.entities &&
        last.graphs === data.graphs &&
        last.types === data.types &&
        Object.keys(last.documents).every((id) => last!.documents[id]?.path === data.documents[id]?.path) &&
        Object.keys(last.documents).length === Object.keys(data.documents).length
      ) {
        return;
      }
      last = data;
      lastValues = gameFiles.get().values;
      setEmbedLookup({
        linkLabel: (kind, ref) => linkLabel(store.getState(), kind, ref),
        fieldText: (entity, field) => fieldText(store.getState(), entity, field),
        wikiLabel: (target) => wikiLabel(store.getState(), target),
        gameValue: (key) => {
          const values = gameFiles.get().values;
          if (!values || !(key in values.values)) return null;
          return {
            text: valueText(values.values[key]),
            hint: t('values.hint', {
              source: values.source || GAME_VALUES_FILE,
              date: values.exportedAt ? formatDate(Date.parse(values.exportedAt)) : '—',
            }),
          };
        },
        linkHint: (kind, ref, place) => {
          const data = store.getState();
          return t('docs.link.hint', { where: placeLabel(data, linkTarget(data, kind, ref, place)) });
        },
      });
    };
    sync();
    const stopStore = store.subscribe(sync);
    const stopValues = gameFiles.subscribe(sync);
    return () => {
      stopStore();
      stopValues();
    };
  }, [project]);
}
