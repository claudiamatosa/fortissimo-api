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

export interface Parts {
  /** Runs a job. Without it, each job runs in a thread of its own. */
  run?: Run;
  /** The largest upload, in bytes, in place of the 200 MB of the limits. For tests. */
  fileBytes?: number;
  /** The most uploads that may wait for a job at once, in place of the 200 of the limits. For tests. */
  waitingFiles?: number;
}

export interface RunningServer {
  url: string;
  close(): Promise<void>;
}

// An error that Express meets, such as a body that is not JSON, is answered in short, with no stack.
const answerError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
  res.status(status).json({ error: status === 500 ? 'Something went wrong.' : 'The request cannot be read.' });
};

export async function createServer(config: Config, parts: Parts = {}): Promise<RunningServer> {
  const fileBytes = parts.fileBytes ?? SHEET_LIMITS.fileBytes;
  const files = await openFileStore(config.dataDir, {
    keepMinutes: config.keepMinutes,
    waiting: parts.waitingFiles ?? SHEET_LIMITS.files,
  });
  const queue = createQueue({
    run: parts.run ?? runInThread(config.engine, config.modelsDir),
    files,
    maxQueue: config.maxQueue,
    keepMinutes: config.keepMinutes,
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
    verifyClient: ({ origin }, done) => {
      if (!origin || config.allowedOrigins.includes(origin)) done(true);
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

  // CSRF protection of Apollo Server stays on, which is its default.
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
    http.listen(config.port, resolve);
  });
  const { port } = http.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      await socketServer.dispose();
      for (const client of sockets.clients) client.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      await queue.close();
      await files.close();
      await apollo.stop();
    },
  };
}
