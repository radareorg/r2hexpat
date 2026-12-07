import { patternColor, PatternMatch } from "../lib/index";

interface HexViewOptions {
  columns: number;
  pairs: boolean;
  address: boolean;
  hex: boolean;
  ascii: boolean;
  color: number;
}

const palette = [
  "67c8f5", "f7af65", "86d681", "e49de7",
  "e4cf6e", "fa8fa3", "7dd6c2", "afa9fa",
  "f4a8d1", "9bd16b", "81b3ff", "ed946f",
];

export function matchColor({ pattern, path }: PatternMatch): string {
  const explicit = patternColor(pattern);
  if (explicit) return explicit;
  // Give the same field of every array element the same default color.
  const name = path.filter((part) => !/^\d+$/.test(part)).join(".");
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) hash = Math.imul(hash ^ name.charCodeAt(i), 0x01000193);
  return palette[(hash >>> 0) % palette.length];
}

export function fieldPath(path: string[]): string {
  return path.reduce((text, part) => /^\d+$/.test(part)
    ? text + "[" + part + "]" : text ? text + "." + part : part, "");
}

const ansi16 = [
  0x000000, 0x800000, 0x008000, 0x808000, 0x000080, 0x800080, 0x008080, 0xc0c0c0,
  0x808080, 0xff0000, 0x00ff00, 0xffff00, 0x0000ff, 0xff00ff, 0x00ffff, 0xffffff,
];

export function foreground(rgb: string, mode: number): string {
  const value = parseInt(rgb, 16);
  const red = value >> 16, green = (value >> 8) & 255, blue = value & 255;
  if (mode === 1) {
    let best = 0, distance = Infinity;
    for (const [i, color] of ansi16.entries()) {
      const d = (red - (color >> 16)) ** 2 + (green - ((color >> 8) & 255)) ** 2 + (blue - (color & 255)) ** 2;
      if (d < distance) { best = i; distance = d; }
    }
    return "\x1b[" + (best < 8 ? 30 + best : 90 + best - 8) + "m";
  }
  if (mode === 2) {
    const index = 16 + Math.round(red / 51) * 36 + Math.round(green / 51) * 6 + Math.round(blue / 51);
    return "\x1b[38;5;" + index + "m";
  }
  return "\x1b[38;2;" + red + ";" + green + ";" + blue + "m";
}

export function compareFields(a: PatternMatch, b: PatternMatch): number {
  return b.path.length - a.path.length || (a.end - a.start) - (b.end - b.start);
}

function byteColors(matches: PatternMatch[], start: number, length: number, mode: number): string[] {
  if (!mode || !matches.length) return [];
  const colors: string[] = new Array(length);
  const cache = new Map<string, string>();
  const fields = matches.filter(({ pattern }) => !pattern.isComposite() || pattern.sealed);
  // Stable sort leaves exact ties in tree order. Use full ranges before clipping to the viewport.
  fields.sort(compareFields);
  for (const match of fields) {
    const rgb = matchColor(match);
    let color = cache.get(rgb);
    if (!color) { color = foreground(rgb, mode); cache.set(rgb, color); }
    const end = Math.min(length, match.end - start);
    for (let i = Math.max(0, match.start - start); i < end; i++) {
      if (!colors[i]) colors[i] = color;
    }
  }
  return colors;
}

export function dumpHexView(bytes: Uint8Array, start: number, matches: PatternMatch[], options: HexViewOptions, print: (s: string) => void): void {
  if (!bytes.length) return;
  const { columns, pairs, address, ascii, hex, color } = options;
  const width = Math.min(columns, bytes.length);
  const stride = pairs ? 2 : 1;
  const hexWidth = (count: number) => count * 2 + Math.floor((count - 1) / stride);
  const addrWidth = Math.max(8, (start + bytes.length - 1).toString(16).length);
  const colors = byteColors(matches, start, bytes.length, color);
  for (let row = 0; row < bytes.length; row += width) {
    const count = Math.min(width, bytes.length - row);
    const parts: string[] = [];
    if (address) parts.push("0x" + (start + row).toString(16).padStart(addrWidth, "0"));
    let hexText = "", asciiText = "";
    for (let col = 0; col < count; col++) {
      const byte = bytes[row + col], ansi = colors[row + col] || "";
      const reset = ansi ? "\x1b[0m" : "";
      if (hex) {
        if (col && col % stride === 0) hexText += " ";
        hexText += ansi + byte.toString(16).padStart(2, "0") + reset;
      }
      if (ascii) asciiText += ansi + (byte >= 32 && byte < 127 ? String.fromCharCode(byte) : ".") + reset;
    }
    if (hex) parts.push(ascii ? hexText + " ".repeat(hexWidth(width) - hexWidth(count)) : hexText);
    if (ascii) parts.push(asciiText);
    print(parts.join("  "));
  }
}
