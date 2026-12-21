import { EngineError, type FailureReason } from '@claudiamatosa/fortissimo-core/engine/types';

/**
 * The failure reasons that are faults of the server, for which the cause of the failure is logged. The other reasons
 * are faults of the file, and are logged without a cause, because the cause can hold what the file holds.
 */
export const SERVER_FAULTS: readonly FailureReason[] = ['failed', 'download', 'reading-download'];

/** A code of Node, such as `EACCES` or `ERR_WORKER_OUT_OF_MEMORY`: a fixed word, never text of a file. */
const NODE_CODE = /^[A-Z][A-Z0-9_]*$/;

/**
 * An error for the log, with nothing of an upload in it. The message of an error can hold text of what it failed on, such
 * as text of a page in an error of a parser, or a path. So only these are written:
 *
 * - an EngineError of a fault of the server (`failed`, `download`, `reading-download`): the message, which is a fixed
 *   text of this repository;
 * - a system error: the code and the call, such as `EACCES open`, never the path or the message;
 * - any other error: the name, the code when it is a code of Node, and "an unexpected error".
 *
 * The cause of an error is described in the same way.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return 'an unexpected error';
  const { code, syscall } = error as NodeJS.ErrnoException;
  const knownCode = typeof code === 'string' && NODE_CODE.test(code) ? code : undefined;
  if (knownCode && typeof syscall === 'string') return `${knownCode} ${syscall.split(' ')[0]}`;
  const name = /^[A-Za-z]+$/.test(error.name) ? error.name : 'Error';
  const text =
    error instanceof EngineError && SERVER_FAULTS.includes(error.reason)
      ? `${name}: ${error.message}`
      : `${name}${knownCode ? ` ${knownCode}` : ''}: an unexpected error`;
  return error.cause === undefined ? text : `${text} (cause: ${describeError(error.cause)})`;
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
