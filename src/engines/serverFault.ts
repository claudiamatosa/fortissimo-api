import { EngineError, type FailureReason } from '@claudiamatosa/fortissimo-core/engine/types';
import { log } from '../log.ts';

/** The text code of a Node error, such as `EACCES`, or undefined. */
export const codeOf = (error: unknown): string | undefined => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
};

/**
 * The error for a fault of the server and not of the file, such as no permission, no room, no memory or a program that
 * can't be started: `failed`, with the error as the cause, and a line in the log with the code only, never with what a file
 * holds.
 */
export function serverFault(error: unknown, what: string): EngineError {
  log(`${what}: ${codeOf(error) ?? 'unknown error'}`);
  const failure = new EngineError('failed', `${what}.`);
  failure.cause = error;
  return failure;
}

/**
 * The error for an upload that could not be opened, in both engines. An upload that is not there, or is a folder, is a
 * bad upload, with the reason of the engine for that (`unreadable` for sheet music, `unsupported` for a recording).
 * Anything else, such as no permission, is a fault of the server (see `serverFault`).
 */
export function openError(error: unknown, badUpload: FailureReason): EngineError {
  const code = codeOf(error);
  if (code === 'ENOENT' || code === 'EISDIR') return new EngineError(badUpload, 'A file could not be opened.');
  return serverFault(error, 'A file of an upload could not be opened');
}
