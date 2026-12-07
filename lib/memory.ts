/**
 * memory.ts - byte-addressable memory used by the pattern runtime:
 * the host data source (paged cache), std::mem sections and the heap.
 */
import { HexpatHost } from "./host";
import { intN } from "./bigint";

export interface Memory {
  read(addr: number, size: number): Uint8Array;
  readPageInteger?(addr: number, size: number, be: boolean, signed: boolean): bigint | undefined;
  write?(addr: number, bytes: Uint8Array): void;
  invalidate?(): void;
  size(): number;
}

const PAGE = 4096;
interface Page { bytes: Uint8Array; view: DataView; }

/** Convert bytes to code units without UTF-8 decoding. */
export function byteString(bytes: Uint8Array): string {
  const chunkSize = 1024;
  if (bytes.length <= chunkSize) return Reflect.apply(String.fromCharCode, undefined, bytes);
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(Reflect.apply(String.fromCharCode, undefined, bytes.subarray(i, i + chunkSize)));
  }
  return chunks.join("");
}

function makePage(): Page {
  const bytes = new Uint8Array(PAGE);
  return { bytes, view: new DataView(bytes.buffer) };
}

function isPageInteger(offset: number, size: number): boolean {
  return Number.isInteger(offset) && offset + size <= PAGE && (size === 1 || size === 2 || size === 4 || size === 8);
}

function readViewInteger(view: DataView, offset: number, size: number, be: boolean, signed: boolean): bigint | undefined {
  const le = !be;
  switch (size) {
    case 1: return BigInt(signed ? view.getInt8(offset) : view.getUint8(offset));
    case 2: return BigInt(signed ? view.getInt16(offset, le) : view.getUint16(offset, le));
    case 4: return BigInt(signed ? view.getInt32(offset, le) : view.getUint32(offset, le));
    case 8: return signed ? view.getBigInt64(offset, le) : view.getBigUint64(offset, le);
  }
}

/** Read an integer without copying when it fits in a memory page. */
export function readInteger(memory: Memory, addr: number, size: number, be: boolean, signed: boolean): bigint {
  const cached = memory.readPageInteger?.(addr, size, be, signed);
  if (cached !== undefined) return cached;
  const bytes = memory.read(addr, size);
  let value = 0n;
  if (be) for (let i = 0; i < bytes.length; i++) value = (value << 8n) | BigInt(bytes[i]);
  else for (let i = bytes.length - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[i]);
  return signed ? intN(size * 8, value) : value;
}

/** View of the host data with a page cache and optional write-through support. */
export class HostMemory implements Memory {
  private pages = new Map<number, Page>();
  private _size = -1;
  write?: (addr: number, bytes: Uint8Array) => void;
  constructor(private host: HexpatHost) {
    if (host.write) this.write = (addr, bytes) => {
      if (!Number.isSafeInteger(addr) || addr < 0 || addr + bytes.length > this.size())
        throw new Error("write outside the data");
      try { host.write!(addr, bytes); } finally { this.invalidate(); }
    };
  }
  invalidate(): void { this.pages.clear(); this._size = -1; }
  size(): number {
    if (this._size < 0) this._size = Math.max(0, this.host.size());
    return this._size;
  }
  private page(n: number): Page {
    let p = this.pages.get(n);
    if (!p) {
      p = makePage();
      const len = Math.min(PAGE, this.size() - n * PAGE);
      if (len > 0) p.bytes.set(this.host.read(n * PAGE, len).subarray(0, len));
      this.pages.set(n, p);
    }
    return p;
  }

  readPageInteger(addr: number, size: number, be: boolean, signed: boolean): bigint | undefined {
    const pn = Math.floor(addr / PAGE), offset = addr - pn * PAGE;
    if (isPageInteger(offset, size)) return readViewInteger(this.page(pn).view, offset, size, be, signed);
  }

  /** Find the first zero byte up to the end of the host data. */
  findZero(addr: number, end: number): number {
    while (addr < end) {
      const pn = Math.floor(addr / PAGE), base = pn * PAGE;
      const index = this.page(pn).bytes.indexOf(0, addr - base);
      if (index >= 0) return base + index < end ? base + index : -1;
      addr = base + PAGE;
    }
    return -1;
  }

  read(addr: number, size: number): Uint8Array {
    const out = new Uint8Array(Math.max(0, size));
    for (let done = 0; done < size;) {
      const a = addr + done, pn = Math.floor(a / PAGE), po = a - pn * PAGE;
      const n = Math.min(PAGE - po, size - done);
      out.set(this.page(pn).bytes.subarray(po, po + n), done);
      done += n;
    }
    return out;
  }
}

/** Growable, writable byte buffer (std::mem sections). */
export class BufferMemory implements Memory {
  data = new Uint8Array(0);
  len = 0;
  constructor(public name = "") {}
  size(): number { return this.len; }
  resize(n: number): void {
    if (n > this.data.length) {
      const d = new Uint8Array(Math.max(n, this.data.length * 2, 64));
      d.set(this.data.subarray(0, this.len));
      this.data = d;
    }
    if (n < this.len) this.data.fill(0, n, this.len);
    this.len = n;
  }
  read(addr: number, size: number): Uint8Array {
    const out = new Uint8Array(Math.max(0, size));
    if (addr < this.len) out.set(this.data.subarray(addr, Math.min(this.len, addr + size)));
    return out;
  }
  write(addr: number, bytes: Uint8Array): void {
    if (addr + bytes.length > this.len) this.resize(addr + bytes.length);
    this.data.set(bytes, addr);
  }
}

/** Sparse zero-initialized memory used as heap for local variables. */
export class SparseMemory implements Memory {
  private pages = new Map<number, Page>();
  top = 0;
  size(): number { return this.top; }
  alloc(n: number): number { const a = this.top; this.top += Math.max(1, n); return a; }
  readPageInteger(addr: number, size: number, be: boolean, signed: boolean): bigint | undefined {
    const pn = Math.floor(addr / PAGE), offset = addr - pn * PAGE;
    if (!isPageInteger(offset, size)) return undefined;
    const p = this.pages.get(pn);
    return p ? readViewInteger(p.view, offset, size, be, signed) : 0n;
  }

  read(addr: number, size: number): Uint8Array {
    const out = new Uint8Array(Math.max(0, size));
    for (let done = 0; done < size;) {
      const a = addr + done, pn = Math.floor(a / PAGE), po = a - pn * PAGE;
      const n = Math.min(PAGE - po, size - done);
      const p = this.pages.get(pn);
      if (p) out.set(p.bytes.subarray(po, po + n), done);
      done += n;
    }
    return out;
  }
  write(addr: number, bytes: Uint8Array): void {
    for (let done = 0; done < bytes.length;) {
      const a = addr + done, pn = Math.floor(a / PAGE), po = a - pn * PAGE;
      const n = Math.min(PAGE - po, bytes.length - done);
      let p = this.pages.get(pn);
      if (!p) { p = makePage(); this.pages.set(pn, p); }
      p.bytes.set(bytes.subarray(done, done + n), po);
      done += n;
    }
    if (addr + bytes.length > this.top) this.top = addr + bytes.length;
  }
}
