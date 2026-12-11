// Computes bands of the CPU render path (./pool.ts) in doubles. A job message replaces the job and
// drops its queued bands; the band in progress gives way to incoming messages every SLICE_MS and is
// abandoned once a newer job arrived.
import { makeCalc } from '../../fractol/calc';
import type { CpuJob } from './pool';
import { TileCalc, type TileTask } from './tiles';

export interface JobRequest {
  type: 'job';
  serial: number;
  job: CpuJob;
}

/** Band `band` of pass `pass` of job `serial`. */
export interface TaskRequest extends TileTask {
  type: 'task';
  serial: number;
  pass: number;
  band: number;
}

export type WorkerRequest = JobRequest | TaskRequest;

export interface TileReply {
  serial: number;
  pass: number;
  band: number;
  /** One calc result per texel of the band (its buffer is transferred). */
  data: Float32Array;
  /** Time from the start of the band to its end, ms. */
  ms: number;
}

export interface ErrorReply {
  serial: number;
  error: string;
}

export type WorkerReply = TileReply | ErrorReply | { ready: true };

/** Target time between yields; a calc already in progress is not interrupted. */
const SLICE_MS = 8;

let current: { serial: number; tiles: TileCalc } | null = null;
/** Bands of the current job, oldest first. */
const queue: TaskRequest[] = [];
let running = false;
const yieldChannel = new MessageChannel();
let resumeAfterYield: (() => void) | null = null;
yieldChannel.port1.onmessage = () => resumeAfterYield?.();

/** Yields to the worker's event loop so it can receive newer jobs. */
function yieldToMessages(): Promise<void> {
  return new Promise((resolve) => {
    resumeAfterYield = resolve;
    yieldChannel.port2.postMessage(null);
  });
}

function fail(serial: number, error: unknown): void {
  current = null;
  queue.length = 0;
  const reply: ErrorReply = { serial, error: error instanceof Error ? (error.stack ?? error.message) : String(error) };
  postMessage(reply);
}

async function run(): Promise<void> {
  running = true;
  let sliceEnd = performance.now() + SLICE_MS;
  while (current && queue.length > 0) {
    const job = current;
    const task = queue.shift()!;
    const start = performance.now();
    const data = new Float32Array(task.width * task.rows);
    let next = 0;
    try {
      while ((next = job.tiles.compute(task, data, next, sliceEnd)) < data.length) {
        await yieldToMessages();
        sliceEnd = performance.now() + SLICE_MS;
        if (current !== job) break;
      }
    } catch (error) {
      fail(task.serial, error);
      break;
    }
    if (current !== job) continue;
    const reply: TileReply = { serial: task.serial, pass: task.pass, band: task.band, data, ms: performance.now() - start };
    postMessage(reply, { transfer: [data.buffer] });
    if (performance.now() >= sliceEnd) {
      await yieldToMessages();
      sliceEnd = performance.now() + SLICE_MS;
    }
  }
  running = false;
}

onmessage = (event: MessageEvent<WorkerRequest>) => {
  const message = event.data;
  if (message.type === 'job') {
    queue.length = 0;
    const { job } = message;
    try {
      current = { serial: message.serial, tiles: new TileCalc(job, makeCalc(job.formula, job.maxIter, job.colorint)) };
    } catch (error) {
      fail(message.serial, error);
    }
    return;
  }
  if (message.serial !== current?.serial) return;
  queue.push(message);
  if (!running) void run();
};

postMessage({ ready: true } satisfies WorkerReply);
