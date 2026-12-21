import { once } from 'node:events';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Worker as Thread } from 'node:worker_threads';
import type { ReadStrips, Word } from '@claudiamatosa/fortissimo-core/sheet/recognise';
import type { Strip } from '@claudiamatosa/fortissimo-core/sheet/types';
import { createCanvas, ImageData } from '@napi-rs/canvas';
import { createWorker, OEM, type RecognizeResult, type Worker } from 'tesseract.js';

/** A strip with more pixels than this is not read: a page at 600 DPI has about 35 million, at 4 bytes each. */
const MOST_PIXELS = 64_000_000;

/** The English data that the app of the browser uses (the "best" model, as integers), from the pinned package. */
const LANG_PATH = join(
  dirname(createRequire(import.meta.url).resolve('@tesseract.js-data/eng/package.json')),
  '4.0.0_best_int',
);

/** The words of one strip, with their boxes in its pixels, as the app of the browser maps them. */
const wordsOf = ({ data }: RecognizeResult): Word[] =>
  (data.blocks ?? []).flatMap((block) =>
    block.paragraphs.flatMap((paragraph) =>
      paragraph.lines.flatMap((line) =>
        line.words.map(({ text, confidence, bbox }) => ({
          text,
          left: bbox.x0,
          top: bbox.y0,
          width: bbox.x1 - bbox.x0,
          height: bbox.y1 - bbox.y0,
          confidence,
        })),
      ),
    ),
  );

/** The strip as a PNG, or nothing when its size or its pixels can't be right, as for a strip made from a bad upload. */
async function pngOf({ width, height, data }: Strip): Promise<Buffer | undefined> {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return undefined;
  if (width * height > MOST_PIXELS || data.length < width * height * 4) return undefined;
  const canvas = createCanvas(width, height);
  const pixels = new Uint8ClampedArray(data.buffer as ArrayBuffer, data.byteOffset, width * height * 4);
  canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
  return canvas.encode('png');
}

/**
 * Reads the words of the strips of scanned pages with Tesseract.js, as the app of the browser does, so that the same
 * page gives the same headings. Tesseract starts a thread of its own on the first read of a strip, and `close` ends it.
 * The WebAssembly and the English data are read from `node_modules`, so that nothing is downloaded. A strip that
 * can't be read has no words. One read at a time.
 */
export function createStripReader(): { read: ReadStrips; close(): Promise<void> } {
  let starting: Promise<Worker> | undefined;
  let closed = false;

  const start = (): Promise<Worker> => {
    const worker = createWorker('eng', OEM.LSTM_ONLY, {
      langPath: LANG_PATH,
      cacheMethod: 'none',
      // A failed job rejects its own promise; without this, Tesseract would also throw in this thread.
      errorHandler: () => {},
    });
    // The next read tries again.
    worker.catch(() => {
      if (starting === worker) starting = undefined;
    });
    return worker;
  };

  /** Ends the thread of Tesseract, and waits until it has ended. */
  const end = async (): Promise<void> => {
    const pending = starting;
    starting = undefined;
    const worker = await pending?.catch(() => undefined);
    if (!worker) return;
    // The typings of Tesseract.js leave out the thread, which it keeps in `worker`.
    const thread = (worker as unknown as { worker: Thread }).worker;
    const exited = once(thread, 'exit');
    await worker.terminate().catch(() => {});
    await exited;
  };

  const read: ReadStrips = async (strips, signal) => {
    signal.throwIfAborted();
    if (closed) throw new Error('The reader is closed.');
    if (!strips.length) return [];
    let stop: () => void = () => {};
    const stopped = new Promise<never>((_, reject) => {
      stop = () => reject(signal.reason);
    });
    stopped.catch(() => {});
    signal.addEventListener('abort', stop, { once: true });
    try {
      starting ??= start();
      const worker = await Promise.race([starting, stopped]);
      const words: Word[][] = [];
      for (const strip of strips) {
        signal.throwIfAborted();
        const png = await pngOf(strip);
        if (!png) {
          words.push([]);
          continue;
        }
        words.push(wordsOf(await Promise.race([worker.recognize(png, {}, { blocks: true }), stopped])));
      }
      return words;
    } catch (error) {
      if (signal.aborted) await end();
      throw error;
    } finally {
      signal.removeEventListener('abort', stop);
    }
  };

  return {
    read,
    async close() {
      closed = true;
      await end();
    },
  };
}
