import { parentPort, workerData } from 'node:worker_threads';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';
import { standInEngines } from '../engines/standIn.ts';
import type { Engines } from '../engines/types.ts';
import type { FromWorker, WorkerData } from './runInThread.ts';
import type { RecordingResult } from './types.ts';

const port = parentPort;
if (!port) throw new Error('This file runs in a thread.');
const send = (message: FromWorker, transfer: ArrayBuffer[] = []) => port.postMessage(message, transfer);

/**
 * The real engines, each loaded only when a job of its kind runs, so that a thread of the stand-ins never loads the
 * models, and a sheet job never loads the recording stack. The sheet engine is made by a later part, so it is found by
 * a path that is built here, not seen by the compiler, and a sheet job fails until it exists.
 */
function realEngines(modelsDir: string): Engines {
  const recording: Engines['recording'] = async (...args) => {
    const { recordingEngine } = await import('../engines/recording.ts');
    return recordingEngine(modelsDir)(...args);
  };
  const sheet: Engines['sheet'] = async (...args) => {
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    let sheetEngine: (dir: string) => Engines['sheet'];
    try {
      ({ sheetEngine } = await import(new URL(`../engines/sheet.${extension}`, import.meta.url).href));
    } catch {
      throw new EngineError('failed', 'There is no sheet engine yet.');
    }
    return sheetEngine(modelsDir)(...args);
  };
  return { recording, sheet };
}

/** The backing is moved to the other thread, not copied. */
function transferable(result: RecordingResult): ArrayBuffer[] {
  const { backing } = result;
  if (backing.byteOffset !== 0 || backing.byteLength !== backing.buffer.byteLength) {
    result.backing = backing.slice();
  }
  return [result.backing.buffer as ArrayBuffer];
}

async function main({ engine, modelsDir, input }: WorkerData): Promise<void> {
  try {
    const engines = engine === 'real' ? realEngines(modelsDir) : standInEngines;
    const onUpdate: Parameters<Engines['sheet']>[1] = (update) => send({ type: 'update', update });
    // The thread is ended from outside, so there is nothing to abort from in here.
    const signal = new AbortController().signal;
    if (input.kind === 'recording') {
      const result = await engines.recording(input.file, onUpdate, signal);
      const transfer = transferable(result);
      send({ type: 'result', result }, transfer);
    } else {
      send({ type: 'result', result: await engines.sheet(input.files, onUpdate, signal) });
    }
  } catch (error) {
    send({ type: 'error', reason: error instanceof EngineError ? error.reason : 'failed' });
  }
}

// A listener keeps the thread alive while an engine waits for something that is not a handle of this thread.
// The thread ends when the job does, and the other side ends it.
port.on('message', () => {});
void main(workerData as WorkerData);
