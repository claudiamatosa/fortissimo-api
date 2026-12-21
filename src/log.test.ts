import { readFile } from 'node:fs/promises';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';
import { describe, expect, it } from 'vitest';
import { describeError, log } from './log.ts';
import { captureLog } from './test/log.ts';

describe('log', () => {
  it('writes one line with the time in front', () => {
    const lines = captureLog();
    log('Job a started.');
    expect(lines).toEqual([expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z Job a started\.$/)]);
  });

  it('keeps an entry on one line, and cuts it at 500 characters', () => {
    const lines = captureLog();
    log(`first\nsecond\r\u001b[31mthird\u0085${'x'.repeat(1000)}`);
    const text = lines[0]?.slice(25) ?? '';
    // The escape character goes, so the rest of a colour code is plain text.
    expect(text.startsWith('first second [31mthird x')).toBe(true);
    expect(text).toHaveLength(500);
  });
});

describe('describeError, which holds nothing of an upload', () => {
  it('gives the message of an EngineError of a fault of the server, which is a fixed text of this repository', () => {
    expect(describeError(new EngineError('failed', 'ffmpeg is not installed'))).toBe(
      'EngineError: ffmpeg is not installed',
    );
    expect(describeError(new EngineError('download', 'The model request ended with 403.'))).toBe(
      'EngineError: The model request ended with 403.',
    );
  });

  it('gives only the code and the call of a system error, never the path or the message', async () => {
    const error = await readFile('/nowhere/SECRET-FROM-UPLOAD.mp3').catch((e: unknown) => e);
    const fault = Object.assign(new EngineError('failed', 'A file of an upload could not be opened.'), {
      cause: error,
    });
    const text = describeError(fault);
    expect(text).toBe('EngineError: A file of an upload could not be opened. (cause: ENOENT open)');
    expect(text).not.toContain('SECRET');
  });

  it('gives only the name of any other error, and the code when it is a Node code', () => {
    expect(describeError(new SyntaxError('Unexpected token: SECRET-FROM-UPLOAD'))).toBe(
      'SyntaxError: an unexpected error',
    );
    const memory = Object.assign(new Error('SECRET'), { code: 'ERR_WORKER_OUT_OF_MEMORY' });
    expect(describeError(memory)).toBe('Error ERR_WORKER_OUT_OF_MEMORY: an unexpected error');
    expect(describeError(new TypeError('SECRET', { cause: new RangeError('SECRET') }))).toBe(
      'TypeError: an unexpected error (cause: RangeError: an unexpected error)',
    );
    // A file reason is not a fault of the server, so the message is not trusted.
    expect(describeError(new EngineError('unsupported', 'SECRET'))).toBe('EngineError: an unexpected error');
    expect(describeError('SECRET')).toBe('an unexpected error');
  });
});
