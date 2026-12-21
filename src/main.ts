import { readConfig } from './config.ts';
import { createServer } from './server.ts';

const config = readConfig(process.env);
const server = await createServer(config);
console.log(`fortissimo-api is listening on port ${new URL(server.url).port}, on every network interface`);

const stop = () => {
  server.close().then(
    () => process.exit(0),
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    },
  );
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
