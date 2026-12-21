import type { FailureReason } from '@claudiamatosa/fortissimo-core/engine/types';

/**
 * The failure reasons that are faults of the server, for which the cause of the failure is logged. The other reasons
 * are faults of the file, and are logged without a cause, because the cause can hold what the file holds.
 */
export const SERVER_FAULTS: readonly FailureReason[] = ['failed', 'download', 'reading-download'];

/** The name and the message of an error, and the code or the message of the cause, for the log. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const text = `${error.name}: ${error.message}`;
  const { cause } = error;
  if (cause === undefined) return text;
  const code = (cause as NodeJS.ErrnoException).code;
  return `${text} (cause: ${typeof code === 'string' ? code : describeError(cause)})`;
}

/** Writes one line of the log. */
export type LogWriter = (line: string) => void;

const toStandardError: LogWriter = (line) => {
  process.stderr.write(`${line}\n`);
};

let writer = toStandardError;

/** The most characters of one entry, after the time. */
const MOST = 500;

/**
 * Writes one entry to standard error, with the time in front. Control characters become spaces, so that an entry is
 * always one line, and the entry is cut at 500 characters. Never log what a file holds, a file name from a client or a
 * key.
 */
export function log(text: string): void {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes
  const line = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').slice(0, MOST);
  writer(`${new Date().toISOString()} ${line}`);
}

/** Replaces where the log is written, for tests. Without a writer, the log goes to standard error again. */
export function setLogWriter(next?: LogWriter): void {
  writer = next ?? toStandardError;
}
