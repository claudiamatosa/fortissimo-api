import { createHash } from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Worker as Thread } from 'node:worker_threads';
import type { ReadStrips, Word } from '@claudiamatosa/fortissimo-core/sheet/recognise';
import type { Strip } from '@claudiamatosa/fortissimo-core/sheet/types';
import { createCanvas, ImageData } from '@napi-rs/canvas';
import { createWorker, OEM, type RecognizeResult, type Worker } from 'tesseract.js';

/**
 * A strip with more pixels than this is not read. homr-web makes strips at most 2,000 pixels wide, and a strip is a
 * band of a page, which is at most about 1.5 times as tall as it is wide: 2,000 x 3,000 = 6,000,000 pixels.
 */
const MOST_PIXELS = 6_000_000;

/** The time that Tesseract.js has to start, which is loading the WebAssembly and the English data. */
const START_LIMIT_MS = 30_000;

/** The English data that the app of the browser uses (the "best" model, as integers), from the pinned package. */
const LANG_PATH = join(
  dirname(createRequire(import.meta.url).resolve('@tesseract.js-data/eng/package.json')),
  '4.0.0_best_int',
);

/** `4.0.0_best_int/eng.traineddata.gz` of @tesseract.js-data/eng 1.0.0. Tesseract.js hangs or fails on any other file. */
const ENGLISH = { bytes: 2_952_873, sha256: '45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91' };

/** The words of one strip, with the boxes in the pixels of the strip, as the app of the browser maps them. */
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

/** The strip as a PNG, or nothing when the size or the pixels can't be right, as for a strip made from a bad upload. */
async function pngOf({ width, height, data }: Strip): Promise<Buffer | undefined> {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return undefined;
  if (width * height > MOST_PIXELS || data.length < width * height * 4) return undefined;
  const canvas = createCanvas(width, height);
  const pixels = new Uint8ClampedArray(data.buffer as ArrayBuffer, data.byteOffset, width * height * 4);
  canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
  return canvas.encode('png');
}

/** Rejects unless the English data in the folder is the pinned file, before Tesseract.js reads it. */
async function checkEnglish(langPath: string): Promise<void> {
  const file = join(langPath, 'eng.traineddata.gz');
  const size = await stat(file).then(
    (info) => info.size,
    () => undefined,
  );
  if (size === undefined) throw new Error('The English data for reading words is missing.');
  if (size !== ENGLISH.bytes) throw new Error('The English data for reading words has the wrong size.');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  if (hash.digest('hex') !== ENGLISH.sha256)
    throw new Error('The English data for reading words has the wrong fingerprint.');
}

/** One start of Tesseract.js: the thread as soon as there is one, and whether the start was ended before it was ready. */
interface Session {
  thread?: Thread;
  ended: boolean;
  worker: Promise<Worker>;
}

export interface StripReaderOptions {
  /** The folder with the English data. For tests. */
  langPath?: string;
  /** How long Tesseract.js may take to start. For tests. */
  startLimitMs?: number;
}

/**
 * Reads the words of the strips of scanned pages with Tesseract.js, as the app of the browser does, so that the same
 * page gives the same headings. Tesseract.js runs in a worker thread that starts on the first read of a strip, and
 * `close` ends it. The WebAssembly and the English data are read from `node_modules`, so that nothing is downloaded.
 * A strip that can't be read has no words. A second read while one runs is refused.
 */
export function createStripReader({ langPath = LANG_PATH, startLimitMs = START_LIMIT_MS }: StripReaderOptions = {}): {
  read: ReadStrips;
  close(): Promise<void>;
} {
  let session: Session | undefined;
  let closed = false;
  let reading = false;

  /** Ends the thread, if there is one, without waiting for a start that is not ready. */
  const end = async (target: Session | undefined): Promise<void> => {
    if (!target) return;
    target.ended = true;
    if (session === target) session = undefined;
    await target.thread?.terminate().catch(() => {});
  };

  const start = (): Session => {
    const current: Session = { ended: false, worker: Promise.resolve(undefined as never) };
    current.worker = (async () => {
      await checkEnglish(langPath);
      if (current.ended) throw new Error('The reader is closed.');
      // The thread is published on the channel while the first lines of createWorker run, before createWorker returns.
      const found = ({ worker }: { worker: Thread }) => {
        current.thread ??= worker;
      };
      subscribe('worker_threads', found as never);
      try {
        return await createWorker('eng', OEM.LSTM_ONLY, {
          langPath,
          cacheMethod: 'none',
          // A failed job rejects the promise of that job; without this, Tesseract.js also throws in the main thread.
          errorHandler: () => {},
        });
      } finally {
        unsubscribe('worker_threads', found as never);
      }
    })();
    // A start that fails leaves nothing behind, and the next read starts again.
    current.worker.catch(() => end(current));
    return current;
  };

  const read: ReadStrips = async (strips, signal) => {
    signal.throwIfAborted();
    if (closed) throw new Error('The reader is closed.');
    if (reading) throw new Error('The reader is busy.');
    if (!strips.length) return [];
    reading = true;
    let stop: () => void = () => {};
    const stopped = new Promise<never>((_, reject) => {
      stop = () => reject(signal.reason);
    });
    stopped.catch(() => {});
    signal.addEventListener('abort', stop, { once: true });
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error('Reading words did not start in time.'));
      }, startLimitMs);
    });
    late.catch(() => {});
    session ??= start();
    const mine = session;
    try {
      const worker = await Promise.race([mine.worker, stopped, late]);
      clearTimeout(timer);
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
      if (signal.aborted || timedOut) await end(mine);
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      reading = false;
    }
  };

  return {
    read,
    async close() {
      closed = true;
      await end(session);
    },
  };
}
