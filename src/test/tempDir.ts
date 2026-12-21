import { mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';

/** A new folder inside `.tmp` of the repository, which a fresh clone does not have until something makes it. */
export async function tempDir(prefix: string): Promise<string> {
  const root = join(import.meta.dirname, '../../.tmp');
  await mkdir(root, { recursive: true });
  return mkdtemp(join(root, prefix));
}
