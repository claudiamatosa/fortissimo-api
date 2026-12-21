import { readFile, stat } from 'node:fs/promises';
import { EngineError, type Step } from '@claudiamatosa/fortissimo-core/engine/types';
import { annotateSheet } from '@claudiamatosa/fortissimo-core/sheet/annotate';
import { describeSheet } from '@claudiamatosa/fortissimo-core/sheet/describe';
import { failureOfReadError, MOST_QUARTERS, SHEET_LIMITS } from '@claudiamatosa/fortissimo-core/sheet/limits';
import { wordsOnPages } from '@claudiamatosa/fortissimo-core/sheet/recognise';
import { createReader, MODELS, ReadError } from '@claudiamatosa/homr-web/node';
import { JSDOM } from 'jsdom';
import type { StoredFile } from '../files/fileStore.ts';
import { describeError, SERVER_FAULTS } from '../log.ts';
import { modelPath } from './models.ts';
import { openError as openUploadError } from './serverFault.ts';
import { telemetryIsOff } from './telemetry.ts';
import type { Engines } from './types.ts';
import { createStripReader } from './words.ts';

/** The programs and models the engine runs, which tests replace. */
export interface SheetParts {
  createReader: typeof createReader;
  modelPath: typeof modelPath;
  createStripReader: typeof createStripReader;
}

const REAL_PARTS: SheetParts = { createReader, modelPath, createStripReader };

/** The XML parser that core is given outside a browser. jsdom reports broken XML, which `unreadable` depends on. */
function xmlParser() {
  const { window } = new JSDOM('');
  return {
    parser: {
      parse: (text: string) => new window.DOMParser().parseFromString(text, 'application/xml'),
      serialize: (document: Document) => new window.XMLSerializer().serializeToString(document),
    },
    close: () => window.close(),
  };
}

/** A file that is not there, or is a folder, is `unreadable`; anything else is `failed` (see serverFault.ts). */
const openError = (error: unknown) => openUploadError(error, 'unreadable');

/**
 * Rejects with `too-large` for too many files or for a file over the limit, and with `unreadable` (or `failed`, see
 * `openError`) for a file that can't be measured, before any model is asked for. The sizes are those on disk, which
 * are the bytes that get read. The files are not limited together: the thread of the reader holds one at a time, and
 * `MAX_WAITING_BYTES` limits what the uploads of all jobs hold on disk.
 */
async function checkLimits(files: StoredFile[]): Promise<void> {
  if (files.length > SHEET_LIMITS.files) throw new EngineError('too-large');
  for (const { path } of files) {
    const { size } = await stat(path).catch((error: unknown) => {
      throw openError(error);
    });
    if (size > SHEET_LIMITS.fileBytes) throw new EngineError('too-large');
  }
}

/** The code and the call of a system error that homr-web gives as the cause of a ReadError, if there is one. */
function systemCauseOf(error: ReadError): { code: string; syscall?: string } | undefined {
  const { code, syscall } = (error.cause ?? {}) as { code?: unknown; syscall?: unknown };
  if (typeof code !== 'string') return undefined;
  return { code, ...(typeof syscall === 'string' && { syscall }) };
}

/**
 * The EngineError for an error of the reader. A file that the thread of the reader could not open is a bad upload when
 * it is not there or is a folder (`unreadable`), and a fault of the server for any other system error, such as no
 * permission, too many open files or a pipe (`failed`), with the code and the call as the cause for the log. For a
 * fault of the server the message is a fixed text, because it is logged, and the message of the reader could hold text
 * of a page.
 */
function fromReadError(error: ReadError): EngineError {
  const cause = systemCauseOf(error);
  if (cause) {
    if (cause.code === 'ENOENT' || cause.code === 'EISDIR') return new EngineError('unreadable', error.message);
    const failure = new EngineError('failed', 'A file of an upload could not be opened by the reader of the music.');
    // describeError writes only the code and the call of this error, and only when the code is a word of Node.
    failure.cause = Object.assign(new Error('A system error.'), cause);
    return failure;
  }
  const reason = failureOfReadError(error.kind);
  return new EngineError(
    reason,
    SERVER_FAULTS.includes(reason) ? `The reader of the music ended with the error ${error.kind}.` : error.message,
  );
}

/** A function that runs once, whatever the number of calls. */
const once = <T>(run: () => T): (() => T | undefined) => {
  let done = false;
  return () => {
    if (done) return undefined;
    done = true;
    return run();
  };
};

/** Runs each close, in order. A close that fails is reported and does not stop the others or hide an earlier error. */
async function closeAll(closers: (() => unknown)[]): Promise<void> {
  for (const close of closers) {
    try {
      await close();
    } catch (error) {
      console.warn(`Something could not be closed: ${describeError(error)}`);
    }
  }
}

/**
 * Makes MusicXML from PDFs and pictures of sheet music: homr-web reads the music, Tesseract.js the words above it of
 * scans and pictures. The title, the composer and the movements come from `describeSheet` of core, and
 * `annotateSheet` writes them into the MusicXML. `parts` replaces the reader, the models and the reading of words.
 */
export function sheetEngine(modelsDir: string, parts: Partial<SheetParts> = {}): Engines['sheet'] {
  const use: SheetParts = { ...REAL_PARTS, ...parts };

  return async (files, onUpdate, signal) => {
    const report = (step: Step, fraction: number, pages?: number) =>
      onUpdate({ step, fraction, ...(pages === undefined ? {} : { pages }) });
    // onnxruntime-node, which homr-web loads in a separate thread, sends usage data to Microsoft without this.
    if (!telemetryIsOff()) throw new EngineError('failed', 'The sheet engine does not run with telemetry on.');
    signal.throwIfAborted();
    await checkLimits(files);
    signal.throwIfAborted();

    const strips = use.createStripReader();
    const xml = xmlParser();
    const closeStrips = once(() => strips.close());
    let closeReader = once(() => {});
    try {
      report('readingTools', 0);
      const total = MODELS.reduce((sum, model) => sum + model.bytes, 0);
      const paths = new Map<string, string>();
      let finished = 0;
      for (const model of MODELS) {
        const offset = finished;
        paths.set(
          model.sha256,
          await use.modelPath(
            model,
            modelsDir,
            'reading-download',
            (n) => report('readingTools', (offset + n) / total),
            signal,
          ),
        );
        finished += model.bytes;
      }
      signal.throwIfAborted();
      // Stops the reading for a stop from outside, or once the music is too long.
      const reading = new AbortController();
      const stop = () => reading.abort(signal.reason);
      signal.addEventListener('abort', stop, { once: true });
      const reader = await use
        .createReader({
          loadModel: (model) => readFile(paths.get(model.sha256) as string),
          onProgress: ({ step, done, total: pages, quarters = 0 }) => {
            if (step !== 'pages') return;
            report('pages', pages ? done / pages : 0, pages);
            // After the last page nothing is saved by stopping, and the check at the end gives the precise reason,
            // such as a time signature that was misread.
            if (quarters > MOST_QUARTERS && done < pages) reading.abort(new EngineError('too-long'));
          },
        })
        .catch((error) => {
          signal.removeEventListener('abort', stop);
          throw error instanceof ReadError ? fromReadError(error) : error;
        });
      closeReader = once(() => reader.close());
      report('readingTools', 1);
      signal.throwIfAborted();

      let read: Awaited<ReturnType<typeof reader.read>>;
      try {
        report('pages', 0);
        // The thread of the reader opens each file by path, one after another, so this thread never holds the bytes.
        // The paths are made by the store from generated IDs, never from a client.
        read = await reader.read(
          files.map(({ path }) => path),
          { signal: reading.signal },
        );
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (reading.signal.reason instanceof EngineError) throw reading.signal.reason;
        if (error instanceof ReadError) throw fromReadError(error);
        throw error;
      } finally {
        signal.removeEventListener('abort', stop);
        // Ending the thread gives back the memory of the models before the words are read.
        await closeAll([closeReader]);
      }
      signal.throwIfAborted();

      report('reading', 0);
      const layout = await wordsOnPages(read.layout, strips.read, signal);
      await closeAll([closeStrips]);
      report('reading', 1);
      signal.throwIfAborted();

      report('writing', 0);
      const facts = describeSheet(read.musicXml, layout, xml.parser);
      const musicXml = annotateSheet(read.musicXml, facts, xml.parser);
      report('writing', 1);
      return {
        kind: 'sheet',
        musicXml,
        ...(facts.title && { title: facts.title }),
        ...(facts.composer && { composer: facts.composer }),
        movements: facts.movements,
        hardToRead: read.warnings.some((warning) => warning.kind === 'low-resolution'),
      };
    } finally {
      await closeAll([closeReader, closeStrips, xml.close]);
    }
  };
}
