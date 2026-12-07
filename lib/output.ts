/** output.ts - host-independent serializations of an evaluated pattern tree. */
import { Chr } from "./ast";
import { Pattern, MAIN_SECTION } from "./patterns";
import type { PatternInstance } from "./evaluator";

export interface JsonOptions {
  base?: number;          // added to offsets to produce `addr` (e.g. r2's baddr)
  maxEntries?: number;    // cap array entries (default: all)
  shallow?: boolean;      // omit children, array entries and pointees
}

export interface TreeOptions extends JsonOptions {
  color?: boolean;        // color rows with ANSI truecolor escapes (default: off)
  patterns?: Pattern[];   // selected roots (default: all placed patterns)
}

export interface PatternJson {
  name: string;
  type: string;
  kind: string;
  addr: number;
  offset: number;
  size: number;
  displayName?: string;
  color?: string;
  comment?: string;
  attributes?: { name: string; args: any[] }[];
  local?: boolean;
  section?: number;
  bits?: number;
  bitOffset?: number;
  value?: any;
  repr?: string;
  children?: PatternJson[];
  entries?: PatternJson[];
  count?: number;
  pointee?: PatternJson;
}

/** JSON-safe scalar: integers beyond 2^53 become decimal strings. */
export function jsonValue(v: any): any {
  if (typeof v === "bigint") return v >= -9007199254740991n && v <= 9007199254740991n ? Number(v) : v.toString();
  if (typeof v === "number") return isFinite(v) ? v : null;
  if (v instanceof Chr) return v.c;
  if (typeof v === "string" || typeof v === "boolean" || v === null) return v;
  return undefined;
}

export function patternToJson(inst: PatternInstance, p: Pattern, opts: JsonOptions = {}, name = p.name): PatternJson {
  const j: PatternJson = {
    name,
    type: p.typeName,
    kind: p.kind,
    addr: (opts.base || 0) + p.offset,
    offset: p.offset,
    size: p.size,
  };
  if (p.local) j.local = true;
  if (p.displayName !== undefined) j.displayName = p.displayName;
  const color = p.getColor();
  if (color !== undefined) j.color = color;
  if (p.comment !== undefined) j.comment = p.comment;
  if (p.attrs && p.attrs.length) j.attributes = attributes(inst, p);
  if (p.section !== MAIN_SECTION && !p.local) j.section = p.section;
  if (p.kind === "bitfield_field") { j.bits = p.bits; j.bitOffset = p.bitPos % 8; }
  if (p.kind === "array") {
    const n = p.entryCount();
    j.count = n;
    if (!opts.shallow) {
      const max = opts.maxEntries !== undefined ? Math.min(n, opts.maxEntries) : n;
      j.entries = [];
      for (let i = 0; i < max; i++) j.entries.push(patternToJson(inst, p.entry(i)!, opts, "[" + i + "]"));
    }
  } else if (p.kind === "pointer") {
    j.value = jsonValue(inst.value(p));
    if (!opts.shallow && p.pointee) j.pointee = patternToJson(inst, p.pointee, opts);
  } else if (p.isComposite()) {
    if (!opts.shallow) j.children = (p.children || []).map((c) => patternToJson(inst, c, opts));
    if (p.formatFn || p.transformFn) j.repr = inst.formatPattern(p);
  } else if (p.kind !== "padding") {
    const value = inst.value(p);
    j.value = jsonValue(value);
    const formatted = p.formatFn || p.transformFn || p.kind === "enum" || p.fieldKind === "enum";
    if (formatted || (typeof value !== "bigint" && typeof value !== "string" && typeof value !== "boolean")) {
      const repr = formatted ? inst.formatPattern(p) : inst.toStr(value);
      if (repr !== String(j.value)) j.repr = repr;
    }
  }
  return j;
}

/** All top-level placed patterns of an instance as JSON-ready objects. */
export function toJson(inst: PatternInstance, opts: JsonOptions = {}): PatternJson[] {
  return inst.patterns.filter((p) => !p.hidden).map((p) => patternToJson(inst, p, opts));
}

/** Evaluated, JSON-safe attribute arguments, including pattern-valued arguments. */
function attributes(inst: PatternInstance, p: Pattern): { name: string; args: any[] }[] {
  return (p.attrs || []).map((a) => ({ name: a.name, args: a.args.map((v) => {
    const value = inst.decay(v);
    return value instanceof Pattern ? inst.toStr(value) : jsonValue(value);
  }) }));
}

/** Hexpat's RRGGBB colors in a form usable by ANSI and r2's rgb: syntax. */
export function patternColor(p: Pattern): string | undefined {
  const m = (p.getColor() || "").match(/^(?:#|0x|rgb:)?([0-9a-f]{6})$/i);
  return m ? m[1].toLowerCase() : undefined;
}

/** Draw a tree with values, addresses and evaluated presentation attributes. */
export function dumpTree(inst: PatternInstance, print: (s: string) => void, opts: TreeOptions = {}): void {
  const base = opts.base || 0;
  const walk = (p: Pattern, prefix: string, branch: string): void => {
    const attrs = attributes(inst, p).filter((a) => !["color", "comment", "name"].includes(a.name));
    const presentation: [string, string | undefined][] = [["color", p.getColor()], ["comment", p.comment], ["name", p.displayName]];
    for (const [name, value] of presentation) {
      if (value !== undefined) attrs.push({ name, args: [value] });
    }
    const address = p.local ? "local".padEnd(10) : "0x" + (base + p.offset).toString(16).padStart(8, "0");
    let line = inst.describePattern(p, base, p.name, false);
    if (attrs.length) line += " [[" + attrs.map((a) => a.name + (a.args.length ? "(" +
      a.args.map((v) => JSON.stringify(v) || "null").join(", ") + ")" : "")).join(", ") + "]]";
    const rgb = opts.color ? patternColor(p) : undefined;
    if (rgb) line = "\x1b[38;2;" + [0, 2, 4].map((i) => parseInt(rgb.substring(i, i + 2), 16)).join(";") + "m" + line + "\x1b[0m";
    print(address + " " + prefix + branch + line);
    if (p.sealed) return;
    let children: Pattern[] = [];
    let omitted = 0;
    if (p.kind === "pointer") children = p.pointee ? [p.pointee] : [];
    else if (p.kind === "array") {
      const n = p.entryCount(), max = opts.maxEntries === undefined ? n : Math.min(n, opts.maxEntries);
      for (let i = 0; i < max; i++) children.push(p.entry(i)!);
      omitted = n - max;
    } else if (p.isComposite()) children = p.children || [];
    children = children.filter((c) => !c.hidden);
    const next = prefix + (branch ? branch === "`- " ? "   " : "|  " : "");
    children.forEach((c, i) => walk(c, next, i === children.length - 1 && !omitted ? "`- " : "|- "));
    if (omitted) print(" ".repeat(address.length + 1) + next + "`- ... (" + omitted + " more entries)");
  };
  for (const p of opts.patterns || inst.patterns) if (!p.hidden) walk(p, "", "");
}

/**
 * Walk the placed patterns depth first. `path` holds the member names from
 * the top-level pattern down (array entries use their index).
 * Return false from `visit` to skip the children of a pattern.
 */
export function walkPatterns(inst: PatternInstance, visit: (p: Pattern, path: string[]) => boolean | void, patterns = inst.patterns,
  range?: ByteRange, index?: PatternRangeIndex): void {
  const walk = (p: Pattern, path: string[]) => {
    if (p.hidden) return;
    if (visit(p, path) === false) return;
    if (p.kind === "pointer") {
      if (p.pointee) walk(p.pointee, path.concat("deref"));
    } else if (p.kind === "array") {
      let first = 0, end = p.entryCount();
      const proto = p.proto;
      if (range && proto && hasLinearEntries(proto)) {
        if (!proto.size) return;
        first = Math.max(0, Math.floor((range.start - proto.offset) / proto.size));
        end = Math.min(end, Math.ceil((range.end - proto.offset) / proto.size));
      }
      if (range && index && !proto && p.children && end > RANGE_BLOCK_SIZE) {
        const children = p.children;
        const blocks = index.blocks(children);
        for (let b = 0; b < blocks.length; b++) {
          const block = blocks[b];
          if (block.start >= range.end || block.end <= range.start) continue;
          const last = Math.min(end, (b + 1) * RANGE_BLOCK_SIZE);
          for (let i = b * RANGE_BLOCK_SIZE; i < last; i++) walk(children[i], path.concat(String(i)));
        }
        return;
      }
      for (let i = first; i < end; i++) walk(p.entry(i)!, path.concat(String(i)));
    } else if (p.isComposite() && !p.sealed) {
      for (const c of p.children || []) walk(c, path.concat(c.name));
    }
  };
  for (const p of patterns) walk(p, [p.name]);
}

interface ByteRange { start: number; end: number; }

const RANGE_BLOCK_SIZE = 32;

function hasLinearEntries(proto: Pattern): boolean {
  return !proto.isComposite() && proto.kind !== "pointer";
}

function includeRange(bounds: ByteRange, { start, end }: ByteRange): void {
  if (start < end) {
    bounds.start = Math.min(bounds.start, start);
    bounds.end = Math.max(bounds.end, end);
  }
}

/**
 * Bounds for blocks of materialized array entries, including out-of-line
 * descendants. Reuse across queries and discard when the layout changes.
 */
export class PatternRangeIndex {
  private arrays = new WeakMap<Pattern[], ByteRange[]>();

  blocks(children: Pattern[]): ByteRange[] {
    let blocks = this.arrays.get(children);
    if (blocks) return blocks;
    blocks = [];
    for (let i = 0; i < children.length; i += RANGE_BLOCK_SIZE) {
      const bounds = { start: Infinity, end: -Infinity };
      const end = Math.min(children.length, i + RANGE_BLOCK_SIZE);
      for (let j = i; j < end; j++) this.includePattern(bounds, children[j]);
      blocks.push(bounds);
    }
    this.arrays.set(children, blocks);
    return blocks;
  }

  private includePattern(bounds: ByteRange, p: Pattern): void {
    if (p.hidden || p.kind === "padding" || p.attr("highlight_hidden")) return;
    if (!p.local && p.section === MAIN_SECTION) includeRange(bounds, patternByteRange(p));
    if (p.sealed) return;
    if (p.kind === "pointer") {
      if (p.pointee) this.includePattern(bounds, p.pointee);
    } else if (p.proto) {
      if (!hasLinearEntries(p.proto)) {
        includeRange(bounds, { start: -Infinity, end: Infinity });
      } else if (!p.proto.local && p.proto.section === MAIN_SECTION && p.proto.size > 0) {
        includeRange(bounds, { start: p.proto.offset, end: p.proto.offset + p.proto.size * p.entryCount() });
      }
    } else if (p.children) {
      if (p.kind === "array" && p.children.length > RANGE_BLOCK_SIZE) {
        for (const block of this.blocks(p.children)) includeRange(bounds, block);
      } else {
        for (const child of p.children) this.includePattern(bounds, child);
      }
    }
  }
}

export interface PatternMatch extends ByteRange {
  pattern: Pattern;
  path: string[];
}

export function patternByteRange(p: Pattern): ByteRange {
  const mode = p.bitMode, order = mode?.order;
  const nested = p.kind === "bitfield" && mode &&
    (p.parent?.bitMode === mode || p.parent?.parent?.bitMode === mode);
  if ((p.kind === "bitfield_field" || nested) && mode && order?.size) {
    // The logical bit order can run in either direction within the stored bytes.
    const shift = order.lsbFirst ? p.bitPos : order.size - p.bitPos - p.bits;
    const first = Math.floor(shift / 8), end = Math.ceil((shift + p.bits) / 8);
    if (!mode.be) return { start: mode.root + first, end: mode.root + end };
    const limit = mode.root + Math.ceil(order.size / 8);
    return { start: limit - end, end: limit - first };
  }
  return { start: p.offset, end: p.offset + p.size };
}

/** Visible patterns intersecting [start, end) in the main section, in tree order. */
export function patternsInRange(inst: PatternInstance, start: number, end: number, roots = inst.patterns,
  index?: PatternRangeIndex): PatternMatch[] {
  if (end <= start) return [];
  const matches: PatternMatch[] = [];
  walkPatterns(inst, (pattern, path) => {
    if (pattern.attr("highlight_hidden") || pattern.kind === "padding") return false;
    if (!pattern.local && pattern.section === MAIN_SECTION && (pattern.kind !== "bitfield_field" || pattern.bits)) {
      const bytes = patternByteRange(pattern);
      if (bytes.start < bytes.end && bytes.start < end && bytes.end > start) {
        matches.push({ pattern, path, ...bytes });
      }
    }
    // A placed member or pointee can lie outside its parent's range or section.
    return !pattern.sealed;
  }, roots, { start, end }, index);
  return matches;
}
