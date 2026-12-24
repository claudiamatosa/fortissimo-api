import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { SHEET_STEPS } from '@claudiamatosa/fortissimo-core/engine/types';
import { describe, expect, it, vi } from 'vitest';
import { readConfig } from '../../src/config.ts';
import type { EngineUpdate } from '../../src/engines/types.ts';
import type { StoredFile } from '../../src/files/fileStore.ts';
import { runInThread } from '../../src/jobs/runInThread.ts';
import type { SheetResult } from '../../src/jobs/types.ts';

const folder = process.env.REAL_FILES;
const modelsDir = resolve(readConfig(process.env).modelsDir);
const MiB = 1024 * 1024;

/**
 * What each saved reading of core (`src/sheet/readings` of fortissimo-core) must give, as `readings.test.ts` of core
 * checks, and the files the reading came from, in `<REAL_FILES>/sheet-music`: a PDF named after the reading, or a folder
 * with that name that holds pictures of the pages.
 * The pictures are read with Tesseract.js, which has no "ä": "Händel" is read as "Hindel" and left out.
 */
const PIECES = [
  ['eccles-sonata', 'Sonata', 'Henri Eccles', ['Grave', 'Courante', 'Adagio', 'Vivace']],
  [
    'handel-hwv361',
    'Sonata for Violin and Piano HWV 361',
    'Georg Friedrich Händel',
    ['Andante', 'Allegro', 'Adagio', 'Allegro'],
  ],
  [
    'mozart-k379',
    'Sonate for Violin and Piano K 379',
    'Wolfgang Amadeus Mozart',
    ['Adagio', 'Allegro', 'Tema. Andantino cantabile.'],
  ],
  ['rieding-op35-score', 'Concert in H moll', 'Oskar Rieding', ['Allegro moderato', 'Andante', 'Allegro moderato.']],
  [
    'rieding-op35-imslp-part',
    'Concerto in B Minor',
    'Otto Rieding',
    ['I. Allegro moderato', 'II. Andante', 'III. Allegro moderato'],
  ],
  ['eccles-sonata-scan', 'Sonata', 'Henri Eccles', ['Grave', 'Courante', 'Adagio', 'Vivace']],
  [
    'handel-hwv361-scan',
    'Sonata for Violin and Piano HWV 361',
    'Georg Friedrich',
    ['Andante', 'Allegro', 'Adagio', 'Allegro'],
  ],
  [
    'mozart-k379-scan',
    'Sonate for Violin and Piano K 379',
    'Wolfgang Amadeus Mozart',
    ['Adagio', 'Allegro', 'Tema. Andantino cantabile.'],
  ],
] as const;

/** Each thread shows as a message port among the active resources. */
const threads = () => process.getActiveResourcesInfo().filter((name) => name === 'MessagePort').length;

function children(): string[] {
  try {
    return execFileSync('pgrep', ['-P', String(process.pid)], { encoding: 'utf8' })
      .trim()
      .split('\n');
  } catch {
    return [];
  }
}

/** The memory of this process after a collection, in MiB. */
function memory(): number {
  (globalThis as { gc?: () => void }).gc?.();
  return Math.round(process.memoryUsage().rss / MiB);
}

const stored = (path: string): StoredFile => ({ id: path, name: path, bytes: statSync(path).size, path });

/** The files of a piece: the PDF named after it, or the pictures in the folder named after it, in page order. None if absent. */
function filesOf(name: string): StoredFile[] {
  if (!folder) return [];
  const root = join(folder, 'sheet-music');
  if (existsSync(join(root, `${name}.pdf`))) return [stored(join(root, `${name}.pdf`))];
  if (!existsSync(join(root, name))) return [];
  const pages = readdirSync(join(root, name)).filter((file) => /^page-\d+\.png$/.test(file));
  return pages
    .sort((a, b) => Number.parseInt(a.slice(5), 10) - Number.parseInt(b.slice(5), 10))
    .map((file) => stored(join(root, name, file)));
}

interface Measured {
  result: SheetResult;
  reached: Map<string, number>;
  ended: number;
  peak: number;
  after: number;
}

/** Runs one job as the server does, and prints the seconds of each step and the memory. */
async function runJob(label: string, files: StoredFile[]): Promise<Measured> {
  const started = performance.now();
  const reached = new Map<string, number>();
  let peak = 0;
  const watch = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss / MiB);
  }, 100);
  const onUpdate = (update: EngineUpdate) => {
    if (!reached.has(update.step)) reached.set(update.step, (performance.now() - started) / 1000);
  };
  const result = await runInThread('real', modelsDir)(
    { kind: 'sheet', files },
    onUpdate,
    new AbortController().signal,
  ).finally(() => clearInterval(watch));
  const ended = (performance.now() - started) / 1000;
  const after = memory();
  const marks = SHEET_STEPS.map((step) => [step, reached.get(step) ?? ended] as const);
  const seconds = marks.map(([step, at], i) => `${step} ${((marks[i + 1]?.[1] ?? ended) - at).toFixed(1)} s`);
  console.log(
    `${label}: ${seconds.join(', ')}; ${ended.toFixed(1)} s in all; peak ${Math.round(peak)} MiB, ${after} MiB after`,
  );
  if (result.kind !== 'sheet') throw new Error('Expected a sheet result.');
  return { result, reached, ended, peak, after };
}

/** A line of the log of the server: the time, then the entry (src/log.ts). */
const LOG_LINE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /;

/**
 * Everything written to standard output and standard error of this process while \`run\` runs, and to the console of
 * this thread. A thread writes through the streams of the main thread: Node pipes \`process.stdout\` and
 * \`process.stderr\` of a thread into those of the main thread, which calls \`write\` on them.
 */
async function written(run: () => Promise<unknown>): Promise<string[]> {
  const chunks: string[] = [];
  const record = (...args: unknown[]) => {
    chunks.push(args.map((arg) => (arg instanceof Uint8Array ? Buffer.from(arg).toString() : String(arg))).join(' '));
    return true;
  };
  const spies = [
    ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(record),
    ),
    vi.spyOn(process.stdout, 'write').mockImplementation(record),
    vi.spyOn(process.stderr, 'write').mockImplementation(record),
  ];
  try {
    await run();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return chunks
    .join('')
    .split('\n')
    .filter((line) => line !== '');
}

/** What is left of a job that has ended. */
function expectNothingRunning(before: number) {
  expect(threads()).toBe(before);
  expect(children()).toEqual([]);
}

describe.skipIf(!folder)('the sheet engine on the files in REAL_FILES', () => {
  const withFiles = PIECES.filter(
    ([name]) => folder && existsSync(join(folder, 'readings', `${name}.json`)) && filesOf(name).length > 0,
  );

  it.each(withFiles)(
    'reads %s as in the saved reading, with the steps in order, and leaves nothing running',
    async (name, title, composer, movements) => {
      const before = threads();
      const { result, reached } = await runJob(name, filesOf(name));
      expect([...reached.keys()]).toEqual([...SHEET_STEPS]);
      expect(result.title).toBe(title);
      expect(result.composer).toBe(composer);
      expect(result.movements.map((movement) => movement.title)).toEqual(movements);
      expectNothingRunning(before);
    },
  );

  const hasTwoPages = filesOf('two-pages').length > 0;

  // The cases below are skipped for a file that is missing, so this is what fails when nothing at all is read.
  it('has readings and sheet music to read', () => {
    const missing = [
      ...PIECES.map(([name]) => name).filter((name) => !withFiles.some(([found]) => found === name)),
      ...(hasTwoPages ? [] : ['two-pages.pdf']),
      ...(filesOf('two-pages-pictures').length ? [] : ['two-pages-pictures/page-1.png and page-2.png']),
    ];
    expect(
      withFiles.length > 0 && hasTwoPages && filesOf('two-pages-pictures').length > 0,
      `Nothing would be read: missing or without a reading in ${folder}: ${missing.join(', ')}`,
    ).toBe(true);
  });

  it.skipIf(!hasTwoPages && !filesOf('two-pages-pictures').length)(
    'reads the two pages of the app as 48 measures and 169 notes, as a PDF and as two pictures, where the files are',
    async () => {
      const before = threads();
      for (const files of [filesOf('two-pages'), filesOf('two-pages-pictures')].filter((found) => found.length)) {
        const { result, reached } = await runJob(
          `two pages (${files.length} file${files.length === 1 ? '' : 's'})`,
          files,
        );
        expect([...reached.keys()]).toEqual([...SHEET_STEPS]);
        expect(result.musicXml.match(/<measure[ >]/g)).toHaveLength(48);
        expect(result.musicXml.match(/<note[ >]/g)).toHaveLength(169);
        expectNothingRunning(before);
      }
    },
  );

  it.skipIf(!hasTwoPages)('keeps the memory of three jobs one after the other from growing', async () => {
    const rssAfter: number[] = [];
    for (let job = 1; job <= 3; job++)
      rssAfter.push((await runJob(`two pages, job ${job}`, filesOf('two-pages'))).after);
    expect(rssAfter[1]).toBeLessThanOrEqual(rssAfter[0] + 150);
    expect(rssAfter[2]).toBeLessThanOrEqual(rssAfter[0] + 150);
  });

  describe('the output of a job', () => {
    /** The two pages with a wrong offset of the cross-reference table: PDF.js still opens the file, and prints a warning by default. */
    const misplacedTable = async () => {
      const text = readFileSync(filesOf('two-pages')[0].path).toString('latin1');
      const changed = text.replace('startxref\n40596', 'startxref\n40000');
      if (changed === text) throw new Error('The fixture changed: the offset of the table was not found.');
      await mkdir(join(folder ?? '.', 'odd'), { recursive: true });
      const path = join(folder ?? '.', 'odd', 'misplaced-table.pdf');
      await writeFile(path, Buffer.from(changed, 'latin1'));
      return path;
    };

    it('catches what a thread writes, which the test below depends on', async () => {
      const lines = await written(
        () =>
          new Promise((resolve) => {
            const thread = new Worker("process.stdout.write('out\\n'); process.stderr.write('err\\n');", {
              eval: true,
            });
            thread.once('exit', resolve);
          }),
      );
      expect(lines).toEqual(expect.arrayContaining(['out', 'err']));
    });

    it.each([
      ['a PDF that makes PDF.js print a warning', async () => (hasTwoPages ? [stored(await misplacedTable())] : [])],
      ['the pictures of a scan, which Tesseract.js reads', async () => filesOf('eccles-sonata-scan')],
    ])('writes nothing but log lines of the server for %s', async (_name, files) => {
      const given = await files();
      if (given.length === 0) return;
      let result: unknown;
      const lines = await written(async () => {
        result = await runInThread('real', modelsDir)(
          { kind: 'sheet', files: given },
          () => {},
          new AbortController().signal,
        );
      });
      expect(result).toMatchObject({ kind: 'sheet' });
      expect(lines.filter((line) => !LOG_LINE.test(line))).toEqual([]);
    });
  });

  describe('files that are not sheet music', () => {
    const odd = join(folder ?? '.', 'odd');
    const realPdf = () => readFileSync(filesOf('two-pages')[0].path);

    it.skipIf(!hasTwoPages)(
      'fails as unreadable for the first 1,000 bytes of a PDF, and leaves nothing running',
      async () => {
        await mkdir(odd, { recursive: true });
        const path = join(odd, 'truncated.pdf');
        await writeFile(path, realPdf().subarray(0, 1000));
        const before = threads();
        const error = await runJob('truncated.pdf', [stored(path)]).catch((e: unknown) => e);
        expect(error).toMatchObject({ reason: 'unreadable' });
        expectNothingRunning(before);
      },
    );

    it('fails as failed for a file that the thread of the reader can not open, with only the code and the call as the cause', async () => {
      await mkdir(odd, { recursive: true });
      const path = join(odd, 'closed.pdf');
      await writeFile(path, '%PDF-1.7');
      // The size can still be read, so the job gets past the checks, and the thread of the reader fails to open it.
      await chmod(path, 0o000);
      try {
        const before = threads();
        const error = await runJob('closed.pdf', [stored(path)]).catch((e: unknown) => e);
        expect(error).toMatchObject({ reason: 'failed', message: expect.stringContaining('(cause: EACCES open)') });
        expect((error as Error).message).not.toContain(path);
        expectNothingRunning(before);
      } finally {
        await chmod(path, 0o600);
      }
    });

    it('fails as unreadable for a folder in the place of a file, and leaves nothing running', async () => {
      const path = join(odd, 'a-folder.pdf');
      await mkdir(path, { recursive: true });
      const before = threads();
      const error = await runJob('a-folder.pdf', [stored(path)]).catch((e: unknown) => e);
      expect(error).toMatchObject({ reason: 'unreadable' });
      expectNothingRunning(before);
    });

    it.each([
      ['text renamed .pdf', 'text.pdf', () => Buffer.from('These are only some words, not a score.\n')],
      ['a file of zero bytes', 'empty.pdf', () => Buffer.alloc(0)],
    ])('fails as unreadable for %s, and leaves nothing running', async (_name, file, content) => {
      await mkdir(odd, { recursive: true });
      const path = join(odd, file);
      await writeFile(path, content());
      const before = threads();
      const error = await runJob(file, [stored(path)]).catch((e: unknown) => e);
      expect(error).toMatchObject({ reason: 'unreadable' });
      expectNothingRunning(before);
    });
  });
});
