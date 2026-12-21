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
