import { buildSchema, getIntrospectionQuery, parse, specifiedRules, validate } from 'graphql';
import { describe, expect, it } from 'vitest';
import { aliasLimit, MOST_ALIASES } from './aliasLimit.ts';
import { typeDefs } from './schema.ts';

const schema = buildSchema(typeDefs);
const errorsOf = (query: string) =>
  validate(schema, parse(query), [...specifiedRules, aliasLimit]).map((error) => error.message);
const aliases = (count: number, field: string, prefix = 'a') =>
  Array.from({ length: count }, (_, i) => `${prefix}${i}: ${field}`).join(' ');
const scoreQuery = (inner: string) => `{ job(id: "x") { result { ... on RecordingScore { ${inner} } } } }`;
const tooMany = (field: string) => `The field "${field}" has more than ${MOST_ALIASES} aliases in this operation.`;

describe('aliasLimit', () => {
  it(`accepts ${MOST_ALIASES} aliases of one field, and reports an error for one more`, () => {
    expect(errorsOf(scoreQuery(aliases(MOST_ALIASES, 'musicXml')))).toEqual([]);
    expect(errorsOf(scoreQuery(aliases(MOST_ALIASES + 1, 'musicXml')))).toEqual([tooMany('musicXml')]);
  });

  it('counts each field apart', () => {
    expect(errorsOf(scoreQuery(`${aliases(20, 'musicXml')} ${aliases(20, 'backingUrl', 'b')}`))).toEqual([]);
  });

  it('counts an alias as many times as the fragment that holds it is used', () => {
    const query = `
      query { a: job(id: "1") { ...Score } b: job(id: "2") { ...Score } }
      fragment Score on Job { result { ... on RecordingScore { ${aliases(16, 'musicXml')} } } }`;
    expect(errorsOf(query)).toEqual([tooMany('musicXml')]);
  });

  it('counts the aliases under each copy of an aliased field', () => {
    const inner = `result { ... on RecordingScore { ${aliases(6, 'musicXml')} } }`;
    const jobs = Array.from({ length: 6 }, (_, i) => `j${i}: job(id: "${i}") { ${inner} }`).join(' ');
    expect(errorsOf(`{ ${jobs} }`)).toEqual([tooMany('musicXml')]);
  });

  it('does not count a field without an alias, or with an alias that is the name of the field', () => {
    expect(errorsOf(scoreQuery(`musicXml ${Array(40).fill('backingUrl: backingUrl').join(' ')}`))).toEqual([]);
  });

  it('accepts the introspection query that tools send', () => {
    expect(errorsOf(getIntrospectionQuery())).toEqual([]);
  });

  it('works out a fragment once, so that fragments that use each other take little time', () => {
    const levels = 60;
    const fragments = Array.from(
      { length: levels },
      (_, i) => `fragment F${i} on Query { job(id: "a") { id ...J${i + 1} } limits { seconds } ...F${i + 1} }`,
    );
    const jobs = Array.from({ length: levels + 1 }, (_, i) => `fragment J${i} on Job { state }`);
    fragments.push(`fragment F${levels} on Query { x: limits { seconds } }`);
    const started = Date.now();
    errorsOf(`{ ...F0 } ${fragments.join('\n')} ${jobs.join('\n')}`);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
