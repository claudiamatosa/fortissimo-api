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

describe('describeError', () => {
  it('gives the name, the message and the code of the cause', () => {
    const cause = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    expect(describeError(new Error('A file could not be opened.', { cause }))).toBe(
      'Error: A file could not be opened. (cause: EACCES)',
    );
    expect(describeError(new TypeError('boom', { cause: new RangeError('deep') }))).toBe(
      'TypeError: boom (cause: RangeError: deep)',
    );
    expect(describeError('text')).toBe('text');
  });
});
