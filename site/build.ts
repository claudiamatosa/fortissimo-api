import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { typeDefs } from '../src/graph/schema.ts';
import { createMarkdown, escapeHtml } from './markdown.ts';
import { renderReference } from './reference.ts';

const here = import.meta.dirname;
const root = join(here, '..');

export const REPOSITORY = 'https://github.com/claudiamatosa/fortissimo-api';

/** The guides, in the order of the first page. */
export const GUIDES = [
  {
    file: 'hosting',
    title: 'Host it yourself',
    summary: 'Start the server with Docker, set it up, size the memory and the disk, and keep it safe.',
  },
  {
    file: 'first-conversion',
    title: 'Your first conversion',
    summary: 'Upload a PDF or a recording with curl, start the job, follow it and read the result.',
  },
  {
    file: 'limits-and-failures',
    title: 'Limits and failures',
    summary: 'What is refused and when, what each failure reason means and what to try.',
  },
  {
    file: 'models-and-licences',
    title: 'Models and licences',
    summary: 'The models the server downloads, where they come from and the licences that apply.',
  },
] as const;

type Section = 'home' | 'guide' | 'reference';

/** A whole page. `up` is the way back to the first page: empty at the top, `../` in a folder. */
function page(title: string, up: string, section: Section, body: string, guide?: string): string {
  const link = (href: string, text: string, current: boolean) =>
    `<a href="${up}${href}"${current ? ' aria-current="page"' : ''}>${text}</a>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="${up}style.css">
</head>
<body>
<header>
<nav aria-label="Pages">
${link('index.html', 'fortissimo-api', section === 'home')}
${GUIDES.map((entry) => link(`guides/${entry.file}.html`, entry.title, entry.file === guide)).join('\n')}
${link('reference.html', 'Reference', section === 'reference')}
</nav>
</header>
<main>
${body}
</main>
<footer><p><a href="${REPOSITORY}">fortissimo-api on GitHub</a>. AGPL-3.0.</p></footer>
</body>
</html>
`;
}

function home(): string {
  return `<h1>fortissimo-api</h1>
<p>fortissimo-api is a GraphQL API that turns a recording or a PDF of sheet music into MusicXML. You run it yourself, on your own computer or on a server at a music school.</p>
<p>A recording becomes the melody as notation, the beats and a backing track without the voice. Sheet music, as PDFs, scans and photos, becomes one score with the title, the composer and the movements.</p>
<h2>Guides</h2>
<ul class="guides">
${GUIDES.map((guide) => `<li><a href="guides/${guide.file}.html">${guide.title}</a><p>${guide.summary}</p></li>`).join('\n')}
</ul>
<h2>Reference</h2>
<ul class="guides">
<li><a href="reference.html">The schema</a><p>Every type, field, argument and value of the GraphQL schema, with a description of each.</p></li>
</ul>`;
}

/** Writes the whole site into `out`, which is emptied first. Every link is relative, so a sub-path works. */
export function buildSite(out: string): void {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'guides'), { recursive: true });

  writeFileSync(join(out, 'index.html'), page('fortissimo-api', '', 'home', home()));
  for (const { file, title } of GUIDES) {
    const body = createMarkdown().parse(readFileSync(join(here, 'guides', `${file}.md`), 'utf8')) as string;
    writeFileSync(join(out, 'guides', `${file}.html`), page(`${title} - fortissimo-api`, '../', 'guide', body, file));
  }
  const reference = `<h1>Reference</h1>
<p>Generated from the files in the <code>src/graph/schema</code> folder. The server listens at <code>/graphql</code>, and uploads go to <code>POST /files</code> (see <a href="guides/first-conversion.html">Your first conversion</a>).</p>
${renderReference(typeDefs)}`;
  writeFileSync(join(out, 'reference.html'), page('Reference - fortissimo-api', '', 'reference', reference));
  cpSync(join(here, 'style.css'), join(out, 'style.css'));
}

if (import.meta.main) {
  const out = join(root, '.tmp/site');
  buildSite(out);
  console.log(`The site is in ${out}. Open ${join(out, 'index.html')}.`);
}
