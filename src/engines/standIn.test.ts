import { isMainThread } from 'node:worker_threads';
import { SHEET_STEPS, STEPS } from '@claudiamatosa/fortissimo-core/engine/types';
import { describe, expect, it, vi } from 'vitest';
import type { StoredFile } from '../files/fileStore.ts';
import { standInEngines } from './standIn.ts';
import type { EngineUpdate } from './types.ts';

const file = (name: string): StoredFile => ({ id: name, name, bytes: 1, path: `/nowhere/${name}` });
const never = new AbortController().signal;

const REASONS = [
  'unsupported',
  'download',
  'no-melody',
  'no-music',
  'time-signature',
  'no-beat',
  'unreadable',
  'too-long',
  'sound',
  'reading-download',
  'too-large',
  'failed',
] as const;

describe('stand-in recording engine', () => {
  it('reports every step at 0 and 1 and returns a melody, a beat grid and a one second WAV', async () => {
    const updates: EngineUpdate[] = [];
    const result = await standInEngines.recording(file('song.mp3'), (u) => updates.push(u), never);
    expect(updates).toEqual(
      STEPS.flatMap((step) => [
        { step, fraction: 0 },
        { step, fraction: 1 },
      ]),
    );
    expect(result.notes).toHaveLength(16);
    expect(result.beats.bpm).toBe(120);
    expect(result.beats.beatsPerBar).toBe(4);
    const view = new DataView(result.backing.buffer, result.backing.byteOffset);
    expect(String.fromCharCode(...result.backing.slice(0, 4))).toBe('RIFF');
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint32(40, true)).toBe(44100 * 2 * 2);
  });

  it.each(REASONS)('rejects with %s for fail-%s.mp3', async (reason) => {
    await expect(standInEngines.recording(file(`fail-${reason}.mp3`), vi.fn(), never)).rejects.toMatchObject({
      name: 'EngineError',
      reason,
    });
  });

  it('does not exit outside a worker thread for crash.mp3', async () => {
    expect(isMainThread).toBe(true);
    const exit = vi.spyOn(process, 'exit');
    await expect(standInEngines.recording(file('crash.mp3'), vi.fn(), never)).resolves.toMatchObject({
      kind: 'recording',
    });
    expect(exit).not.toHaveBeenCalled();
    exit.mockRestore();
  });

  it('waits for slow.mp3 until the signal is aborted, then rejects with the reason of the abort', async () => {
    const controller = new AbortController();
    const settled = vi.fn();
    const promise = standInEngines.recording(file('slow.mp3'), vi.fn(), controller.signal);
    promise.catch(settled);
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).not.toHaveBeenCalled();
    const reason = new Error('stopped');
    controller.abort(reason);
    await expect(promise).rejects.toBe(reason);
  });

  it('rejects at once with an already aborted signal', async () => {
    const reason = new Error('before');
    await expect(standInEngines.recording(file('song.mp3'), vi.fn(), AbortSignal.abort(reason))).rejects.toBe(reason);
  });
});

describe('stand-in sheet engine', () => {
  it('reports every step with 2 pages and returns MusicXML with titles and two movements', async () => {
    const updates: EngineUpdate[] = [];
    const result = await standInEngines.sheet([file('piece.pdf')], (u) => updates.push(u), never);
    expect(updates).toEqual(
      SHEET_STEPS.flatMap((step) => [
        { step, fraction: 0, pages: 2 },
        { step, fraction: 1, pages: 2 },
      ]),
    );
    expect(result.musicXml).toContain('<score-partwise');
    expect(result.title).toBe('Stand-in piece');
    expect(result.composer).toBe('Nobody');
    expect(result.movements).toEqual([{ measure: 0 }, { measure: 8, title: 'II' }]);
    expect(result.hardToRead).toBe(false);
  });

  it.each(REASONS)('rejects with %s when the first file is fail-%s.png', async (reason) => {
    await expect(
      standInEngines.sheet([file(`fail-${reason}.png`), file('page.png')], vi.fn(), never),
    ).rejects.toMatchObject({ name: 'EngineError', reason });
  });

  it('reacts to the first file only', async () => {
    await expect(standInEngines.sheet([file('a.png'), file('fail-failed.png')], vi.fn(), never)).resolves.toMatchObject(
      {
        kind: 'sheet',
      },
    );
  });

  it('does not exit outside a worker thread for crash.pdf', async () => {
    const exit = vi.spyOn(process, 'exit');
    await standInEngines.sheet([file('crash.pdf')], vi.fn(), never);
    expect(exit).not.toHaveBeenCalled();
    exit.mockRestore();
  });

  it('waits for slow.pdf until the signal is aborted', async () => {
    const controller = new AbortController();
    const promise = standInEngines.sheet([file('slow.pdf')], vi.fn(), controller.signal);
    controller.abort(new Error('stopped'));
    await expect(promise).rejects.toThrow('stopped');
  });
});
