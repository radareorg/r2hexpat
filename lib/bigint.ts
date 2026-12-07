/**
 * bigint.ts - portable two's complement wrapping. BigInt.asUintN/asIntN are
 * broken for negative inputs in the QuickJS shipped with radare2
 * (asUintN(32, -1n) returns -1n). Mask the usual widths directly.
 */

const MODULI = Array.from({ length: 129 }, (_, bits) => 1n << BigInt(bits));
const MASKS = MODULI.map((m) => m - 1n);

export function uintN(bits: number, v: bigint): bigint {
  const mask = MASKS[bits];
  if (mask !== undefined) return v & mask;
  const m = 1n << BigInt(bits);
  const r = v % m;
  return r < 0n ? r + m : r;
}

export function intN(bits: number, v: bigint): bigint {
  const u = uintN(bits, v);
  const sign = MODULI[bits - 1] ?? (1n << BigInt(bits - 1));
  return u >= sign ? u - (MODULI[bits] ?? (1n << BigInt(bits))) : u;
}
