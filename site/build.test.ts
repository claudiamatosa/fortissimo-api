import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSite, GUIDES } from './build.ts';

/** CSS that loads something from another site, also with no protocol. */
const OTHER_SITE_CSS = /url\(\s*['"]?(?:https?:)?\/\//i;

const scratch = join(import.meta.dirname, '../.tmp');
let out = '';

const files = (folder: string): string[] =>
  readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });

beforeAll(() => {
  mkdirSync(scratch, { recursive: true });
  out = mkdtempSync(join(scratch, 'site-'));
  buildSite(out);
});

afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('buildSite', () => {
  it('writes the first page, the reference and a page for each guide', () => {
    expect(GUIDES.map((guide) => guide.file)).toEqual([
      'hosting',
      'first-conversion',
      'limits-and-failures',
      'models-and-licences',
    ]);
    for (const name of ['index.html', 'reference.html', 'style.css']) expect(existsSync(join(out, name))).toBe(true);
    for (const guide of GUIDES) expect(existsSync(join(out, 'guides', `${guide.file}.html`))).toBe(true);
  });

  it('links the four guides and the reference from the first page', () => {
    const index = readFileSync(join(out, 'index.html'), 'utf8');

    for (const guide of GUIDES) expect(index).toContain(`href="guides/${guide.file}.html"`);
    expect(index).toContain('href="reference.html"');
  });

  it('has every type of the schema in the reference', () => {
    const reference = readFileSync(join(out, 'reference.html'), 'utf8');

    for (const type of ['Query', 'Mutation', 'Subscription', 'Job', 'FailureReason', 'RecordingScore', 'Limits']) {
      expect(reference).toContain(`id="type-${type}"`);
    }
  });

  it('has links that all lead to a file or a heading of the site, with no path from the root of a host', () => {
    for (const page of files(out).filter((path) => path.endsWith('.html'))) {
      const html = readFileSync(page, 'utf8');
      for (const [, attribute, link] of html.matchAll(/\b(href|src)="([^"]*)"/g)) {
        if (/^https?:\/\//.test(link)) continue;
        expect(link, `${page}: ${attribute}`).not.toMatch(/^\//);
        const [file, hash] = link.split('#');
        const target = file ? resolve(dirname(page), file) : page;
        expect(existsSync(target), `${page} links to ${link}`).toBe(true);
        if (hash) expect(readFileSync(target, 'utf8'), `${page} links to ${link}`).toContain(`id="${hash}"`);
      }
    }
  });

  it('marks the page that is open in the navigation, also for a guide', () => {
    for (const guide of GUIDES) {
      const html = readFileSync(join(out, 'guides', `${guide.file}.html`), 'utf8');
      const marked = [...html.matchAll(/<a href="([^"]*)" aria-current="page">/g)].map((match) => match[1]);

      expect(marked).toEqual([`../guides/${guide.file}.html`]);
    }
  });

  it('matches a request to another site in CSS, also when the address has no protocol', () => {
    expect(OTHER_SITE_CSS.test('a{background:url(//host/x.png)}')).toBe(true);
    expect(OTHER_SITE_CSS.test('a{background:url("https://host/x.png")}')).toBe(true);
    expect(OTHER_SITE_CSS.test('a{background:url(x.png)}')).toBe(false);
  });

  it('loads nothing from another site: the only addresses are links that a person clicks', () => {
    for (const page of files(out)) {
      const text = readFileSync(page, 'utf8');
      expect(text, page).not.toMatch(/<(?:script|img|iframe|source|video|audio)\b/i);
      expect(text, page).not.toMatch(OTHER_SITE_CSS);
      expect(text, page).not.toMatch(/@import/i);
      for (const [tag] of text.matchAll(/<[a-z]+\b[^>]*\bhttps?:\/\/[^>]*>/gi)) expect(tag, page).toMatch(/^<a\b/);
    }
  });
});
