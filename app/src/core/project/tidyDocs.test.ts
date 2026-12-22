import { describe, expect, it } from 'vitest';
import { tidyDocumentTexts } from './tidyDocs';

const doc = (path: string, text: string) => ({ path, text });

describe('the one-time cleanup of escapes', () => {
  it('rewrites only documents with needless escapes', async () => {
    const files = [
      doc('documents/А.md', 'Предмет rm\\_kel\\_1.\n'),
      doc('documents/Б.md', 'Без экранов.\n'),
      doc('data/types.json', '{"a":"\\\\_"}'),
    ];
    expect(await tidyDocumentTexts(files)).toEqual([doc('documents/А.md', 'Предмет rm_kel_1.\n')]);
  });

  it('leaves very large documents alone and stops when told to', async () => {
    const large = doc('documents/Большой.md', `rm\\_kel\\_1\n\n${'слово '.repeat(60_000)}\n`);
    expect(await tidyDocumentTexts([large])).toEqual([]);
    expect(await tidyDocumentTexts([doc('documents/А.md', 'a\\_b\n')], () => true)).toBeNull();
  });
});
