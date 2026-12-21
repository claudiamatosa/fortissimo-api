import { readFileSync } from 'node:fs';
import type { FailureReason } from '@claudiamatosa/fortissimo-core/engine/types';

/**
 * The schema file sits at the root of the repository, two folders above this file both in `src/graph` and in
 * `dist/graph`.
 */
export const typeDefs: string = readFileSync(new URL('../../schema.graphql', import.meta.url), 'utf8');

/** The failure reasons of fortissimo-core that can happen on a server, in the order of the `FailureReason` enum. */
export const SERVER_REASONS: readonly FailureReason[] = [
  'unsupported',
  'download',
  'no-melody',
  'no-music',
  'time-signature',
  'no-beat',
  'unreadable',
  'too-long',
  'sound',
  'reading-download',
  'too-large',
  'failed',
];

/** The name of a reason, a step or a level as a GraphQL enum value: `no-melody` is `NO_MELODY`, `readingTools` is `READING_TOOLS`. */
export function toEnumName(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/-/g, '_')
    .toUpperCase();
}

/** The value in `values` that has this enum name, or undefined when none has. */
export function fromEnumName<T extends string>(values: readonly T[], name: string): T | undefined {
  return values.find((value) => toEnumName(value) === name);
}
