import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { STEPS } from '@claudiamatosa/fortissimo-core/engine/types';
import { describe, expect, it } from 'vitest';
import { readConfig } from '../../src/config.ts';
import type { EngineUpdate } from '../../src/engines/types.ts';
import { runInThread } from '../../src/jobs/runInThread.ts';

const folder = process.env.REAL_FILES;
const modelsDir = resolve(readConfig(process.env).modelsDir);
const AUDIO = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.webm', '.mp4']);
const songs = folder ? readdirSync(join(folder, 'songs')).filter((name) => AUDIO.has(extname(name).toLowerCase())) : [];
const MiB = 1024 * 1024;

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

describe.skipIf(!folder)('the recording engine on the songs in REAL_FILES', () => {
  it('has songs to read', () => {
    expect(songs.length).toBeGreaterThan(0);
  });

  it.each(songs)(
    'makes a score of %s as the server does, three times, in a thread that ends with each job',
    async (name) => {
      const path = join(folder as string, 'songs', name);
      const before = threads();
      // Memory is not checked against a fixed figure here: the allocator keeps pages after a thread ends, so the figure
      // depends on the platform. The 500 MB check runs in the container, where the Dockerfile sets
      // MALLOC_MMAP_THRESHOLD_=131072. Here, memory must only not grow from one job to the next. On macOS, npm run
      // test:real sets MallocLargeCache=0, because the large cache of the allocator fills up over several jobs.
      const rssAfter: number[] = [];
      for (let job = 1; job <= 3; job++) {
        const started = performance.now();
        /** When each step was first reported, in seconds from the start. */
        const reached = new Map<string, number>();
        let peak = 0;
        const watch = setInterval(() => {
          peak = Math.max(peak, process.memoryUsage().rss / MiB);
        }, 100);

        const onUpdate = (update: EngineUpdate) => {
          if (!reached.has(update.step)) reached.set(update.step, (performance.now() - started) / 1000);
        };
        const result = await runInThread('real', modelsDir)(
          { kind: 'recording', file: { id: name, name, bytes: 0, path } },
          onUpdate,
          new AbortController().signal,
        ).finally(() => clearInterval(watch));
        const ended = (performance.now() - started) / 1000;
        const after = memory();
        rssAfter.push(after);

        const marks = [['decode', 0] as const, ...STEPS.map((step) => [step, reached.get(step) ?? ended] as const)];
        const seconds = marks.map(([step, at], i) => `${step} ${((marks[i + 1]?.[1] ?? ended) - at).toFixed(1)} s`);
        console.log(
          `${name}, job ${job}: ${seconds.join(', ')}; ${ended.toFixed(1)} s in all; peak ${Math.round(peak)} MiB, ${after} MiB after`,
        );

        expect([...reached.keys()]).toEqual([...STEPS]);
        if (result.kind !== 'recording') throw new Error('Expected a recording result.');
        console.log(
          `${name}, job ${job}: ${result.notes.length} notes, ${result.beats.bpm.toFixed(1)} bpm, ${result.beats.beatsPerBar} beats to a bar`,
        );
        expect(result.notes.length).toBeGreaterThanOrEqual(8);
        expect(result.beats.bpm).toBeGreaterThanOrEqual(40);
        expect(result.beats.bpm).toBeLessThanOrEqual(240);
        const header = new DataView(result.backing.buffer, result.backing.byteOffset);
        expect(header.getUint16(22, true)).toBe(2);
        expect(header.getUint32(24, true)).toBe(44100);
        expect(threads()).toBe(before);
        expect(children()).toEqual([]);
      }
      expect(rssAfter[1]).toBeLessThanOrEqual(rssAfter[0] + 150);
      expect(rssAfter[2]).toBeLessThanOrEqual(rssAfter[0] + 150);
    },
  );
});
