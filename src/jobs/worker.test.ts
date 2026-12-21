import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

describe('the file of the thread', () => {
  it('loads the recording engine, and with it the models, only when a recording job runs', async () => {
    const source = await readFile(new URL('./worker.ts', import.meta.url), 'utf8');
    // Not at the top of the file, and not when the engines are made, which a sheet job does too.
    expect(source).not.toMatch(/^import .*engines\/recording/m);
    const made = source.slice(source.indexOf('function realEngines'), source.indexOf('/** The backing is moved'));
    const wrapper = made.slice(made.indexOf('const recording'), made.indexOf('const sheet'));
    expect(wrapper).toContain("await import('../engines/recording.ts')");
    expect(made.replace(wrapper, '')).not.toContain('engines/recording');
  });

  it('loads the sheet engine, and with it the reader, only when a sheet job runs', async () => {
    const source = await readFile(new URL('./worker.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/^import .*engines\/sheet/m);
    const made = source.slice(source.indexOf('function realEngines'), source.indexOf('/** The backing is moved'));
    const wrapper = made.slice(made.indexOf('const sheet'));
    expect(wrapper).toContain("await import('../engines/sheet.ts')");
    expect(made.replace(wrapper, '')).not.toContain('engines/sheet');
  });
});
