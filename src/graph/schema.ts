import { readFileSync } from 'node:fs';
import type { FailureReason } from '@claudiamatosa/fortissimo-core/engine/types';

/** The files of the schema, in the order of the reference on the documentation site. */
export const SCHEMA_FILES = ['schema.graphql', 'job.graphql', 'score.graphql', 'limits.graphql'] as const;

/**
 * The whole schema as one text. The files are in the `schema` folder beside this file. `npm run build` copies the folder
 * to `dist/graph`, because the compiler copies only TypeScript.
 */
export const typeDefs: string = SCHEMA_FILES.map((file) =>
  readFileSync(new URL(`./schema/${file}`, import.meta.url), 'utf8'),
).join('\n');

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
