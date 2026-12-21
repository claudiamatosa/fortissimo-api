import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ApolloServer } from '@apollo/server';
import { ApolloServerPluginLandingPageDisabled } from '@apollo/server/plugin/disabled';
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer';
import { ApolloServerPluginLandingPageLocalDefault } from '@apollo/server/plugin/landingPage/default';
import { expressMiddleware } from '@as-integrations/express5';
import { SHEET_LIMITS } from '@claudiamatosa/fortissimo-core/sheet/limits';
import { makeExecutableSchema } from '@graphql-tools/schema';
import cors from 'cors';
import express, { type ErrorRequestHandler } from 'express';
import { useServer } from 'graphql-ws/use/ws';
import { WebSocketServer } from 'ws';
import type { Config } from './config.ts';
import { openFileStore } from './files/fileStore.ts';
import { fileRoutes } from './files/routes.ts';
import { hasKey, requireKey } from './graph/access.ts';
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
}

export interface RunningServer {
  url: string;
  close(): Promise<void>;
}

/** True when the host of the origin is the host that the request was sent to. */
function sameHost(origin: string, host: string | undefined): boolean {
  try {
    return host !== undefined && new URL(origin).host === host;
  } catch {
    return false;
  }
}

// An error that Express meets, such as a body that is not JSON, is answered in short, with no stack. A fault of the
// server (500) is logged with the cause, and the rest of the body is not read.
const answerError: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
  if (status === 500) {
    log(`${req.method} ${req.path} ended with 500: ${describeError(error)}`);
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
  const http = createHttpServer(app);
  const sockets = new WebSocketServer({
    server: http,
    path: '/graphql',
    maxPayload: 100 * 1024,
    // A browser sends Origin, and a page of another site must not open the socket. A program sends none.
    // A page served by this server, such as the Sandbox, has the host of the request as the host of the origin.
    verifyClient: ({ origin, req }, done) => {
      if (!origin || config.allowedOrigins.includes(origin) || sameHost(origin, req.headers.host)) done(true);
      else done(false, 403, 'Forbidden');
    },
  });
  const socketServer = useServer(
    {
      schema,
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
    // main.ts closes everything on a signal; Apollo Server would stop alone and then end the process.
    stopOnTerminationSignals: false,
    plugins: [
      ApolloServerPluginDrainHttpServer({ httpServer: http }),
      config.sandbox
        ? ApolloServerPluginLandingPageLocalDefault({ embed: true })
        : ApolloServerPluginLandingPageDisabled(),
    ],
  });
  await apollo.start();

  // A list with no origin sends no CORS header at all.
  app.use(cors({ origin: config.allowedOrigins }));
  app.use(requireKey(config.apiKey));
  app.use(fileRoutes(files, fileBytes));
  app.use('/graphql', express.json({ limit: '100kb' }), expressMiddleware(apollo));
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
