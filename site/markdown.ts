import { Marked } from 'marked';

export const escapeHtml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** The id of a heading: `` `NO_MELODY` `` is `no-melody`. */
export const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/**
 * A converter for one document. HTML in the text is shown as text, headings get an id, and a link to a `.md` file
 * leads to the page of that file.
 */
export function createMarkdown(): Marked {
  const used = new Map<string, number>();
  return new Marked({
    renderer: {
      html: ({ text }) => escapeHtml(text),
      heading({ tokens, depth, text }) {
        const base = slug(text) || 'section';
        const count = used.get(base) ?? 0;
        used.set(base, count + 1);
        const id = count === 0 ? base : `${base}-${count + 1}`;
        return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
      },
    },
    walkTokens(token) {
      if (token.type === 'link' && !/^[a-z]+:/i.test(token.href)) {
        token.href = token.href.replace(/\.md(#|$)/, '.html$1');
      }
    },
  });
}
