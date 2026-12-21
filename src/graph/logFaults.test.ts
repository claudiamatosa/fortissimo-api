import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ApolloServer } from '@apollo/server';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { GraphQLError } from 'graphql';
import { createClient } from 'graphql-ws';
import { useServer } from 'graphql-ws/use/ws';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { captureLog } from '../test/log.ts';
import { logFaults, socketFaults } from './logFaults.ts';

const typeDefs = /* GraphQL */ `
  type Query {
    fine: String
    broken(text: String): String
    wrong: String
    items: [Item]
    byId(id: ID!): String
    colour(c: Colour): String
  }
  enum Colour {
    RED
  }
  type Item {
    value: String
  }
  type Mutation {
    broken: String
  }
  type Subscription {
    brokenEvents(text: String): String
    brokenStream(text: String): String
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
      items: () => [{}, {}, {}],
      byId: () => 'found',
      colour: () => 'red',
    },
    Item: {
      value: () => {
        throw new RangeError('SECRET');
      },
    },
    Mutation: {
      broken: () => {
        throw new Error('SECRET');
      },
    },
    Subscription: {
      // Each event is resolved with an error.
      brokenEvents: {
        subscribe: async function* () {
          yield { brokenEvents: 'one' };
        },
        resolve: () => {
          throw new TypeError('SECRET');
        },
      },
      // The stream of events itself fails.
      brokenStream: {
        subscribe: () => ({
          [Symbol.asyncIterator]() {
            return this;
          },
          next: async () => {
            throw new RangeError('SECRET');
          },
        }),
      },
    },
  },
});

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function overHttp(query: string, variables?: Record<string, unknown>) {
  const apollo = new ApolloServer({ schema, plugins: [logFaults()] });
  await apollo.start();
  closers.push(() => apollo.stop());
  const response = await apollo.executeOperation({ query, variables });
  if (response.body.kind !== 'single') throw new Error('Expected a single result.');
  return response.body.singleResult;
}

/** Runs one operation over a socket of graphql-ws with the hooks of socketFaults, and returns what the client got. */
async function overSocket(query: string, variables?: Record<string, unknown>, operationName?: string) {
  const http = createServer();
  const sockets = new WebSocketServer({ server: http });
  const server = useServer({ schema, ...socketFaults() }, sockets);
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  closers.push(async () => {
    await server.dispose();
    await new Promise<void>((resolve) => sockets.close(() => resolve()));
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  });
  const client = createClient({
    url: `ws://127.0.0.1:${(http.address() as AddressInfo).port}`,
    webSocketImpl: WebSocket,
    retryAttempts: 0,
  });
  const got: unknown[] = [];
  await new Promise<void>((resolve) => {
    client.subscribe(
      { query, variables, operationName },
      {
        next: (value) => got.push(value),
        error: (error) => {
          got.push(error);
          resolve();
        },
        complete: resolve,
      },
    );
  });
  await client.dispose();
  return got;
}

describe('logFaults, over HTTP', () => {
  it('logs one line for an error in a resolver, with the field of the schema and the name of the error only', async () => {
    const lines = captureLog();

    const result = await overHttp('query SECRET_NAME($t: String) { SECRET_ALIAS: broken(text: $t) }', {
      t: 'SECRET',
    });

    expect(result.errors?.[0].extensions?.code).toBe('INTERNAL_SERVER_ERROR');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      'A GraphQL query ended with INTERNAL_SERVER_ERROR in the field broken: TypeError: an unexpected error',
    );
    expect(lines[0]).not.toContain('SECRET');
  });

  it('names the kind of operation', async () => {
    const lines = captureLog();

    await overHttp('mutation { broken }');

    expect(lines).toEqual([
      expect.stringContaining(
        'A GraphQL mutation ended with INTERNAL_SERVER_ERROR in the field broken: Error: an unexpected error',
      ),
    ]);
  });

  it('logs one line for a request with several errors, with the count and the first error', async () => {
    const lines = captureLog();

    await overHttp('{ a: broken b: broken fine }');

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      'A GraphQL query ended with 2 errors INTERNAL_SERVER_ERROR, the first in the field broken: TypeError: an unexpected error',
    );
  });

  it('logs one line for a fault in a list, not one for each item', async () => {
    const lines = captureLog();

    const result = await overHttp('{ items { value } }');

    expect(result.errors).toHaveLength(3);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      'A GraphQL query ended with 3 errors INTERNAL_SERVER_ERROR, the first in the field items: RangeError: an unexpected error',
    );
  });

  it('leaves out the field when it is not at the top of the operation, such as one in a fragment', async () => {
    const lines = captureLog();

    await overHttp('{ ...on Query { broken } }');

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('A GraphQL query ended with INTERNAL_SERVER_ERROR: TypeError: an unexpected error');
  });

  it('logs nothing for a wrong request: an error with a code, a query that does not parse or is not valid', async () => {
    const lines = captureLog();

    await overHttp('{ wrong }');
    await overHttp('{ SECRET');
    await overHttp('{ SECRET }');
    await overHttp('query($t: Int) { broken(text: $t) }', { t: 'SECRET' });

    expect(lines).toEqual([]);
  });

  it('logs nothing for a request that succeeds', async () => {
    const lines = captureLog();

    await overHttp('{ fine }');

    expect(lines).toEqual([]);
  });
});

describe('socketFaults, over the socket', () => {
  it('logs one line for an error in a resolver of a query, with the field and the name of the error only', async () => {
    const lines = captureLog();

    const got = await overSocket(
      'query SECRET_NAME($t: String) { SECRET_ALIAS: broken(text: $t) }',
      { t: 'SECRET' },
      'SECRET_NAME',
    );

    expect(JSON.stringify(got)).toContain('errors');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      'A GraphQL query over the socket ended with INTERNAL_SERVER_ERROR in the field broken: TypeError: an unexpected error',
    );
    expect(lines[0]).not.toContain('SECRET');
  });

  it('logs one line for a fault in a list, with the count', async () => {
    const lines = captureLog();

    await overSocket('{ items { value } }');

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      'A GraphQL query over the socket ended with 3 errors INTERNAL_SERVER_ERROR, the first in the field items: RangeError: an unexpected error',
    );
  });

  it('logs one line for an event of a subscription that fails', async () => {
    const lines = captureLog();

    await overSocket(
      'subscription SECRET_NAME($t: String) { SECRET_ALIAS: brokenEvents(text: $t) }',
      { t: 'SECRET' },
      'SECRET_NAME',
    );

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      'A GraphQL subscription over the socket ended with INTERNAL_SERVER_ERROR in the field brokenEvents: TypeError: an unexpected error',
    );
    expect(lines[0]).not.toContain('SECRET');
  });

  it('logs one line for a stream of a subscription that fails', async () => {
    const lines = captureLog();

    await overSocket(
      'subscription SECRET_NAME($t: String) { SECRET_ALIAS: brokenStream(text: $t) }',
      { t: 'SECRET' },
      'SECRET_NAME',
    );

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      'A GraphQL subscription over the socket ended with INTERNAL_SERVER_ERROR: RangeError: an unexpected error',
    );
    expect(lines[0]).not.toContain('SECRET');
  });

  it('logs one line for a resolver that throws a plain Error', async () => {
    const lines = captureLog();

    await overSocket('mutation { broken }');

    expect(lines).toEqual([
      expect.stringContaining(
        'A GraphQL mutation over the socket ended with INTERNAL_SERVER_ERROR in the field broken: Error: an unexpected error',
      ),
    ]);
  });

  it('logs nothing for a wrong request or one that succeeds', async () => {
    const lines = captureLog();

    await overSocket('{ wrong }');
    await overSocket('{ SECRET');
    await overSocket('{ SECRET }');
    await overSocket('{ fine }');

    expect(lines).toEqual([]);
  });

  it.each([
    ['a missing variable', 'query($i: ID!) { byId(id: $i) }', {}],
    ['a variable of the wrong type', 'query($i: ID!) { byId(id: $i) }', { i: { a: 1 } }],
    ['a wrong enum value', 'query($c: Colour) { colour(c: $c) }', { c: 'SECRET' }],
  ])(
    'logs nothing for %s, and gives the error the code BAD_USER_INPUT, as over HTTP',
    async (_name, query, variables) => {
      const lines = captureLog();

      const got = await overSocket(query, variables);
      const http = await overHttp(query, variables);

      expect(lines).toEqual([]);
      expect(http.errors?.[0].extensions?.code).toBe('BAD_USER_INPUT');
      expect(got).toEqual([{ errors: [expect.objectContaining({ extensions: { code: 'BAD_USER_INPUT' } })] }]);
    },
  );
});
