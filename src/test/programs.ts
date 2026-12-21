import { execFileSync } from 'node:child_process';

/**
 * The process IDs of the programs that this process started and that still run. A program that has ended but that no
 * thread has waited for (a zombie, state `Z`) holds no memory and runs nothing, so it is left out: a program that the
 * main thread ends after the thread that started it has ended stays a zombie until the process exits.
 */
export function runningPrograms(): number[] {
  let pids: string[];
  try {
    pids = execFileSync('pgrep', ['-P', String(process.pid)], { encoding: 'utf8' })
      .trim()
      .split('\n');
  } catch {
    // pgrep ends with 1 when there is no match.
    return [];
  }
  return pids
    .filter((pid) => {
      try {
        return !execFileSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' }).trim().startsWith('Z');
      } catch {
        // ps ends with 1 when the program has gone in the meantime.
        return false;
      }
    })
    .map(Number);
}

/** Waits until `done` is true, for at most `timeoutMs`, and fails the test otherwise. */
export async function until(done: () => boolean, timeoutMs = 5000): Promise<void> {
  const limit = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > limit) throw new Error('The condition was not met in time.');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
