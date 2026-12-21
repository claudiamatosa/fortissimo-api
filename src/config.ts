export interface Config {
  /** Port the server listens on (PORT). */
  port: number;
  /** Folder for uploads and results (DATA_DIR). */
  dataDir: string;
  /** Folder for the audio and sheet music models (MODELS_DIR). */
  modelsDir: string;
  /** Minutes a finished job and the files of the job are kept (KEEP_MINUTES). */
  keepMinutes: number;
  /** Jobs that may wait for a turn (MAX_QUEUE). */
  maxQueue: number;
  /** Bytes of all the uploads that wait for a job or are used by a job that has not ended, together (MAX_WAITING_BYTES). */
  maxWaitingBytes: number;
  /** Minutes a job may run before it ends as FAILED with `failed` (MAX_JOB_MINUTES). */
  maxJobMinutes: number;
  /** Key that requests must carry; none means open (API_KEY). */
  apiKey?: string;
  /** Origins that may call the API from a browser (ALLOWED_ORIGINS, comma separated). */
  allowedOrigins: string[];
  /** True unless NODE_ENV is 'production'. */
  sandbox: boolean;
  /** 'stand-in' replaces the models with fixed results (ENGINE). */
  engine: 'real' | 'stand-in';
}

type Env = Record<string, string | undefined>;

/** The most minutes of a timer: Node runs a timer of more than 2^31 - 1 milliseconds after 1 millisecond. */
const MOST_MINUTES = Math.floor((2 ** 31 - 1) / 60_000);

function whole(env: Env, name: string, fallback: number, least: number, most = Number.MAX_SAFE_INTEGER): number {
  const value = env[name];
  if (value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value.trim()) || number < least || number > most) {
    const range = most === Number.MAX_SAFE_INTEGER ? `of at least ${least}` : `from ${least} to ${most}`;
    throw new Error(`${name} must be a whole number ${range}, not "${value}"`);
  }
  return number;
}

function text(env: Env, name: string, fallback: string): string {
  const value = env[name];
  return value === undefined || value === '' ? fallback : value;
}

export function readConfig(env: Env): Config {
  const engine = text(env, 'ENGINE', 'real');
  if (engine !== 'real' && engine !== 'stand-in') {
    throw new Error(`ENGINE must be "real" or "stand-in", not "${engine}"`);
  }
  return {
    port: whole(env, 'PORT', 4000, 0, 65535),
    dataDir: text(env, 'DATA_DIR', './data'),
    modelsDir: text(env, 'MODELS_DIR', './models'),
    keepMinutes: whole(env, 'KEEP_MINUTES', 60, 1, MOST_MINUTES),
    maxQueue: whole(env, 'MAX_QUEUE', 10, 1),
    maxWaitingBytes: whole(env, 'MAX_WAITING_BYTES', 2 * 1024 ** 3, 200 * 1024 ** 2),
    maxJobMinutes: whole(env, 'MAX_JOB_MINUTES', 120, 1, MOST_MINUTES),
    apiKey: env.API_KEY === '' ? undefined : env.API_KEY,
    allowedOrigins: (env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin !== ''),
    sandbox: env.NODE_ENV !== 'production',
    engine,
  };
}
