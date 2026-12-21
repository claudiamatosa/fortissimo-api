import { ApolloServer } from '@apollo/server';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { GraphQLError } from 'graphql';
import { afterEach, describe, expect, it } from 'vitest';
import { captureLog } from '../test/log.ts';
import { logFaults } from './logFaults.ts';

const typeDefs = /* GraphQL */ `
  type Query {
    fine: String
    broken(text: String): String
    wrong: String
  }
  type Mutation {
    broken: String
  }
`;

const schema = makeExecutableSchema({
  typeDefs,
  resolvers: {
    Query: {
      fine: () => 'fine',
      broken: () => {
        throw new TypeError('Text of an upload: SECRET.');
      },
      // A wrong request: an error with a code, as the resolvers of this server raise it.
      wrong: () => {
        throw new GraphQLError('No such job.', { extensions: { code: 'JOB_NOT_FOUND' } });
      },
    },
    Mutation: {
      broken: () => {
        throw new Error('SECRET');
      },
    },
  },
});

let apollo: ApolloServer;
afterEach(async () => {
  await apollo?.stop();
});

async function run(query: string, variables?: Record<string, unknown>) {
  apollo = new ApolloServer({ schema, plugins: [logFaults()] });
  await apollo.start();
  const response = await apollo.executeOperation({ query, variables });
  if (response.body.kind !== 'single') throw new Error('Expected a single result.');
  return response.body.singleResult;
}

describe('logFaults', () => {
  it('logs one line for an error in a resolver, with the field of the schema and the name of the error only', async () => {
    const lines = captureLog();

    const result = await run('query SECRET_NAME($t: String) { SECRET_ALIAS: broken(text: $t) }', { t: 'SECRET' });

    expect(result.errors?.[0].extensions?.code).toBe('INTERNAL_SERVER_ERROR');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      'A GraphQL query ended with INTERNAL_SERVER_ERROR in the field broken: TypeError: an unexpected error',
    );
    expect(lines[0]).not.toContain('SECRET');
  });

  it('names the kind of operation', async () => {
    const lines = captureLog();

    await run('mutation { broken }');

    expect(lines).toEqual([
      expect.stringContaining(
        'A GraphQL mutation ended with INTERNAL_SERVER_ERROR in the field broken: Error: an unexpected error',
      ),
    ]);
  });

  it('logs one line for each field that failed', async () => {
    const lines = captureLog();

    await run('{ a: broken b: broken fine }');

    expect(lines).toHaveLength(2);
  });

  it('leaves out the field when it is not at the top of the operation, such as one in a fragment', async () => {
    const lines = captureLog();

    await run('{ ...on Query { broken } }');

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('A GraphQL query ended with INTERNAL_SERVER_ERROR: TypeError: an unexpected error');
  });

  it('logs nothing for a wrong request: an error with a code, a query that does not parse or is not valid', async () => {
    const lines = captureLog();

    await run('{ wrong }');
    await run('{ SECRET');
    await run('{ SECRET }');
    await run('query($t: Int) { broken(text: $t) }', { t: 'SECRET' });

    expect(lines).toEqual([]);
  });

  it('logs nothing for a request that succeeds', async () => {
    const lines = captureLog();

    await run('{ fine }');

    expect(lines).toEqual([]);
  });
});
