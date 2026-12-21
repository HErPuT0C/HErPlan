// What the embedded engine of herplan-cli (QuickJS) lacks of a browser and the program's code uses: timers
// (the autosaver schedules one; the console program saves explicitly), random bytes for ids, UTF-8 encoding,
// plural rules and number formats of Intl for Russian and English, and a console that writes to stderr.

interface CliHost {
  random(count: number): number[];
  log(text: string): void;
}
declare const host: CliHost;

const g = globalThis as Record<string, unknown>;

if (typeof g.setTimeout !== 'function') {
  let next = 1;
  g.setTimeout = () => next++;
  g.clearTimeout = () => undefined;
  g.setInterval = () => next++;
  g.clearInterval = () => undefined;
}

if (typeof g.console !== 'object' || g.console === null) {
  const write = (...parts: unknown[]) =>
    host.log(
      parts
        .map((p) => (typeof p === 'string' ? p : p instanceof Error ? (p.stack ?? p.message) : JSON.stringify(p)))
        .join(' '),
    );
  g.console = { log: write, info: write, warn: write, error: write, debug: () => undefined };
}

if (typeof g.crypto !== 'object' || g.crypto === null) {
  g.crypto = {
    getRandomValues<T extends ArrayBufferView>(array: T): T {
      const bytes = host.random(array.byteLength);
      new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(bytes);
      return array;
    },
  };
}

if (typeof g.TextEncoder !== 'function') {
  g.TextEncoder = class {
    encode(text = ''): Uint8Array {
      const out: number[] = [];
      for (const ch of text) {
        const c = ch.codePointAt(0)!;
        if (c < 0x80) out.push(c);
        else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
        else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
      return Uint8Array.from(out);
    }
  };
}

if (typeof g.Intl !== 'object' || g.Intl === null) {
  const ru = (n: number): string => {
    if (!Number.isInteger(n)) return 'other';
    const d = n % 10;
    const h = n % 100;
    if (d === 1 && h !== 11) return 'one';
    if (d >= 2 && d <= 4 && (h < 12 || h > 14)) return 'few';
    return 'many';
  };
  const en = (n: number): string => (n === 1 ? 'one' : 'other');
  g.Intl = {
    PluralRules: class {
      constructor(private readonly locale: string) {}
      select(n: number): string {
        return String(this.locale).startsWith('ru') ? ru(n) : en(n);
      }
    },
    NumberFormat: class {
      constructor(
        _locale?: string,
        private readonly options: { maximumFractionDigits?: number } = {},
      ) {}
      format(n: number): string {
        const digits = this.options.maximumFractionDigits;
        return digits === undefined ? String(n) : String(Number(n.toFixed(digits)));
      }
    },
    DateTimeFormat: class {
      format(d: Date): string {
        return d.toISOString().replace('T', ' ').slice(0, 16);
      }
    },
  };
}

export {};
