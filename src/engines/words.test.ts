import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Strip } from '@claudiamatosa/fortissimo-core/sheet/types';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it, vi } from 'vitest';
import { tempDir } from '../test/tempDir.ts';
import { createStripReader } from './words.ts';

const hang = vi.hoisted(() => ({ on: false }));

// While `hang.on` is set, Tesseract.js starts a thread and then never finishes starting, as with a broken install.
vi.mock('tesseract.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('tesseract.js')>();
  const { Worker: Thread } = await import('node:worker_threads');
  return {
    ...real,
    createWorker: (...args: Parameters<typeof real.createWorker>) => {
      if (!hang.on) return real.createWorker(...args);
      new Thread('setInterval(() => {}, 1000)', { eval: true });
      return new Promise(() => {});
    },
  };
});

const run = promisify(execFile);
const HEADING = fileURLToPath(new URL('./fixtures/heading.png', import.meta.url));
const WORDS = fileURLToPath(new URL('./words.ts', import.meta.url));

/** The strip of a scanned page above a line of music, as the sheet engine makes it from the pixels of the page. */
async function headingStrip(): Promise<Strip> {
  const image = await loadImage(readFileSync(HEADING));
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const { width, height, data } = context.getImageData(0, 0, image.width, image.height);
  return { measure: 4, top: 0.05, bottom: 0.1, width, height, data: new Uint8ClampedArray(data) };
}

const blank = (width: number, height: number, bytes = Math.max(0, width * height * 4) || 0): Strip => ({
  measure: 0,
  top: 0,
  bottom: 0.1,
  width,
  height,
  data: new Uint8ClampedArray(bytes).fill(255),
});

/** The worker threads of this process, one of which is the Tesseract.js thread while the reader is open. */
const handles = () => (process.report.getReport() as { workers: unknown[] }).workers.length;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until the Tesseract.js thread has started, so that a signal can stop it while it loads or reads. */
async function started(before: number) {
  for (let i = 0; i < 500 && handles() <= before; i++) await wait(5);
}

/** Waits until no more threads than before are left, as one that has exited is let go a moment later. */
async function settles(before: number) {
  for (let i = 0; i < 50 && handles() > before; i++) await wait(20);
  return handles();
}

describe('createStripReader', () => {
  it('reads "II. Adagio" from the strip of a heading, with boxes inside the strip, and ends the thread on close', async () => {
    const before = handles();
    const { read, close } = createStripReader();
    const strip = await headingStrip();
    const [words] = await read([strip], new AbortController().signal);
    expect(handles()).toBeGreaterThan(before);
    await close();

    expect(words.map((word) => word.text).join(' ')).toBe('II. Adagio');
    for (const word of words) {
      expect(word.confidence).toBeGreaterThan(60);
      expect(word.left).toBeGreaterThanOrEqual(0);
      expect(word.top).toBeGreaterThanOrEqual(0);
      expect(word.left + word.width).toBeLessThanOrEqual(strip.width);
      expect(word.top + word.height).toBeLessThanOrEqual(strip.height);
    }
    expect(await settles(before)).toBe(before);
  });

  it('reads the strips of one call in order, and the next call with the same thread', async () => {
    const { read, close } = createStripReader();
    const heading = await headingStrip();
    const signal = new AbortController().signal;
    const first = await read([blank(200, 80), heading], signal);
    const second = await read([heading], signal);
    await close();

    expect(first[0]).toEqual([]);
    expect(first[1].map((word) => word.text).join(' ')).toBe('II. Adagio');
    expect(second[0].map((word) => word.text)).toEqual(first[1].map((word) => word.text));
  });

  it('gives no words for a strip that has no size, too few pixels or too many, and carries on with the next', async () => {
    const { read, close } = createStripReader();
    const strips = [
      blank(0, 50),
      blank(50, 0),
      blank(-5, 10),
      blank(2.5, 10),
      blank(Number.NaN, 10),
      blank(100, 50, 100 * 50 * 4 - 1),
      blank(100, 50, 0),
      blank(100_000, 100_000, 4),
      blank(2000, 3001),
      await headingStrip(),
    ];
    const words = await read(strips, new AbortController().signal);
    await close();

    expect(words).toHaveLength(strips.length);
    expect(words.slice(0, -1)).toEqual(strips.slice(0, -1).map(() => []));
    expect(
      words
        .at(-1)
        ?.map((word) => word.text)
        .join(' '),
    ).toBe('II. Adagio');
  });

  it('reads a strip that has more bytes than pixels, and one with bytes that are a view into a larger buffer', async () => {
    const { read, close } = createStripReader();
    const heading = await headingStrip();
    const padded = new Uint8ClampedArray(heading.data.length + 8);
    padded.set(heading.data, 4);
    const shifted = { ...heading, data: padded.subarray(4) };
    const [words] = await read([shifted], new AbortController().signal);
    await close();

    expect(words.map((word) => word.text).join(' ')).toBe('II. Adagio');
  });

  it('gives no words for no strips, starts nothing, and closes without a read', async () => {
    const before = handles();
    const { read, close } = createStripReader();

    expect(await read([], new AbortController().signal)).toEqual([]);
    expect(handles()).toBe(before);
    await close();
    await close();
    expect(handles()).toBe(before);
  });

  it('rejects at once with the reason of a signal that is aborted already, and starts nothing', async () => {
    const before = handles();
    const { read, close } = createStripReader();
    const reason = new Error('Stopped');

    await expect(read([await headingStrip()], AbortSignal.abort(reason))).rejects.toBe(reason);
    expect(handles()).toBe(before);
    await close();
  });

  it('rejects with the reason of the signal when it is aborted while reading, and ends the thread', async () => {
    const before = handles();
    const { read, close } = createStripReader();
    const controller = new AbortController();
    const reason = new Error('Stopped');
    const strip = await headingStrip();

    const reading = read(
      Array.from({ length: 20 }, () => strip),
      controller.signal,
    );
    // The WebAssembly and the English data are loading now.
    await started(before);
    controller.abort(reason);
    await expect(reading).rejects.toBe(reason);

    expect(await settles(before)).toBe(before);
    await close();
  });

  it('ends the thread when the signal is aborted between two strips', async () => {
    const before = handles();
    const { read, close } = createStripReader();
    const controller = new AbortController();
    const reason = new Error('Stopped');
    const strip = await headingStrip();
    const reading = read(
      Array.from({ length: 400 }, () => strip),
      controller.signal,
    );
    await started(before);
    // Loading takes longer than this, and then a few of the strips are read before the signal is aborted.
    await wait(1500);
    controller.abort(reason);

    await expect(reading).rejects.toBe(reason);
    expect(await settles(before)).toBe(before);
    await close();
  });

  it('rejects a read after close, and starts nothing', async () => {
    const before = handles();
    const { read, close } = createStripReader();
    await close();

    await expect(read([await headingStrip()], new AbortController().signal)).rejects.toThrow('closed');
    expect(handles()).toBe(before);
  });

  it('loads the WebAssembly and the English data from node_modules, with every network path failing', async () => {
    // A separate process, since the worker thread has separate globals, and `--import` runs in it too.
    const block = `
      import http from 'node:http';
      import https from 'node:https';
      import net from 'node:net';
      const refuse = () => { throw new Error('The network was used.'); };
      globalThis.fetch = refuse;
      http.request = http.get = https.request = https.get = refuse;
      net.Socket.prototype.connect = refuse;
    `;
    const script = `(async () => {
      const { readFileSync } = require('node:fs');
      const { createCanvas, loadImage } = require('@napi-rs/canvas');
      const { createStripReader } = await import(${JSON.stringify(WORDS)});
      const image = await loadImage(readFileSync(${JSON.stringify(HEADING)}));
      const canvas = createCanvas(image.width, image.height);
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const { width, height, data } = context.getImageData(0, 0, image.width, image.height);
      const { read, close } = createStripReader();
      const [words] = await read([{ measure: 0, top: 0, bottom: 0.1, width, height, data }], new AbortController().signal);
      await close();
      console.log(JSON.stringify(words.map((word) => word.text)));
    })()`;
    const { stdout } = await run(
      process.execPath,
      ['--import', `data:text/javascript,${encodeURIComponent(block)}`, '-e', script],
      { cwd: fileURLToPath(new URL('../..', import.meta.url)), timeout: 25_000 },
    );

    expect(JSON.parse(stdout)).toEqual(['II.', 'Adagio']);
  });

  it('rejects a second read while one runs, and reads on afterwards', async () => {
    const { read, close } = createStripReader();
    const strip = await headingStrip();
    const signal = new AbortController().signal;

    const first = read([strip], signal);
    await expect(read([strip], signal)).rejects.toThrow('busy');
    expect((await first)[0]).not.toEqual([]);
    expect((await read([strip], signal))[0]).not.toEqual([]);
    await close();
  });

  describe('with English data that is not the pinned file', () => {
    it('rejects for a folder without the file, before Tesseract starts', async () => {
      const before = handles();
      const dir = await tempDir('words-');
      const { read, close } = createStripReader({ langPath: dir });

      await expect(read([await headingStrip()], new AbortController().signal)).rejects.toThrow('missing');
      expect(handles()).toBe(before);
      await close();
      await rm(dir, { recursive: true, force: true });
    });

    it('rejects for a file of another size or another content, and the process carries on', async () => {
      const before = handles();
      const dir = await tempDir('words-');
      const { read, close } = createStripReader({ langPath: dir });
      const strip = await headingStrip();
      const signal = new AbortController().signal;

      await writeFile(`${dir}/eng.traineddata.gz`, Buffer.from('not data'));
      await expect(read([strip], signal)).rejects.toThrow('wrong size');
      await writeFile(`${dir}/eng.traineddata.gz`, Buffer.alloc(2_952_873, 1));
      await expect(read([strip], signal)).rejects.toThrow('wrong fingerprint');
      await wait(300);
      expect(handles()).toBe(before);
      await close();
      await rm(dir, { recursive: true, force: true });
    });
  });

  describe('when Tesseract starts a thread and never finishes starting', () => {
    const hanging = async (run: () => Promise<void>) => {
      hang.on = true;
      try {
        await run();
      } finally {
        hang.on = false;
      }
    };

    it('rejects when the start takes longer than the limit, and ends the thread', () =>
      hanging(async () => {
        const before = handles();
        const { read, close } = createStripReader({ startLimitMs: 300 });

        await expect(read([await headingStrip()], new AbortController().signal)).rejects.toThrow('did not start');
        expect(await settles(before)).toBe(before);
        await close();
      }));

    it('rejects with the reason of the signal when it is aborted during the start, and ends the thread', () =>
      hanging(async () => {
        const before = handles();
        const { read, close } = createStripReader();
        const controller = new AbortController();
        const reason = new Error('Stopped');

        const reading = read([await headingStrip()], controller.signal);
        await started(before);
        controller.abort(reason);

        await expect(reading).rejects.toBe(reason);
        expect(await settles(before)).toBe(before);
        await close();
      }));

    it('closes without waiting for the start, and ends the thread', () =>
      hanging(async () => {
        const before = handles();
        const { read, close } = createStripReader({ startLimitMs: 500 });

        const reading = read([await headingStrip()], new AbortController().signal);
        const rejected = expect(reading).rejects.toThrow();
        await started(before);
        await close();

        expect(await settles(before)).toBe(before);
        await rejected;
      }));
  });
});
