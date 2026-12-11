// The CPU render path: one calc result per screen pixel, in doubles, computed by a pool of workers
// (./cpu.worker.ts) for the formulas float32 on the GPU cannot draw. Each finer pass reuses samples
// of the one before (see ./tiles.ts), and a long pass shows its progress.
import type { Formula } from '../../fractol/types';
import type { JobRequest, TaskRequest, WorkerReply } from './cpu.worker';
import { computedSamples, passSize, planPasses, upsample, writeTile, type CpuView, type PassPlan } from './tiles';

export interface CpuJob extends CpuView {
  /** Passed to makeCalc (src/fractol/calc.ts). */
  formula: Formula;
  maxIter: number;
  colorint: number;
}

export interface CpuFrame {
  /** The value render() returned for this job. */
  serial: number;
  /**
   * One calc result per pixel, row-major, row 0 = BOTTOM screen row (WebGL texture order). Owned by
   * the receiver: the CPU path never writes it after delivering it.
   */
  data: Float32Array;
  /** Size of `data`; smaller than the job's for coarse passes: ceil(job size / step). */
  width: number;
  height: number;
  /** Screen pixels per texel: texel (k, l) holds the screen pixel (k step + o, l step + o), o = sampleOffset(step) of ./tiles.ts. */
  step: number;
  /** True: full size and complete. */
  final: boolean;
  /** Time since render(), ms. */
  ms: number;
}

export interface CpuPath {
  /** Starts this job and abandons the one in progress; returns the job's serial. */
  render(job: CpuJob): number;
  /** Every pass of the current job when complete, and its progress while a pass is long (see PROGRESS_MS). */
  onFrame: ((frame: CpuFrame) => void) | null;
  /** Called after a worker failure ends the current job. */
  onError: (() => void) | null;
  /** True from render() until the final frame (or a worker failure). */
  readonly busy: boolean;
  dispose(): void;
}

/** Bands posted ahead to each worker, so that it never waits for the main thread between two. */
const PREFETCH = 2;
/**
 * The coarsest pass is 1/MIN_COARSEST of the size, or coarser (up to 1/MAX_COARSEST) when the average
 * cost per sample says it would take longer than FIRST_PASS_MS. Half a 60 Hz display frame: bands
 * costlier than the average (the inside of a set) still finish before a camera in motion asks for the
 * next job, so that something is shown while it moves.
 */
const MIN_COARSEST = 8;
/** The bootstrap worker can finish this preview alone while the rest of the pool loads. */
const COLD_COARSEST = 32;
const MAX_COARSEST = 64;
const FIRST_PASS_MS = 8;
/**
 * A band takes about BAND_MS on one worker at the measured cost per sample, between one row and
 * BAND_TEXELS texels: the end of a pass waits for one band per worker at most, and bands of a slow
 * formula still come back often enough to show the progress.
 */
const BAND_MS = 25;
const BAND_TEXELS = 8192;
/** A pass still incomplete this long after the last delivered frame delivers its progress (texels not yet computed show the previous pass). */
const PROGRESS_MS = 200;

interface Slot {
  worker: Worker;
  ready: boolean;
  /** Bands of the current job posted to this worker and not answered yet. */
  inFlight: number;
}

interface Pass {
  plan: PassPlan;
  /** Allocated when the previous pass completes (from the start for the first pass), released on delivery. */
  frame: Float32Array | null;
  /** Bands answered before `frame` existed. */
  pending: { band: number; data: Float32Array }[];
  received: number;
}

interface Run {
  request: JobRequest;
  start: number;
  passes: Pass[];
  /** First pass not delivered complete. */
  complete: number;
  /** Next band to post. */
  nextPass: number;
  nextBand: number;
  lastDelivery: number;
}

export function createCpuPath(): CpuPath {
  const size = Math.max(1, navigator.hardwareConcurrency - 1);
  const slots: Slot[] = [];
  let serial = 0;
  let run: Run | null = null;
  /** Cost of one sample on one worker, ms, averaged over the bands of the previous job; 0 until measured. */
  let msPerSample = 0;
  let timedMaxIter = 1;
  let lastMaxIter = 1;
  // Totals of the bands answered since the last render().
  let bandMs = 0;
  let bandSamples = 0;

  const path: CpuPath = {
    render,
    onFrame: null,
    onError: null,
    get busy() {
      return run !== null;
    },
    dispose,
  };

  function startWorkers(count: number): void {
    while (slots.length < count) {
      const worker = new Worker(new URL('./cpu.worker.ts', import.meta.url), { type: 'module' });
      const slot: Slot = { worker, ready: false, inFlight: 0 };
      worker.onmessage = (event: MessageEvent<WorkerReply>) => onReply(slot, event.data);
      // A worker that failed to load or threw outside a job is dropped with the job it was computing;
      // the next render() starts a new one in its place.
      worker.onerror = (event) => {
        console.error('CPU render worker failed:', event.message);
        worker.terminate();
        const index = slots.indexOf(slot);
        if (index >= 0) slots.splice(index, 1);
        if (run) {
          run = null;
          path.onError?.();
        }
      };
      slots.push(slot);
    }
  }

  function render(job: CpuJob): number {
    const start = performance.now();
    serial++;
    // Load the worker module graph once before starting the rest of the pool. A worker that is
    // still loading does not own any bands or receive a queue of already superseded views.
    const cold = !slots.some((slot) => slot.ready);
    startWorkers(cold ? 1 : size);
    if (bandSamples > 0) {
      msPerSample = bandMs / bandSamples;
      timedMaxIter = lastMaxIter;
    }
    lastMaxIter = job.maxIter;
    bandMs = 0;
    bandSamples = 0;
    // A camera in motion supersedes every job. One superseded before its first frame makes the next
    // one twice as coarse, one superseded after its first frame passes its step on, one superseded
    // after two frames or more makes the next one twice as fine: frames keep coming while it moves.
    const previous = run;
    let coarsest = cold ? COLD_COARSEST : MIN_COARSEST;
    if (previous) {
      const factor = previous.complete === 0 ? 2 : previous.complete === 1 ? 1 : 0.5;
      coarsest = Math.min(MAX_COARSEST, Math.max(MIN_COARSEST, previous.passes[0]!.plan.step * factor));
    }
    // Raising the iteration cap can lengthen every sample. Budget the preview for that increase
    // without waiting for a full job at the new cap to measure it.
    const previewCost = msPerSample * Math.max(1, job.maxIter / timedMaxIter);
    while (
      coarsest < MAX_COARSEST &&
      passSize(job.width, coarsest) * passSize(job.height, coarsest) * previewCost > FIRST_PASS_MS * slots.length
    ) {
      coarsest *= 2;
    }
    const request: JobRequest = { type: 'job', serial, job: slots.every((slot) => slot.ready) ? job : structuredClone(job) };
    const bandTexels = Math.min(BAND_TEXELS, BAND_MS / msPerSample);
    const passes = planPasses(job.width, job.height, coarsest, 2 * slots.length, bandTexels).map(
      (plan): Pass => ({ plan, frame: null, pending: [], received: 0 }),
    );
    const first = passes[0]!;
    first.frame = new Float32Array(first.plan.width * first.plan.height);
    run = { request, start, passes, complete: 0, nextPass: 0, nextBand: 0, lastDelivery: start };
    for (const slot of slots) {
      if (slot.ready) slot.worker.postMessage(request);
      slot.inFlight = 0;
    }
    // One band to every worker before a second to any.
    for (let depth = 1; depth <= PREFETCH; depth++) for (const slot of slots) dispatch(slot, depth);
    return serial;
  }

  /** Posts bands of the current run to `slot` until it has `depth` in flight. */
  function dispatch(slot: Slot, depth: number): void {
    const current = run;
    if (!slot.ready || !current) return;
    while (slot.inFlight < depth && current.nextPass < current.passes.length) {
      const pass = current.passes[current.nextPass]!;
      const task = pass.plan.bands[current.nextBand]!;
      const request: TaskRequest = { type: 'task', serial: current.request.serial, pass: current.nextPass, band: current.nextBand, ...task };
      if (++current.nextBand === pass.plan.bands.length) {
        current.nextPass++;
        current.nextBand = 0;
      }
      slot.worker.postMessage(request);
      slot.inFlight++;
    }
  }

  function onReply(slot: Slot, reply: WorkerReply): void {
    const current = run;
    if ('ready' in reply) {
      slot.ready = true;
      if (current) {
        slot.worker.postMessage(current.request);
        dispatch(slot, PREFETCH);
      }
      if (slots.length === 1) startWorkers(size);
      return;
    }
    // Replies of older jobs: their slots were reset by render().
    if (!current || reply.serial !== current.request.serial) return;
    if ('error' in reply) {
      console.error('CPU render failed:', reply.error);
      run = null;
      path.onError?.();
      return;
    }
    slot.inFlight--;
    const pass = current.passes[reply.pass]!;
    const task = pass.plan.bands[reply.band]!;
    bandMs += reply.ms;
    bandSamples += computedSamples(task);
    pass.received++;
    if (!pass.frame) {
      pass.pending.push({ band: reply.band, data: reply.data });
    } else {
      writeTile(pass.frame, task, reply.data);
      const now = performance.now();
      if (path.onFrame && reply.pass > 0 && pass.received < pass.plan.bands.length && now - current.lastDelivery >= PROGRESS_MS) {
        deliver(current, pass, pass.frame.slice(), false);
      }
    }
    advance(current);
    if (run === current) dispatch(slot, PREFETCH);
  }

  /** Delivers the passes that are complete, in order, and starts the frame of the next one. */
  function advance(current: Run): void {
    while (run === current) {
      const index = current.complete;
      const pass = current.passes[index]!;
      const frame = pass.frame;
      if (!frame || pass.received < pass.plan.bands.length) return;
      pass.frame = null;
      const next = current.passes[index + 1];
      if (!next) {
        run = null;
        deliver(current, pass, frame, true);
        return;
      }
      // Copy the reused samples before giving the receiver ownership of `frame`.
      next.frame = new Float32Array(next.plan.width * next.plan.height);
      upsample(frame, pass.plan.width, next.frame, next.plan.width, next.plan.height);
      for (const { band, data } of next.pending) writeTile(next.frame, next.plan.bands[band]!, data);
      next.pending.length = 0;
      current.complete++;
      deliver(current, pass, frame, false);
    }
  }

  function deliver(current: Run, pass: Pass, data: Float32Array, final: boolean): void {
    const now = performance.now();
    current.lastDelivery = now;
    const { width, height, step } = pass.plan;
    path.onFrame?.({ serial: current.request.serial, data, width, height, step, final, ms: now - current.start });
  }

  function dispose(): void {
    for (const { worker } of slots) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    }
    slots.length = 0;
    run = null;
  }

  return path;
}
