import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'graphql';
import { describe, expect, it } from 'vitest';
import { renderReference } from './reference.ts';

const schemaFile = readFileSync(join(import.meta.dirname, '../schema.graphql'), 'utf8');

const SMALL = `
"""
Where things start, with \`code\` and <b>tags</b>.
"""
type Query {
  """
  Returns a thing.
  """
  thing(
    """
    The ID of the thing.
    """
    id: ID!
    """
    How many.
    """
    count: Int = 3
  ): Thing

  """
  The old way.
  """
  old: String @deprecated(reason: "Use thing.")
}

"""
A thing.
"""
type Thing {
  """
  The name.
  """
  name: String!
}

"""
A colour.
"""
enum Colour {
  """
  Like blood.
  """
  RED
}

"""
Either.
"""
union Either = Thing
`;

describe('renderReference', () => {
  it('gives every type of the schema a heading, in the order of the file', () => {
    const html = renderReference(SMALL);

    const ids = [...html.matchAll(/<h2 id="type-([A-Za-z]+)"/g)].map((match) => match[1]);
    expect(ids).toEqual(['Query', 'Thing', 'Colour', 'Either']);
  });

  it('gives every field, argument, enum value and member with the description', () => {
    const html = renderReference(SMALL);

    for (const text of [
      'Returns a thing.',
      'The ID of the thing.',
      'How many.',
      'The name.',
      'Like blood.',
      'Either.',
    ]) {
      expect(html).toContain(text);
    }
    expect(html).toContain('<code>count</code>');
    expect(html).toContain('<code>RED</code>');
  });

  it('shows the type of a field as a link to the section of the type, and a default value', () => {
    const html = renderReference(SMALL);

    expect(html).toContain('<a href="#type-Thing">Thing</a>');
    expect(html).toContain('= 3');
  });

  it('shows markdown code in a description and escapes HTML', () => {
    const html = renderReference(SMALL);

    expect(html).toContain('<code>code</code>');
    expect(html).toContain('&lt;b&gt;tags&lt;/b&gt;');
    expect(html).not.toContain('<b>');
  });

  it('shows that a field is deprecated, with the reason', () => {
    expect(renderReference(SMALL)).toContain('Deprecated: Use thing.');
  });

  it('lists every type of schema.graphql with the description and every field of it', () => {
    const html = renderReference(schemaFile);
    const definitions = parse(schemaFile).definitions as unknown as {
      name: { value: string };
      description?: { value: string };
      fields?: { name: { value: string }; description?: { value: string } }[];
      values?: { name: { value: string }; description?: { value: string } }[];
    }[];

    expect(definitions.length).toBe(16);
    for (const definition of definitions) {
      expect(html).toContain(`id="type-${definition.name.value}"`);
      expect(definition.description?.value, definition.name.value).toBeTruthy();
      for (const member of [...(definition.fields ?? []), ...(definition.values ?? [])]) {
        expect(html, `${definition.name.value}.${member.name.value}`).toContain(`<code>${member.name.value}</code>`);
        expect(member.description?.value).toBeTruthy();
      }
    }
  });
});
