// Computes reference orbits off the main thread. A newer request supersedes the one in progress:
// the computation gives way to incoming messages every few milliseconds and drops a stale job.
import { referenceOrbitSteps } from '../math/orbit';

/** Center (re + i im) / 2^bits, orbit up to Z_maxIterations or the first escaping entry. */
export interface OrbitRequest {
  id: number;
  re: bigint;
  im: bigint;
  bits: number;
  maxIterations: number;
}

/** The request, answered. */
export interface OrbitResult extends OrbitRequest {
  /** Entries in the layout of src/math/orbit.ts ReferenceOrbit (the buffer is transferred). */
  data: Float32Array;
  length: number;
  escaped: boolean;
  /** Computation time, ms. */
  ms: number;
}

/** Longest stretch of computation, in ms, before giving way to incoming messages. */
const SLICE_MS = 8;

let latest: OrbitRequest | null = null;
let running = false;
const yieldChannel = new MessageChannel();
let resumeAfterYield: (() => void) | null = null;
yieldChannel.port1.onmessage = () => resumeAfterYield?.();

/** Resolves after the messages already queued for this worker have been handled. */
function yieldToMessages(): Promise<void> {
  return new Promise((resolve) => {
    resumeAfterYield = resolve;
    yieldChannel.port2.postMessage(null);
  });
}

async function run(): Promise<void> {
  running = true;
  while (latest) {
    const job = latest;
    latest = null;
    const start = performance.now();
    let sliceStart = start;
    const steps = referenceOrbitSteps(job.re, job.im, job.bits, job.maxIterations);
    for (;;) {
      const step = steps.next();
      if (step.done) {
        const { data, length, escaped } = step.value;
        const result: OrbitResult = { ...job, data, length, escaped, ms: performance.now() - start };
        postMessage(result, { transfer: [data.buffer] });
        break;
      }
      if (performance.now() - sliceStart > SLICE_MS) {
        await yieldToMessages();
        if (latest) break;
        sliceStart = performance.now();
      }
    }
  }
  running = false;
}

onmessage = (event: MessageEvent<OrbitRequest>) => {
  latest = event.data;
  if (!running) void run();
};
