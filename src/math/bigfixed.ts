// Conversions between doubles and BigInt fixed point (a value v stored as the integer v * 2^bits),
// exact or correctly scaled whatever the size of the integer or of the exponent.

const scratch = new DataView(new ArrayBuffer(8));

/** Splits a finite double into an integer mantissa and a binary exponent: d = mantissa * 2^exponent exactly. */
export function splitDouble(d: number): { mantissa: bigint; exponent: number } {
  scratch.setFloat64(0, d);
  const high = scratch.getUint32(0);
  const low = scratch.getUint32(4);
  const biased = (high >>> 20) & 0x7ff;
  let mantissa = (BigInt(high & 0xfffff) << 32n) | BigInt(low);
  let exponent = -1074;
  if (biased !== 0) {
    mantissa |= 1n << 52n;
    exponent = biased - 1075;
  }
  return { mantissa: high >>> 31 ? -mantissa : mantissa, exponent };
}

/** x / 2^shift rounded to the nearest integer, ties away from zero. A negative shift multiplies. */
export function roundShift(x: bigint, shift: number): bigint {
  if (shift <= 0) return x << BigInt(-shift);
  const half = 1n << BigInt(shift - 1);
  const s = BigInt(shift);
  return x >= 0n ? (x + half) >> s : -((half - x) >> s);
}

/** d * 2^shift rounded to the nearest integer, for any finite d and integer shift (exact when it is an integer). */
export function doubleToFixed(d: number, shift: number): bigint {
  if (d === 0) return 0n;
  const { mantissa, exponent } = splitDouble(d);
  return roundShift(mantissa, -(exponent + shift));
}

/** Number of bits of |x| (0 for 0). */
export function bitLength(x: bigint): number {
  if (x < 0n) x = -x;
  if (x === 0n) return 0;
  const hex = x.toString(16);
  return (hex.length - 1) * 4 + (32 - Math.clz32(parseInt(hex[0]!, 16)));
}

/** m * 2^e without intermediate overflow or underflow of the power of two. */
export function ldexp(m: number, e: number): number {
  while (e > 1000 && Number.isFinite(m) && m !== 0) {
    m *= 2 ** 1000;
    e -= 1000;
  }
  while (e < -1000 && m !== 0) {
    m *= 2 ** -1000;
    e += 1000;
  }
  return m * 2 ** e;
}

/** x * 2^exponent as a double (within one ulp), for any size of x. */
export function fixedToDouble(x: bigint, exponent: number): number {
  const length = bitLength(x);
  if (length === 0) return 0;
  const shift = Math.max(0, length - 64);
  return ldexp(Number(shift > 0 ? x >> BigInt(shift) : x), exponent + shift);
}
