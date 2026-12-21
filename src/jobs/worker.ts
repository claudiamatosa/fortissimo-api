import { parentPort, workerData } from 'node:worker_threads';
import { EngineError } from '@claudiamatosa/fortissimo-core/engine/types';
import { recordProgramsIn } from '../engines/programs.ts';
import { standInEngines } from '../engines/standIn.ts';
import type { Engines } from '../engines/types.ts';
import { describeError, SERVER_FAULTS } from '../log.ts';
import type { FromWorker, ToWorker, WorkerData } from './runInThread.ts';
import type { RecordingResult } from './types.ts';

const port = parentPort;
if (!port) throw new Error('This file runs in a thread.');
const send = (message: FromWorker, transfer: ArrayBuffer[] = []) => port.postMessage(message, transfer);

/**
 * The real engines, each loaded only when a job of that kind runs, so that a thread of the stand-ins never loads the
 * models, and a sheet job never loads the recording stack.
 */
function realEngines(modelsDir: string): Engines {
  const recording: Engines['recording'] = async (...args) => {
    const { recordingEngine } = await import('../engines/recording.ts');
    return recordingEngine(modelsDir)(...args);
  };
  const sheet: Engines['sheet'] = async (...args) => {
    const { sheetEngine } = await import('../engines/sheet.ts');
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

/** Aborted when the main thread sends `cancel`, so that the engines stop and end the programs they started. */
const stopping = new AbortController();

async function main({ engine, modelsDir, input, programs }: WorkerData): Promise<void> {
  recordProgramsIn(programs);
  try {
    const engines = engine === 'real' ? realEngines(modelsDir) : standInEngines;
    const onUpdate: Parameters<Engines['sheet']>[1] = (update) => send({ type: 'update', update });
    const { signal } = stopping;
    if (input.kind === 'recording') {
      const result = await engines.recording(input.file, onUpdate, signal);
      const transfer = transferable(result);
      send({ type: 'result', result }, transfer);
    } else {
      send({ type: 'result', result: await engines.sheet(input.files, onUpdate, signal) });
    }
  } catch (error) {
    const reason = error instanceof EngineError ? error.reason : 'failed';
    // The cause goes to the log of the main thread, only for a fault of the server: an error of a file can hold what
    // the file holds, such as the text of ffprobe.
    send({ type: 'error', reason, ...(SERVER_FAULTS.includes(reason) && { cause: describeError(error) }) });
  }
}

// The listener also keeps the thread alive while an engine waits for something that is not a handle of this thread.
// The thread ends when the job does, and the other side ends it.
port.on('message', (message: unknown) => {
  if ((message as ToWorker | null)?.type === 'cancel') stopping.abort(new Error('The job was cancelled.'));
});
void main(workerData as WorkerData);
