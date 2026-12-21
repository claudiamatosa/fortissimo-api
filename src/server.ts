import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ApolloServer } from '@apollo/server';
import {
  ApolloServerPluginLandingPageDisabled,
  ApolloServerPluginSchemaReportingDisabled,
  ApolloServerPluginUsageReportingDisabled,
} from '@apollo/server/plugin/disabled';
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer';
import { ApolloServerPluginLandingPageLocalDefault } from '@apollo/server/plugin/landingPage/default';
import { expressMiddleware } from '@as-integrations/express5';
import { SHEET_LIMITS } from '@claudiamatosa/fortissimo-core/sheet/limits';
import { makeExecutableSchema } from '@graphql-tools/schema';
import cors from 'cors';
import express, { type ErrorRequestHandler, type Request } from 'express';
import { specifiedRules, validate } from 'graphql';
import { useServer } from 'graphql-ws/use/ws';
import { WebSocketServer } from 'ws';
import { arrival } from './arrival.ts';
import type { Config } from './config.ts';
import { openFileStore } from './files/fileStore.ts';
import { fileRoutes } from './files/routes.ts';
import { hasKey, originAllowed, requireKey, requireOrigin } from './graph/access.ts';
import { aliasLimit } from './graph/aliasLimit.ts';
import { logFaults, socketFaults } from './graph/logFaults.ts';
import { createResolvers } from './graph/resolvers.ts';
import { typeDefs } from './graph/schema.ts';
import { createQueue, type Run } from './jobs/queue.ts';
import { runInThread } from './jobs/runInThread.ts';
import { describeError, log } from './log.ts';

export interface Parts {
  /** Runs a job. Without it, each job runs in a separate thread. */
  run?: Run;
  /** The largest upload, in bytes, in place of the 200 MB of the limits. For tests. */
  fileBytes?: number;
  /** The most uploads that may wait for a job at once, in place of the 200 of the limits. For tests. */
  waitingFiles?: number;
  /** The address to listen on, in place of every network interface. For tests. */
  host?: string;
  /** The time an upload may take to arrive, in milliseconds, in place of 60 minutes. For tests. */
  uploadMs?: number;
  /** The time any other request may take to arrive, in milliseconds, in place of 5 minutes. For tests. */
  requestMs?: number;
}

/** An upload of 200 MB in 60 minutes needs about 0.5 Mbit/s. */
const UPLOAD_MS = 60 * 60_000;
/** Every request starts with the default of Node; only an upload that passed the checks gets `UPLOAD_MS`. */
const REQUEST_MS = 300_000;

export interface RunningServer {
  url: string;
  close(): Promise<void>;
}

/**
 * The request as it is written in the log: the method and the pattern of the route that matched, such as `POST /files`, never
 * the path, which a client chooses.
 */
const requestOf = (req: Request): string => {
  const route = (req.route as { path?: unknown } | undefined)?.path;
  return typeof route === 'string' ? `${req.method} ${route}` : `A ${req.method} request`;
};

// An error inside Express, such as a body that is not JSON, gets a short response, with no stack. A fault of the
// server (500) is logged with the cause, and the rest of the body is not read. An error after the response started
// ends the connection, with one line in the log: the default handler of Express would print the stack.
export const answerError: ErrorRequestHandler = (error, req, res, _next) => {
  if (res.headersSent) {
    log(`${requestOf(req)} ended with an error after the response started: ${describeError(error)}`);
    req.socket.destroy();
    return;
  }
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
  if (status === 500) {
    log(`${requestOf(req)} ended with 500: ${describeError(error)}`);
    res.set('Connection', 'close');
  }
  res.status(status).json({ error: status === 500 ? 'Something went wrong.' : 'The request cannot be read.' });
};

export async function createServer(config: Config, parts: Parts = {}): Promise<RunningServer> {
  const fileBytes = parts.fileBytes ?? SHEET_LIMITS.fileBytes;
  const files = await openFileStore(config.dataDir, {
    keepMinutes: config.keepMinutes,
    waiting: parts.waitingFiles ?? SHEET_LIMITS.files,
    maxBytes: config.maxWaitingBytes,
  });
  const queue = createQueue({
    run: parts.run ?? runInThread(config.engine, config.modelsDir),
    files,
    maxQueue: config.maxQueue,
    keepMinutes: config.keepMinutes,
    maxJobMinutes: config.maxJobMinutes,
  });

  const schema = makeExecutableSchema({ typeDefs, resolvers: createResolvers({ config, queue, files, fileBytes }) });
  const app = express();
  app.disable('x-powered-by');
  const uploadMs = parts.uploadMs ?? UPLOAD_MS;
  // arrival.ts gives each request the time it has. The limit of Node, which is for every request alike, is set to the
  // longest of them, as a second guard; Node checks it at this interval: 30 seconds, or less for a short limit in a test.
  const http = createHttpServer(
    { requestTimeout: uploadMs, connectionsCheckingInterval: Math.min(30_000, uploadMs) },
    app,
  );
  const sockets = new WebSocketServer({
    server: http,
    path: '/graphql',
    maxPayload: 100 * 1024,
    // A page of another site must not open the socket. The rule is the one of /files (see originAllowed).
    verifyClient: ({ origin, req }, done) => {
      if (originAllowed(origin, req.headers.host, config.allowedOrigins)) done(true);
      else done(false, 403, 'Forbidden');
    },
  });
  const socketServer = useServer(
    {
      schema,
      // graphql-ws validates apart from Apollo Server, with the same rules as Apollo Server below.
      validate: (schema, document) => validate(schema, document, [...specifiedRules, aliasLimit]),
      // A fault in a resolver has one line in the log, as over HTTP (see logFaults.ts).
      ...socketFaults(),
      // The key of a socket comes in the first message, because a browser can't set a header on a socket.
      onConnect: ({ connectionParams }) =>
        config.apiKey === undefined || hasKey(connectionParams?.authorization, config.apiKey),
    },
    sockets,
  );

  // CSRF protection of Apollo Server stays on, which is the default.
  const apollo = new ApolloServer({
    schema,
    includeStacktraceInErrorResponses: config.sandbox,
    // The design keeps introspection on, also in production, where Apollo Server would turn it off: the schema is
    // public anyway, and tools that build types from the server need it. The socket has it on too.
    introspection: true,
    // At most 30 aliases of one field: each copy is in the response (see aliasLimit.ts).
    validationRules: [aliasLimit],
    // main.ts closes everything on a signal; Apollo Server would stop alone and then end the process.
    stopOnTerminationSignals: false,
    plugins: [
      ApolloServerPluginDrainHttpServer({ httpServer: http }),
      // The server contacts nothing but the pinned models, also when APOLLO_KEY is in the environment.
      ApolloServerPluginUsageReportingDisabled(),
      ApolloServerPluginSchemaReportingDisabled(),
      // A fault of the server in a resolver is INTERNAL_SERVER_ERROR with the status 200: one line in the log for each.
      logFaults(),
      config.sandbox
        ? ApolloServerPluginLandingPageLocalDefault({ embed: true })
        : ApolloServerPluginLandingPageDisabled(),
    ],
  });
  await apollo.start();

  // A list with no origin sends no CORS header at all.
  app.use(arrival(parts.requestMs ?? REQUEST_MS));
  app.use(cors({ origin: config.allowedOrigins }));
  // /graphql has the CSRF protection of Apollo Server instead, which a page of another site can't pass.
  app.use('/files', requireOrigin(config.allowedOrigins));
  app.use(requireKey(config.apiKey));
  app.use(fileRoutes(files, fileBytes, uploadMs));
  app.use('/graphql', express.json({ limit: '100kb' }), expressMiddleware(apollo));
  // A route that does not exist responds at once. The 404 of Express waits for the whole body first, and then fails
  // with an uncaught exception when the time limit of arrival.ts has already responded.
  app.use((_req, res) => {
    res.status(404).json({ error: 'There is no such route.' });
  });
  app.use(answerError);

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(config.port, parts.host, resolve);
  });
  const { port } = http.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      // Every step runs, also when an earlier one fails; the first error is thrown at the end.
      const errors: unknown[] = [];
      const step = async (work: () => Promise<unknown>) => {
        try {
          await work();
        } catch (error) {
          errors.push(error);
        }
      };
      await step(async () => socketServer.dispose());
      for (const client of sockets.clients) client.terminate();
      await step(() => new Promise<void>((resolve) => sockets.close(() => resolve())));
      http.closeAllConnections();
      await step(
        () => new Promise<void>((resolve, reject) => http.close((error) => (error ? reject(error) : resolve()))),
      );
      await step(() => queue.close());
      await step(() => files.close());
      await step(() => apollo.stop());
      if (errors.length > 0) throw errors[0];
    },
  };
}
