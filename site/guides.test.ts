import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUDIO_MODELS } from '@claudiamatosa/fortissimo-core/engine/models';
import { MODELS } from '@claudiamatosa/homr-web/node';
import { buildSchema, type GraphQLEnumType, parse, validate } from 'graphql';
import { describe, expect, it } from 'vitest';
import { MOST_ALIASES } from '../src/graph/aliasLimit.ts';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const guide = (name: string) => read(`site/guides/${name}.md`);

const sdl = read('schema.graphql');
const schema = buildSchema(sdl);
const hosting = guide('hosting');
const first = guide('first-conversion');
const limits = guide('limits-and-failures');
const models = guide('models-and-licences');

/** The code blocks of a guide that are written in a language. */
const blocks = (markdown: string, language: string) =>
  [...markdown.matchAll(new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, 'g'))].map((match) => match[1]);

describe('hosting.md', () => {
  it('names every environment variable that readConfig reads', () => {
    const config = read('src/config.ts');
    const names = new Set([
      ...[...config.matchAll(/env\.([A-Z_]+)/g)].map((match) => match[1]),
      ...[...config.matchAll(/\(env, '([A-Z_]+)'/g)].map((match) => match[1]),
    ]);

    expect([...names].sort()).toEqual([
      'ALLOWED_ORIGINS',
      'API_KEY',
      'DATA_DIR',
      'ENGINE',
      'KEEP_MINUTES',
      'MAX_JOB_MINUTES',
      'MAX_QUEUE',
      'MAX_WAITING_BYTES',
      'MODELS_DIR',
      'NODE_ENV',
      'PORT',
    ]);
    for (const name of names) expect(hosting, name).toContain(`\`${name}\``);
  });

  it('marks for every variable whether compose.yaml passes it, and compose.yaml passes the variables that are marked', () => {
    const passed = [...read('compose.yaml').matchAll(/^\s+([A-Z_]+): \$\{\1:-\}/gm)].map((match) => match[1]);
    const rows = [...hosting.matchAll(/^\| `([A-Z_]+)`\s*\|.*\|\s*(Yes|No)\s*\|$/gm)];
    const described = rows.filter((row) => row[2] === 'Yes').map((row) => row[1]);

    expect(passed.sort()).toEqual([
      'ALLOWED_ORIGINS',
      'API_KEY',
      'ENGINE',
      'KEEP_MINUTES',
      'MAX_JOB_MINUTES',
      'MAX_QUEUE',
      'MAX_WAITING_BYTES',
    ]);
    expect(described.sort()).toEqual(passed);
    expect(rows).toHaveLength(11);
  });

  it('has no instruction to set, in a .env file, a variable that compose.yaml does not pass', () => {
    const notPassed = ['PORT', 'DATA_DIR', 'MODELS_DIR', 'NODE_ENV'];
    const sentences = hosting.split(/(?<=[.:])\s+|\n/).filter((sentence) => sentence.includes('.env'));

    expect(sentences.length).toBeGreaterThan(0);
    for (const sentence of sentences) for (const name of notPassed) expect(sentence).not.toContain(name);
  });

  it('gives every figure of the memory table of the README, in GiB', () => {
    const table = read('README.md')
      .split('\n')
      .filter((line) => /^\| (Recording|Sheet music)/.test(line))
      .join('\n');
    const figures = [...table.matchAll(/\d+(?:\.\d+)?(?: to \d+(?:\.\d+)?)? GiB/g)].map((match) => match[0]);

    expect(figures.length).toBeGreaterThanOrEqual(4);
    for (const figure of figures) expect(hosting, figure).toContain(figure);
  });

  it('gives the memory limit of compose.yaml, in GiB as Compose reads it, and the room left by the longest recording', () => {
    const compose = read('compose.yaml');
    const limit = /^\s+mem_limit: (\d+)g$/m.exec(compose)?.[1];
    const swap = /^\s+memswap_limit: (\d+)g$/m.exec(compose)?.[1];
    // The peak of the longest recording, from the memory table of the README.
    const peak = /^\| Recording of 9 minutes 50 seconds.*?\| (\d+\.\d+) GiB/m.exec(read('README.md'))?.[1];

    expect(limit).toBeDefined();
    expect(swap).toBe(limit);
    expect(peak).toBeDefined();
    const room = `${(Number(limit) - Number(peak)).toFixed(2)} GiB`;
    for (const [name, text] of [
      ['hosting.md', hosting],
      ['README.md', read('README.md')],
    ]) {
      expect(text, name).toContain(`\`mem_limit: ${limit}g\``);
      expect(text, name).toContain(`\`memswap_limit: ${limit}g\``);
      expect(text, name).toContain(room);
    }
    expect(hosting).toContain(`At least ${limit} GiB of memory for the container`);
    expect(limits).toContain(`the ${limit} GiB of memory`);
  });
});

describe('every guide', () => {
  // The README gives these figures in GiB, as `docker stats` prints them, so a guide must not give them in GB.
  const figures = [...read('README.md').matchAll(/(\d+(?:\.\d+)?)(?: to (\d+(?:\.\d+)?))? GiB/g)].flatMap((match) =>
    match.slice(1).filter(Boolean),
  );

  it.each([
    ['hosting', hosting],
    ['first-conversion', first],
    ['limits-and-failures', limits],
    ['models-and-licences', models],
  ])('%s gives no figure of the README in GB', (_name, markdown) => {
    expect(figures.length).toBeGreaterThanOrEqual(5);
    for (const figure of figures) expect(markdown).not.toMatch(new RegExp(`\\b${figure.replace('.', '\\.')} GB\\b`));
  });
});

describe('first-conversion.md', () => {
  it('has GraphQL blocks that parse and validate against the schema', () => {
    const operations = blocks(first, 'graphql');

    expect(operations.length).toBeGreaterThanOrEqual(6);
    for (const operation of operations) {
      expect(
        validate(schema, parse(operation)).map((error) => error.message),
        operation,
      ).toEqual([]);
    }
  });

  it('uses every level in a request', () => {
    const operations = blocks(first, 'graphql').join('\n');

    for (const level of (schema.getType('Level') as GraphQLEnumType).getValues()) {
      expect(operations).toContain(`level: ${level.name}`);
    }
  });

  it('has curl commands that name a route that exists', () => {
    const routes = [
      ...[...read('src/files/routes.ts').matchAll(/router\.(?:get|post)\('([^']+)'/g)].map((match) => match[1]),
      '/graphql',
    ].map((route) => new RegExp(`^${route.replace(/:[a-z]+/g, '[^/]+')}$`));
    const commands = blocks(first, 'sh')
      .join('\n')
      .replace(/\\\n/g, ' ')
      .split('\n')
      .filter((line) => /\bcurl\b/.test(line));

    expect(commands.length).toBeGreaterThanOrEqual(6);
    for (const command of commands) {
      const url = /https?:\/\/[^/\s"']+(\/[^\s"']*)/.exec(command);
      const path = (url?.[1] ?? '').split('?')[0];
      expect(
        routes.some((route) => route.test(path)),
        command,
      ).toBe(true);
    }
  });
});

describe('limits-and-failures.md', () => {
  it('has a heading for every value of FailureReason', () => {
    const reasons = (schema.getType('FailureReason') as GraphQLEnumType).getValues().map((value) => value.name);

    expect(reasons.length).toBe(12);
    for (const reason of reasons) expect(limits, reason).toMatch(new RegExp(`^#{2,4} \`${reason}\`$`, 'm'));
  });

  it('names every HTTP status that the code can return', () => {
    const code = [
      read('src/files/routes.ts'),
      read('src/graph/access.ts'),
      read('src/server.ts'),
      read('src/arrival.ts'),
    ].join('\n');
    const statuses = new Set(
      [...code.matchAll(/(?:status|answer)\((\d{3})/g), ...code.matchAll(/done\(false, (\d{3})/g)].map(
        (match) => match[1],
      ),
    );
    // The status of an error in Express is 4xx or 500: a body that is not JSON, or one that is too large.
    for (const status of ['400', '413', '500']) statuses.add(status);

    expect([...statuses].sort()).toEqual(['201', '400', '401', '403', '404', '408', '413', '429', '500', '507']);
    for (const status of statuses) expect(limits, status).toMatch(new RegExp(`\\b${status}\\b`));
  });

  it('names every GraphQL error code that the code can return', () => {
    const codes = new Set(
      [...read('src/graph/resolvers.ts').matchAll(/refuse\('([A-Z_]+)'/g)].map((match) => match[1]),
    );

    expect([...codes].sort()).toEqual([
      'BAD_USER_INPUT',
      'FILE_NOT_FOUND',
      'JOB_NOT_FOUND',
      'QUEUE_FULL',
      'TOO_MANY_FILES',
    ]);
    for (const code of codes) expect(limits, code).toContain(`\`${code}\``);
    // A missing key is the status 401, and on the socket the close code 4403 of graphql-ws. No such code exists.
    expect(limits).not.toContain('UNAUTHENTICATED');
    expect(limits).toContain('4403');
  });

  it('names the limits with the values of the code', () => {
    for (const text of [
      '10 minutes',
      '200 MB',
      '200 files',
      '`MAX_QUEUE`',
      '`KEEP_MINUTES`',
      '`MAX_JOB_MINUTES`',
      `${MOST_ALIASES} aliases`,
    ]) {
      expect(limits, text).toContain(text);
    }
  });
});

describe('models-and-licences.md', () => {
  it('has the credit line of the homr weights word for word', () => {
    expect(models).toContain(
      'homr model weights by the homr contributors, https://github.com/liebharc/homr, licensed under CC BY-SA 4.0',
    );
  });

  it('quotes what the authors of Demucs wrote about the licence of the HTDemucs weights, with the sources', () => {
    const entry = models.slice(models.indexOf('### HTDemucs'), models.indexOf('### Beat This!'));

    expect(entry).toContain(
      '> The model weights are not covered by the MIT license, and are provided only for scientific purposes.',
    );
    expect(entry).toContain('https://github.com/facebookresearch/demucs/issues/327');
    expect(entry).toContain(
      '> The license of the weights is not clear: MusDB contains some data that were only usable for research purpose. I sadly cannot help granting a license, both coming from Meta custom data, or from the original MusDB data.',
    );
    expect(entry).toContain('https://github.com/adefossez/demucs');
    expect(entry).not.toMatch(/see the model page/i);
    expect(read('README.md')).toContain('site/guides/models-and-licences.md#htdemucs');
  });

  it('gives the address, the size and the fingerprint of every model', () => {
    for (const model of [...Object.values(AUDIO_MODELS), ...MODELS]) {
      expect(models, model.url).toContain(model.url);
      expect(models, model.sha256).toContain(model.sha256);
      expect(models, String(model.bytes)).toContain(model.bytes.toLocaleString('en-US'));
    }
  });
});
