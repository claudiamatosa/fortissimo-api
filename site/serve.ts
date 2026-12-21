import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { buildSite } from './build.ts';

const out = join(import.meta.dirname, '../.tmp/site');
const port = Number(process.env.DOCS_PORT) || 4001;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

/** Builds the site again for every page that is asked for, so that a saved guide shows at once. */
createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
    const file = normalize(path.endsWith('/') ? `${path}index.html` : path);
    if (file.includes('..')) {
      response.writeHead(400).end();
      return;
    }
    if (extname(file) === '.html') buildSite(out);
    const body = await readFile(join(out, file));
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain' }).end('There is no such page.');
  }
}).listen(port, '127.0.0.1', () => {
  buildSite(out);
  console.log(`The site is at http://localhost:${port}/ and is built again each time a page is opened.`);
});
