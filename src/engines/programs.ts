import type { ChildProcess } from 'node:child_process';

/** Room for the process IDs of the programs that one job runs at the same time: ffprobe and ffmpeg run one by one. */
const SLOTS = 16;

/**
 * A list of process IDs in memory that two threads share. The thread of a job writes the ID of each program it starts
 * and clears it when the program has ended. A program does not end with the thread that started it, so the main thread
 * reads the list once the thread has ended, whatever way it ended, and ends the programs that are left. Shared memory
 * is written at once, so the list is right also when the thread crashed and could send nothing.
 */
export type ProgramList = Int32Array;

export const newProgramList = (): ProgramList => new Int32Array(new SharedArrayBuffer(SLOTS * 4));

let list: ProgramList | undefined;

/** Makes `track` write to this list. The thread of a job calls it first. */
export function recordProgramsIn(shared: ProgramList): void {
  list = shared;
}

/**
 * Writes the ID of a program that has started to the list, and clears it when the program has ended. Outside the thread
 * of a job there is no list, and nothing is written. A program for which there is no room is ended at once.
 */
export function track(program: ChildProcess): void {
  const { pid } = program;
  const shared = list;
  if (pid === undefined || !shared) return;
  for (let slot = 0; slot < shared.length; slot++) {
    if (Atomics.compareExchange(shared, slot, 0, pid) !== 0) continue;
    program.once('exit', () => Atomics.compareExchange(shared, slot, pid, 0));
    return;
  }
  program.kill('SIGKILL');
  throw new Error('Too many programs run at once.');
}

/** Ends every program that is still in the list, and empties it. Call it only after the thread has ended. */
export function endPrograms(shared: ProgramList): void {
  for (let slot = 0; slot < shared.length; slot++) {
    const pid = Atomics.exchange(shared, slot, 0);
    if (pid === 0) continue;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // It has ended already.
    }
  }
}
