// Computes reference orbits off the main thread. A newer request supersedes the one in progress:
// the computation gives way to incoming messages every few milliseconds and drops a stale job.
import { familyOrbitSteps, referenceOrbitSteps, type FamilyOrbit, type OrbitFormula, type ReferenceOrbit } from '../math/orbit';

/**
 * Reference point (re + i im) / 2^bits, orbit up to Z_maxIterations or the first escaping entry.
 * formula null: the original iteration (src/math/orbit.ts referenceOrbitSteps); otherwise the family
 * orbits of familyOrbitSteps.
 */
export interface OrbitRequest {
  id: number;
  re: bigint;
  im: bigint;
  bits: number;
  maxIterations: number;
  formula: OrbitFormula | null;
}

/** The request, answered. */
export interface OrbitResult extends OrbitRequest {
  /** Entries in the layout of src/math/orbit.ts ReferenceOrbit or FamilyOrbit (the buffer is transferred). */
  data: Float32Array;
  length: number;
  /** Last entry of the reference point's orbit. */
  last: number;
  /** Entries of the orbit pixels rebase onto: 0 .. last but for a Julia formula (FamilyOrbit). */
  critBase: number;
  critLast: number;
  /** Iterations the orbits serve: Infinity once escaped. */
  covered: number;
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

function answer(job: OrbitRequest, orbit: ReferenceOrbit | FamilyOrbit, ms: number): OrbitResult {
  const { data, length } = orbit;
  if ('critBase' in orbit) {
    const { last, critBase, critLast, covered } = orbit;
    return { ...job, data, length, last, critBase, critLast, covered, ms };
  }
  const last = length - 1;
  return { ...job, data, length, last, critBase: 0, critLast: last, covered: orbit.escaped ? Infinity : last, ms };
}

async function run(): Promise<void> {
  running = true;
  while (latest) {
    const job = latest;
    latest = null;
    const start = performance.now();
    let sliceStart = start;
    const steps: Generator<void, ReferenceOrbit | FamilyOrbit> = job.formula
      ? familyOrbitSteps(job.re, job.im, job.bits, job.maxIterations, job.formula)
      : referenceOrbitSteps(job.re, job.im, job.bits, job.maxIterations);
    for (;;) {
      const step = steps.next();
      if (step.done) {
        const result = answer(job, step.value, performance.now() - start);
        postMessage(result, { transfer: [result.data.buffer] });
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
