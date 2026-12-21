import { readConfig } from './config.ts';
import { describeError, log } from './log.ts';
import { createServer } from './server.ts';

const config = readConfig(process.env);
const server = await createServer(config);
log(`fortissimo-api is listening on port ${new URL(server.url).port}, on every network interface`);

const stop = () => {
  server.close().then(
    () => process.exit(0),
    (error: unknown) => {
      log(`The server could not be closed: ${describeError(error)}`);
      process.exit(1);
    },
  );
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
