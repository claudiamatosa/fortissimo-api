import { STEPS } from '@claudiamatosa/fortissimo-core/engine/types';
import { describe, expect, it } from 'vitest';
import { readConfig } from './config.ts';

describe('readConfig', () => {
  it('uses the defaults', () => {
    expect(readConfig({})).toEqual({
      port: 4000,
      dataDir: './data',
      modelsDir: './models',
      keepMinutes: 60,
      maxQueue: 10,
      maxWaitingBytes: 2 * 1024 ** 3,
      maxJobMinutes: 120,
      apiKey: undefined,
      allowedOrigins: [],
      sandbox: true,
      engine: 'real',
    });
  });

  it('reads every variable', () => {
    expect(
      readConfig({
        PORT: '8080',
        DATA_DIR: '/d',
        MODELS_DIR: '/m',
        KEEP_MINUTES: '5',
        MAX_QUEUE: '2',
        MAX_WAITING_BYTES: '300000000',
        MAX_JOB_MINUTES: '240',
        API_KEY: 'k',
        NODE_ENV: 'production',
        ALLOWED_ORIGINS: 'https://a.example, https://b.example',
        ENGINE: 'stand-in',
      }),
    ).toEqual({
      port: 8080,
      dataDir: '/d',
      modelsDir: '/m',
      keepMinutes: 5,
      maxQueue: 2,
      maxWaitingBytes: 300_000_000,
      maxJobMinutes: 240,
      apiKey: 'k',
      allowedOrigins: ['https://a.example', 'https://b.example'],
      sandbox: false,
      engine: 'stand-in',
    });
  });

  // docker compose passes a variable that is not set as an empty string, which must give the default.
  it.each([
    ['KEEP_MINUTES', 'keepMinutes', 60],
    ['MAX_QUEUE', 'maxQueue', 10],
    ['MAX_WAITING_BYTES', 'maxWaitingBytes', 2 * 1024 ** 3],
    ['MAX_JOB_MINUTES', 'maxJobMinutes', 120],
    ['ENGINE', 'engine', 'real'],
  ])('an empty %s gives the default', (name, field, expected) => {
    expect(readConfig({ [name]: '' })).toMatchObject({ [field]: expected });
  });

  it('an empty API_KEY gives no key and an empty ALLOWED_ORIGINS gives no origins', () => {
    const config = readConfig({ API_KEY: '', ALLOWED_ORIGINS: '' });

    expect(config.apiKey).toBeUndefined();
    expect(config.allowedOrigins).toEqual([]);
  });

  it.each([
    ['PORT', 'abc'],
    ['KEEP_MINUTES', '0'],
    ['MAX_QUEUE', '-1'],
    ['MAX_WAITING_BYTES', '1.5'],
    ['MAX_WAITING_BYTES', '2GB'],
    ['MAX_WAITING_BYTES', String(200 * 1024 ** 2 - 1)],
    ['MAX_JOB_MINUTES', '0'],
    ['KEEP_MINUTES', '35792'],
    ['MAX_JOB_MINUTES', '43200'],
    ['PORT', '65536'],
    ['MAX_JOB_MINUTES', '1.5'],
    ['ENGINE', 'other'],
  ])('throws for %s=%s', (name, value) => {
    expect(() => readConfig({ [name]: value })).toThrow(name);
  });

  it('accepts the most minutes that a timer of Node can wait, and throws with the range for a value over it', () => {
    expect(readConfig({ KEEP_MINUTES: '35791', MAX_JOB_MINUTES: '35791' })).toMatchObject({
      keepMinutes: 35791,
      maxJobMinutes: 35791,
    });
    expect(() => readConfig({ KEEP_MINUTES: '43200' })).toThrow(
      'KEEP_MINUTES must be a whole number from 1 to 35791, not "43200"',
    );
  });

  it('accepts exactly one file of the largest size as MAX_WAITING_BYTES', () => {
    expect(readConfig({ MAX_WAITING_BYTES: String(200 * 1024 ** 2) }).maxWaitingBytes).toBe(200 * 1024 ** 2);
  });

  it('can import the shared rules', () => {
    expect(STEPS.length).toBeGreaterThan(0);
  });
});
