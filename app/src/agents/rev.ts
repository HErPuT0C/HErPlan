// Versions of what an agent reads (1.0, spec "ИИ-агенты" 6.5): every read returns `rev`, a hash of the
// object as it is written to its file, and every write names the `base_rev` it was made from. If the object
// changed since, the write is refused with the current version and nothing is overwritten.

/** A 53-bit hash of a text (cyrb53) as 14 hex digits: enough to tell versions of one file apart. */
export function revOf(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}
