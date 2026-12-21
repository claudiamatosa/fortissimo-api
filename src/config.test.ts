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
      apiKey: 'k',
      allowedOrigins: ['https://a.example', 'https://b.example'],
      sandbox: false,
      engine: 'stand-in',
    });
  });

  it.each([
    ['PORT', 'abc'],
    ['KEEP_MINUTES', '0'],
    ['MAX_QUEUE', '-1'],
    ['ENGINE', 'other'],
  ])('refuses %s=%s', (name, value) => {
    expect(() => readConfig({ [name]: value })).toThrow(name);
  });

  it('can import the shared rules', () => {
    expect(STEPS.length).toBeGreaterThan(0);
  });
});
