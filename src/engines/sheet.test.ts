import { readFileSync } from 'node:fs';
import { chmod, mkdir, open, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';
import { annotateSheet } from '@claudiamatosa/fortissimo-core/sheet/annotate';
import { describeSheet } from '@claudiamatosa/fortissimo-core/sheet/describe';
import { failureOfReadError, MOST_QUARTERS, SHEET_LIMITS } from '@claudiamatosa/fortissimo-core/sheet/limits';
import type { Word } from '@claudiamatosa/fortissimo-core/sheet/recognise';
import { MODELS, type Progress, ReadError, type ReadResult } from '@claudiamatosa/homr-web/node';
import { JSDOM } from 'jsdom';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoredFile } from '../files/fileStore.ts';
import { tempDir } from '../test/tempDir.ts';
import type { Model } from './models.ts';
import { type SheetParts, sheetEngine } from './sheet.ts';
import { switchOffTelemetry } from './telemetry.ts';
import type { EngineUpdate } from './types.ts';

const never = new AbortController().signal;
const MUSIC_XML = readFileSync(new URL('./fixtures/movements.musicxml', import.meta.url), 'utf8');
const { window } = new JSDOM('');
afterAll(() => window.close());
const parser = {
  parse: (text: string) => new window.DOMParser().parseFromString(text, 'application/xml'),
  serialize: (document: Document) => new window.XMLSerializer().serializeToString(document),
};

let dir: string;
let first: StoredFile;
const stored = (path: string): StoredFile => ({ id: 'id', name: 'score.pdf', bytes: 1, path });

beforeAll(async () => {
  dir = await tempDir('sheet-');
  const path = join(dir, 'score.pdf');
  await writeFile(path, '%PDF-1.7 a score');
  first = stored(path);
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

const result = (extra: Partial<ReadResult> = {}): ReadResult => ({
  musicXml: MUSIC_XML,
  pages: [],
  warnings: [],
  layout: [],
  ...extra,
});

/** What the fake parts did, in order, and what the reader was asked. */
function fakeParts(
  options: {
    read?: (blobs: Blob[], signal: AbortSignal | undefined, progress: (p: Progress) => void) => Promise<ReadResult>;
    words?: () => Promise<Word[][]>;
    closeReader?: () => void;
    closeStrips?: () => Promise<void>;
    createReader?: () => Promise<never>;
  } = {},
) {
  const events: string[] = [];
  const blobs: Blob[][] = [];
  const bytes = new Map<string, Uint8Array | ArrayBuffer>();
  const parts: SheetParts = {
    modelPath: async (model: Model, _dir, reason, onBytes) => {
      events.push(`model ${reason}`);
      onBytes?.(model.bytes);
      return join(dir, 'score.pdf');
    },
    createReader: async (readerOptions) => {
      events.push('createReader');
      if (options.createReader) return options.createReader();
      for (const model of MODELS) bytes.set(model.name, await readerOptions.loadModel(model));
      return {
        read: async (pages, { signal } = {}) => {
          events.push('read');
          blobs.push([pages].flat());
          const progress = (p: Progress) => readerOptions.onProgress?.(p);
          return (options.read ?? (async () => result()))([pages].flat(), signal, progress);
        },
        close: () => {
          events.push('close reader');
          options.closeReader?.();
        },
      };
    },
    createStripReader: () => ({
      read: async () => {
        events.push('read words');
        return (await options.words?.()) ?? [];
      },
      close: async () => {
        events.push('close words');
        await options.closeStrips?.();
      },
    }),
  };
  return { parts, events, blobs, bytes };
}

const reasonOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (error: unknown) => (error instanceof EngineError ? error.reason : error),
  );

beforeEach(() => {
  vi.stubEnv('ORT_DISABLE_TELEMETRY', '1');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('sheetEngine', () => {
  it('reports the steps in order, each ending at 1, with the number of pages once known', async () => {
    const { parts } = fakeParts({
      read: async (_blobs, _signal, progress) => {
        progress({ step: 'pages', done: 1, total: 2 });
        progress({ step: 'pages', done: 2, total: 2 });
        return result();
      },
    });
    const updates: EngineUpdate[] = [];
    await sheetEngine('/models', parts)([first], (u) => updates.push(u), never);
    const steps = updates.map((u) => u.step).filter((step, i, all) => all.indexOf(step) === i);
    expect(steps).toEqual(['readingTools', 'pages', 'reading', 'writing']);
    for (const step of steps) expect(updates.findLast((u) => u.step === step)?.fraction).toBe(1);
    expect(updates.filter((u) => u.step === 'pages').map((u) => [u.fraction, u.pages])).toEqual([
      [0, undefined],
      [0.5, 2],
      [1, 2],
    ]);
    // The fractions of a step never go back.
    for (const step of steps) {
      const fractions = updates.filter((u) => u.step === step).map((u) => u.fraction);
      expect(fractions).toEqual([...fractions].sort((a, b) => a - b));
    }
  });

  it('asks for each model of the reader with the reason reading-download, and gives the reader the bytes of the file', async () => {
    const { parts, events, bytes } = fakeParts();
    await sheetEngine('/models', parts)([first], () => {}, never);
    expect(events.filter((e) => e.startsWith('model'))).toEqual(MODELS.map(() => 'model reading-download'));
    expect([...bytes.keys()]).toEqual(MODELS.map((m) => m.name));
    expect(new TextDecoder().decode(bytes.get('segmentation') as Uint8Array)).toBe('%PDF-1.7 a score');
  });

  it('hands the files to the reader as blobs, in order', async () => {
    const second = join(dir, 'second.png');
    await writeFile(second, 'picture');
    const { parts, blobs } = fakeParts();
    await sheetEngine('/models', parts)([first, stored(second)], () => {}, never);
    expect(blobs).toHaveLength(1);
    expect(await Promise.all(blobs[0].map((blob) => blob.text()))).toEqual(['%PDF-1.7 a score', 'picture']);
    // homr-web posts them to a separate thread, and a blob that is backed by a file can't be posted to another thread.
    expect(() => blobs[0].map((blob) => structuredClone(blob))).not.toThrow();
  });

  it('writes what core finds into the MusicXML, and returns the fields core finds', async () => {
    const { parts } = fakeParts();
    const found = await sheetEngine('/models', parts)([first], () => {}, never);
    const facts = describeSheet(MUSIC_XML, [], parser);
    expect(facts.movements.length).toBeGreaterThan(1);
    expect(found).toEqual({
      kind: 'sheet',
      musicXml: annotateSheet(MUSIC_XML, facts, parser),
      ...(facts.title && { title: facts.title }),
      ...(facts.composer && { composer: facts.composer }),
      movements: facts.movements,
      hardToRead: false,
    });
  });

  it('gives the words that are read to core, after the reader is closed', async () => {
    const strip = { top: 0, height: 0.1, width: 4, data: new Uint8ClampedArray(16) };
    const layout = [{ file: 1, page: 1, lines: [], text: [], strips: [strip] }];
    const { parts, events } = fakeParts({
      read: async () => result({ layout: layout as never }),
      words: async () => [[{ text: 'Sonata', left: 0, top: 0, width: 1, height: 1, confidence: 90 }]],
    });
    await sheetEngine('/models', parts)([first], () => {}, never);
    expect(events.indexOf('close reader')).toBeLessThan(events.indexOf('read words'));
    expect(events.indexOf('read words')).toBeLessThan(events.indexOf('close words'));
  });

  describe('a title that is not plain text', () => {
    /** The music without a title in it, and a page with `title` printed on it as the biggest words, above the composer. */
    const printed = (title: string) => {
      const word = (text: string, top: number, left: number, height: number) => ({
        text,
        top,
        left,
        width: 0.3,
        height,
      });
      const layout = [
        {
          file: 1,
          page: 1,
          lines: [{ measure: 0, top: 0.2, bottom: 0.25, left: 0.1, right: 0.9 }],
          text: [word(title, 0.05, 0.35, 0.03), word('Henry Eccles', 0.12, 0.7, 0.012)],
        },
      ];
      const musicXml = MUSIC_XML.replace(/<work>.*<\/work>/, '').replace(/<identification>.*<\/identification>/, '');
      return fakeParts({ read: async () => result({ musicXml, layout: layout as never }) }).parts;
    };

    it('is written as text, so that the MusicXML parses again with the same title', async () => {
      const found = await sheetEngine('/models', printed('<b>&amp; Sonata'))([first], () => {}, never);
      expect(found.title).toBe('<b>&amp; Sonata');
      const document = parser.parse(found.musicXml);
      expect(document.querySelector('parsererror')).toBeNull();
      expect(document.querySelector('work-title')?.textContent).toBe('<b>&amp; Sonata');
      expect(document.querySelector('work-title b')).toBeNull();
    });

    it('does not put a control character into the MusicXML, which would no longer parse', async () => {
      const found = await sheetEngine('/models', printed('Sonata in G\u0001 minor'))([first], () => {}, never);
      // Such a title is dropped by `wordsOf` of core, so the MusicXML has none.
      expect(found.title).toBeUndefined();
      expect(found.musicXml).not.toContain('\u0001');
      expect(parser.parse(found.musicXml).querySelector('parsererror')).toBeNull();
    });
  });

  describe('hardToRead', () => {
    it.each([
      [[{ kind: 'low-resolution', file: 1, page: 1, staffSpace: 5 }], true],
      [[{ kind: 'empty-page', file: 1, page: 2 }], false],
      [[{ kind: 'scaled-down', file: 1, page: 1, from: [1, 1], to: [1, 1] }], false],
      [[], false],
      [
        [
          { kind: 'empty-page', file: 1, page: 2 },
          { kind: 'low-resolution', file: 1, page: 3, staffSpace: 4 },
        ],
        true,
      ],
    ])('for the warnings %j is %s', async (warnings, expected) => {
      const { parts } = fakeParts({ read: async () => result({ warnings: warnings as never }) });
      const found = await sheetEngine('/models', parts)([first], () => {}, never);
      expect(found.hardToRead).toBe(expected);
    });
  });

  describe('failures of the reader', () => {
    it.each([
      ['no-music', 'no-music'],
      ['unreadable', 'unreadable'],
      ['too-large', 'too-large'],
      ['model', 'reading-download'],
      ['memory', 'failed'],
    ] as const)('maps the kind %s of an error while reading to %s, as core does', async (kind, reason) => {
      expect(failureOfReadError(kind)).toBe(reason);
      const { parts, events } = fakeParts({
        read: async () => {
          throw new ReadError(kind, 'Not readable.', 2);
        },
      });
      const error = await sheetEngine('/models', parts)([first], () => {}, never).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(EngineError);
      // The message of the reader is kept for a fault of the file only: the message of a fault of the server is logged.
      expect(error).toMatchObject({
        reason,
        message:
          reason === 'failed' || reason === 'reading-download'
            ? `The reader of the music ended with the error ${kind}.`
            : 'Not readable.',
      });
      expect(events.filter((e) => e.startsWith('close'))).toEqual(['close reader', 'close words']);
    });

    it('maps an error of starting the reader, such as a model that does not load, in the same way', async () => {
      const { parts, events } = fakeParts({
        createReader: async () => {
          throw new ReadError('model', 'The worker could not start.');
        },
      });
      expect(await reasonOf(sheetEngine('/models', parts)([first], () => {}, never))).toBe('reading-download');
      expect(events).not.toContain('read');
      expect(events).toContain('close words');
    });

    it('fails as failed, with the error as it is, for anything else', async () => {
      const { parts } = fakeParts({
        read: async () => {
          throw new Error('Out of nowhere.');
        },
      });
      const error = await sheetEngine('/models', parts)([first], () => {}, never).catch((e: unknown) => e);
      expect(error).toMatchObject({ message: 'Out of nowhere.' });
      expect(error).not.toBeInstanceOf(EngineError);
    });

    it('fails with the reason of core when the MusicXML can not be read', async () => {
      const { parts, events } = fakeParts({ read: async () => result({ musicXml: '<score-partwise><part' }) });
      expect(await reasonOf(sheetEngine('/models', parts)([first], () => {}, never))).toBe('unreadable');
      expect(events.filter((e) => e.startsWith('close'))).toEqual(['close reader', 'close words']);
    });

    it('fails as no-music for a score without notes', async () => {
      const { parts } = fakeParts({
        read: async () =>
          result({
            musicXml: '<score-partwise><part-list/><part id="P1"><measure number="1"/></part></score-partwise>',
          }),
      });
      expect(await reasonOf(sheetEngine('/models', parts)([first], () => {}, never))).toBe('no-music');
    });
  });

  describe('inputs that people make mistakes with', () => {
    const cases: [string, Uint8Array, string][] = [
      ['a truncated PDF', new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<< /Type /Catalog'), 'a PDF that ends early'],
      ['text renamed .pdf', new TextEncoder().encode('Just some words.'), 'text'],
      ['a file of zero bytes', new Uint8Array(), 'nothing'],
    ];

    it.each(cases)('fails as unreadable for %s, and leaves nothing open', async (_name, content) => {
      const path = join(dir, 'odd.pdf');
      await writeFile(path, content);
      // homr-web gives the kind unreadable for each of these.
      const seen: number[] = [];
      const { parts, events } = fakeParts({
        read: async (blobs) => {
          seen.push(blobs[0].size);
          throw new ReadError('unreadable', 'The file could not be read.');
        },
      });
      const run = sheetEngine('/models', parts)([stored(path)], () => {}, never);
      expect(await reasonOf(run)).toBe('unreadable');
      expect(seen).toEqual([content.length]);
      expect(events.filter((e) => e.startsWith('close'))).toEqual(['close reader', 'close words']);
    });

    it('fails as unreadable for a file that is removed after the sizes were checked', async () => {
      const path = join(dir, 'vanishing.pdf');
      await writeFile(path, '%PDF-1.7');
      const { parts, blobs } = fakeParts();
      const inner = parts.modelPath;
      parts.modelPath = async (...args) => {
        await rm(path, { force: true });
        return inner(...args);
      };
      const run = sheetEngine('/models', parts)([stored(path)], () => {}, never);
      expect(await reasonOf(run)).toBe('unreadable');
      expect(blobs).toEqual([]);
    });

    describe('a file that can not be opened', () => {
      it('fails as unreadable for a folder, from the size check or from the read', async () => {
        const folder = join(dir, 'a-folder.pdf');
        await mkdir(folder, { recursive: true });
        const { parts, blobs } = fakeParts();
        // The size of a folder is small, so the read is where it fails.
        expect(await reasonOf(sheetEngine('/models', parts)([stored(folder)], () => {}, never))).toBe('unreadable');
        expect(blobs).toEqual([]);
      });

      it('fails as failed, with the error as cause and one warning, when the size can not be read (EACCES)', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const closed = join(dir, 'closed-folder');
        await mkdir(closed, { recursive: true });
        await writeFile(join(closed, 'score.pdf'), '%PDF-1.7');
        await chmod(closed, 0o000);
        try {
          const { parts, events } = fakeParts();
          const error = await sheetEngine('/models', parts)([stored(join(closed, 'score.pdf'))], () => {}, never).catch(
            (e: unknown) => e,
          );
          expect(error).toBeInstanceOf(EngineError);
          expect(error).toMatchObject({ reason: 'failed', cause: { code: 'EACCES' } });
          expect(events).toEqual([]);
          expect(warn).toHaveBeenCalledTimes(1);
          expect(String(warn.mock.calls[0])).toContain('EACCES');
        } finally {
          await chmod(closed, 0o700);
        }
      });

      it('fails as failed, with the error as cause and one warning, when the file can not be read (EACCES)', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const path = join(dir, 'locked.pdf');
        await writeFile(path, '%PDF-1.7');
        await chmod(path, 0o000);
        try {
          const { parts, blobs } = fakeParts();
          const error = await sheetEngine('/models', parts)([stored(path)], () => {}, never).catch((e: unknown) => e);
          expect(error).toMatchObject({ reason: 'failed', cause: { code: 'EACCES' } });
          expect(blobs).toEqual([]);
          expect(warn).toHaveBeenCalledTimes(1);
          expect(String(warn.mock.calls[0])).toContain('EACCES');
          expect(String(warn.mock.calls[0])).not.toContain('%PDF');
        } finally {
          await chmod(path, 0o600);
        }
      });

      it('does not warn for a file that is not there', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { parts } = fakeParts();
        await sheetEngine('/models', parts)([stored(join(dir, 'gone-too.pdf'))], () => {}, never).catch(() => {});
        expect(warn).not.toHaveBeenCalled();
      });
    });

    it('fails as unreadable for a file that is not there, before any model is asked for', async () => {
      const { parts, events } = fakeParts();
      const run = sheetEngine('/models', parts)([stored(join(dir, 'gone.pdf'))], () => {}, never);
      expect(await reasonOf(run)).toBe('unreadable');
      expect(events).toEqual([]);
    });
  });

  describe('limits', () => {
    it('fails as too-large for more files than the limit, before any model is asked for', async () => {
      const { parts, events } = fakeParts();
      const files = Array.from({ length: SHEET_LIMITS.files + 1 }, () => first);
      expect(await reasonOf(sheetEngine('/models', parts)(files, () => {}, never))).toBe('too-large');
      expect(events).toEqual([]);
    });

    it('fails as too-large for files that are each under the limit and over it together, before any model or file', async () => {
      const half = SHEET_LIMITS.fileBytes / 2;
      const paths = [join(dir, 'half-1.pdf'), join(dir, 'half-2.pdf')];
      for (const path of paths) {
        const handle = await open(path, 'w');
        await handle.truncate(half + 1);
        await handle.close();
      }
      const { parts, events, blobs } = fakeParts();
      expect(await reasonOf(sheetEngine('/models', parts)(paths.map(stored), () => {}, never))).toBe('too-large');
      expect(events).toEqual([]);
      expect(blobs).toEqual([]);
    });

    it('goes by the size on disk, not by the size recorded in the store', async () => {
      const path = join(dir, 'huge-1.pdf');
      const handle = await open(path, 'w');
      await handle.truncate(SHEET_LIMITS.fileBytes);
      await handle.close();
      const { parts, events } = fakeParts();
      const files = [{ ...stored(path), bytes: 1 }, first];
      expect(await reasonOf(sheetEngine('/models', parts)(files, () => {}, never))).toBe('too-large');
      expect(events).toEqual([]);
    });

    it('reads files that add up to exactly the limit', async () => {
      const half = SHEET_LIMITS.fileBytes / 2;
      const paths = [join(dir, 'exact-1.pdf'), join(dir, 'exact-2.pdf')];
      for (const path of paths) {
        const handle = await open(path, 'w');
        await handle.truncate(half);
        await handle.close();
      }
      const { parts, blobs } = fakeParts();
      await sheetEngine('/models', parts)(paths.map(stored), () => {}, never);
      expect(blobs[0].map((blob) => blob.size)).toEqual([half, half]);
    });

    it('reads as many files as the limit allows', async () => {
      const { parts, blobs } = fakeParts();
      const files = Array.from({ length: SHEET_LIMITS.files }, () => first);
      await sheetEngine('/models', parts)(files, () => {}, never);
      expect(blobs[0]).toHaveLength(SHEET_LIMITS.files);
    });

    it('fails as too-large for a file over the limit, before any model is asked for', async () => {
      const path = join(dir, 'huge.pdf');
      const handle = await open(path, 'w');
      // A sparse file: it takes no room on disk.
      await handle.truncate(SHEET_LIMITS.fileBytes + 1);
      await handle.close();
      const { parts, events } = fakeParts();
      expect(await reasonOf(sheetEngine('/models', parts)([first, stored(path)], () => {}, never))).toBe('too-large');
      expect(events).toEqual([]);
    });

    it('reads a file of exactly the limit', async () => {
      const path = join(dir, 'exact.pdf');
      const handle = await open(path, 'w');
      await handle.truncate(SHEET_LIMITS.fileBytes);
      await handle.close();
      const { parts, blobs } = fakeParts();
      await sheetEngine('/models', parts)([stored(path)], () => {}, never);
      expect(blobs[0][0].size).toBe(SHEET_LIMITS.fileBytes);
    });
  });

  describe('music that is too long', () => {
    it('stops reading as soon as the quarters are over the limit and pages remain, with too-long', async () => {
      let stopped: unknown;
      const { parts, events } = fakeParts({
        read: (_blobs, signal, progress) =>
          new Promise((_, reject) => {
            signal?.addEventListener('abort', () => {
              stopped = signal.reason;
              reject(signal.reason);
            });
            progress({ step: 'pages', done: 1, total: 4, quarters: MOST_QUARTERS });
            expect(signal?.aborted).toBe(false);
            progress({ step: 'pages', done: 2, total: 4, quarters: MOST_QUARTERS + 1 });
          }),
      });
      expect(await reasonOf(sheetEngine('/models', parts)([first], () => {}, never))).toBe('too-long');
      expect(stopped).toBeInstanceOf(EngineError);
      expect(events.filter((e) => e.startsWith('close'))).toEqual(['close reader', 'close words']);
    });

    it('lets the last page be read, because nothing is saved by stopping', async () => {
      const { parts } = fakeParts({
        read: async (_blobs, signal, progress) => {
          progress({ step: 'pages', done: 3, total: 3, quarters: MOST_QUARTERS * 2 });
          expect(signal?.aborted).toBe(false);
          return result();
        },
      });
      await expect(sheetEngine('/models', parts)([first], () => {}, never)).resolves.toMatchObject({ kind: 'sheet' });
    });
  });

  describe('telemetry', () => {
    it('does not start without ORT_DISABLE_TELEMETRY=1, and does nothing before that check', async () => {
      vi.stubEnv('ORT_DISABLE_TELEMETRY', '');
      const { parts, events } = fakeParts();
      const error = await sheetEngine('/models', parts)([first], () => {}, never).catch((e: unknown) => e);
      expect(error).toMatchObject({ reason: 'failed', message: expect.stringContaining('telemetry') });
      expect(events).toEqual([]);
    });

    it('runs once the main thread has switched it off', async () => {
      vi.stubEnv('ORT_DISABLE_TELEMETRY', '');
      switchOffTelemetry();
      const { parts } = fakeParts();
      await expect(sheetEngine('/models', parts)([first], () => {}, never)).resolves.toMatchObject({ kind: 'sheet' });
    });
  });

  describe('closing', () => {
    it('closes the reader and the reader of words once after success', async () => {
      const { parts, events } = fakeParts();
      await sheetEngine('/models', parts)([first], () => {}, never);
      expect(events.filter((e) => e.startsWith('close'))).toEqual(['close reader', 'close words']);
    });

    it('closes both when a close fails, and does not hide the error of the job', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { parts, events } = fakeParts({
        read: async () => {
          throw new ReadError('no-music', 'No music.');
        },
        closeReader: () => {
          throw new Error('The thread could not be ended.');
        },
        closeStrips: async () => {
          throw new Error('The other thread could not be ended.');
        },
      });
      expect(await reasonOf(sheetEngine('/models', parts)([first], () => {}, never))).toBe('no-music');
      expect(events.filter((e) => e.startsWith('close'))).toEqual(['close reader', 'close words']);
      expect(warn).toHaveBeenCalledTimes(2);
    });

    it('does not fail a job that succeeded because a close failed', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { parts, events } = fakeParts({
        closeReader: () => {
          throw new Error('The thread could not be ended.');
        },
      });
      await expect(sheetEngine('/models', parts)([first], () => {}, never)).resolves.toMatchObject({ kind: 'sheet' });
      expect(events).toContain('close words');
    });

    it('closes both when the words fail to be read for a reason that is not an abort, and the job goes on', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const strip = { top: 0, height: 0.1, width: 4, data: new Uint8ClampedArray(16) };
      const { parts, events } = fakeParts({
        read: async () => result({ layout: [{ file: 1, page: 1, lines: [], text: [], strips: [strip] }] as never }),
        words: async () => {
          throw new Error('Tesseract failed.');
        },
      });
      await expect(sheetEngine('/models', parts)([first], () => {}, never)).resolves.toMatchObject({ kind: 'sheet' });
      expect(events.filter((e) => e.startsWith('close'))).toEqual(['close reader', 'close words']);
    });
  });

  describe('stopping', () => {
    const reason = new Error('Stopped from outside.');

    it('rejects with the reason of a signal that is already aborted, before any model', async () => {
      const { parts, events } = fakeParts();
      const stopped = AbortSignal.abort(reason);
      expect(await sheetEngine('/models', parts)([first], () => {}, stopped).catch((e: unknown) => e)).toBe(reason);
      expect(events).toEqual([]);
    });

    it('stops between the models and the reader', async () => {
      const controller = new AbortController();
      const { parts, events } = fakeParts();
      const inner = parts.modelPath;
      parts.modelPath = async (...args) => {
        const path = await inner(...args);
        controller.abort(reason);
        return path;
      };
      expect(await sheetEngine('/models', parts)([first], () => {}, controller.signal).catch((e) => e)).toBe(reason);
      expect(events).not.toContain('createReader');
      expect(events).toContain('close words');
    });

    it('passes the stop to the reader, and rejects with the reason of the signal', async () => {
      const controller = new AbortController();
      const { parts, events } = fakeParts({
        read: (_blobs, signal) =>
          new Promise((_, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('The read was stopped')));
            controller.abort(reason);
          }),
      });
      expect(await sheetEngine('/models', parts)([first], () => {}, controller.signal).catch((e) => e)).toBe(reason);
      expect(events.filter((e) => e.startsWith('close'))).toEqual(['close reader', 'close words']);
    });

    it('stops between reading the music and reading the words', async () => {
      const controller = new AbortController();
      const { parts, events } = fakeParts({
        read: async () => {
          controller.abort(reason);
          return result();
        },
      });
      expect(await sheetEngine('/models', parts)([first], () => {}, controller.signal).catch((e) => e)).toBe(reason);
      expect(events).not.toContain('read words');
      expect(events.filter((e) => e.startsWith('close'))).toEqual(['close reader', 'close words']);
    });

    it('removes the abort handler from the signal once the reading is over', async () => {
      const controller = new AbortController();
      let given: AbortSignal | undefined;
      const { parts } = fakeParts({
        read: async (_blobs, signal) => {
          given = signal;
          return result();
        },
      });
      await sheetEngine('/models', parts)([first], () => {}, controller.signal);
      controller.abort(reason);
      expect(given?.aborted).toBe(false);
    });
  });
});
