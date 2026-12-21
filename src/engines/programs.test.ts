import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { runningPrograms, until } from '../test/programs.ts';
import { endPrograms, newProgramList, recordProgramsIn, track } from './programs.ts';

const start = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });

describe('the list of programs', () => {
  afterEach(() => {
    for (const pid of runningPrograms()) process.kill(pid, 'SIGKILL');
  });

  it('holds the ID of a program while it runs, and not after it has ended', async () => {
    const list = newProgramList();
    recordProgramsIn(list);
    const program = start();
    track(program);
    expect([...list].filter(Boolean)).toEqual([program.pid]);
    program.kill('SIGKILL');
    await once(program, 'exit');
    expect([...list].filter(Boolean)).toEqual([]);
  });

  it('ends every program in the list, and empties it', async () => {
    const list = newProgramList();
    recordProgramsIn(list);
    const program = start();
    track(program);
    expect(runningPrograms()).toContain(program.pid);
    endPrograms(list);
    expect([...list].filter(Boolean)).toEqual([]);
    await until(() => !runningPrograms().includes(program.pid as number));
  });

  it('ends a program for which there is no room, and throws', () => {
    const list = newProgramList();
    recordProgramsIn(list);
    list.fill(1);
    const program = start();
    expect(() => track(program)).toThrow('Too many programs');
    expect(program.killed).toBe(true);
  });
});
