/// <reference path="./r2.d.ts" />
/**
 * plugin.ts - radare2 core plugin (r2js) running the hexpat library.
 * R2Host implements the library's HexpatHost interface on top of r2 commands.
 */
import { compile, evaluate, decodeType, pragma, toJson, patternToJson, dumpTree, patternColor, walkPatterns, patternsInRange,
  HexpatHost, PatternError, PatternInstance, Pattern, PatternJson, PatternMatch, SearchPattern } from "../lib/index";
import * as A from "../lib/ast";
import { fixedLayout } from "../lib/search";
import { PatternRangeIndex } from "../lib/output";
import { dumpHexView, fieldPath, matchColor } from "./hexview";
import { cStruct, exportLayout, printFormat } from "./layout";
import { dumpPatternView } from "./treeview";

const ByteArray = Uint8Array as Uint8ArrayConstructor & { fromBase64?(data: string): Uint8Array };

/** Host accessing r2 I/O, translated by a base address. */
export class R2Host implements HexpatHost {
  includeDirs: string[] = [];
  constructor(private r2: R2JsBridge, public baseAddress = 0) {}

  size(): number {
    try {
      const ij = JSON.parse(this.r2.cmd("ij"));
      return ij && ij.core && ij.core.size ? ij.core.size : 0;
    } catch (e) { return 0; }
  }

  read(addr: number, size: number): Uint8Array {
    const at = " @ " + (this.baseAddress + addr);
    if (size > 0 && ByteArray.fromBase64) {
      // Decode in QuickJS's native byte codec and keep r2's mapped/cached I/O.
      const base64 = this.r2.cmd("p6e " + size + at);
      try {
        const bytes = ByteArray.fromBase64(base64);
        if (bytes.length === size) return bytes;
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
      }
    }
    const out = new Uint8Array(size);
    const hex = (this.r2.cmd("p8 " + size + at) || "").replace(/[^0-9a-fA-F]/g, "");
    for (let i = 0; i < size && i * 2 + 1 < hex.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  write(addr: number, bytes: Uint8Array): void {
    if (!bytes.length) return;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const address = "0x" + (this.baseAddress + addr).toString(16);
    const status = this.r2.cmd("wx " + hex + " @ " + address + ";?v $?").trim();
    if (status !== "0x0" && status !== "0")
      throw new Error("cannot write at " + address + ": open with -w or enable io.cache");
    const actual = this.read(addr, bytes.length);
    if (actual.some((b, i) => b !== bytes[i])) throw new Error("write failed at " + address);
    this.writes++;
  }

  writes = 0; // successful writes, so callers know when layouts may be stale

  quiet = false; // drop std::print output (JSON and r2 script output must stay parseable)
  print(msg: string): void { if (!this.quiet) r2.log(msg); }

  /** Read a text file through r2 without printing errors for missing files. */
  readFile(name: string): string | undefined {
    const t = this.r2.cmd("test -f " + name + ";?v $?").trim();
    if (t === "0x1") return undefined;
    const src = this.r2.cmd("cat " + name);
    return src || undefined;
  }

  resolve(path: string, from: string): { name: string; src: string } | undefined {
    const dir = from.lastIndexOf("/") >= 0 ? from.substring(0, from.lastIndexOf("/") + 1) : "";
    const bases = path.startsWith("/") ? [""] : [dir].concat(this.includeDirs.map((d) => d.replace(/\/?$/, "/")));
    for (const b of bases) {
      for (const ext of ["", ".hexpat", ".pat"]) {
        const name = b + path + ext;
        const src = this.readFile(name);
        if (src) return { name, src };
      }
    }
    return undefined;
  }

  /** The binary's base address (`ij.bin.baddr`), used unless a pragma overrides it. */
  static binBaseAddress(r2: R2JsBridge): number {
    try {
      const ij = JSON.parse(r2.cmd("ij"));
      if (ij && ij.bin && ij.bin.baddr) return ij.bin.baddr;
    } catch (e) { /* keep 0 */ }
    return 0;
  }
}

const VERSION = "0.3.0";

const HELP = [
  "Usage: hexpat[?+-jl*esprmtx] [args]  # ImHex pattern language",
  "| hexpat [-q] [-I dir] [file]  evaluate file (replacing the loaded ones) and show its patterns",
  "| hexpat                       show the patterns of the loaded files",
  "| hexpat+ [-I dir] file        evaluate file and add it to the loaded ones",
  "| hexpat- [n]                  unload all loaded files (or the nth)",
  "| hexpat-v                     show the r2hexpat version",
  "| hexpatj [file]               show the patterns as JSON",
  "| hexpat*[fct?] ...            export flags, C declarations or pf formats (hexpat*? for help)",
  "| hexpat-*                     export cleanup of generated annotations (.hexpat-* applies it)",
  "| hexpatl[j]                   list the loaded files and their top-level patterns",
  "| hexpats [file]               one-line summary (types, fields, patterns) or the error, for status bars",
  "| hexpate expr                 evaluate an expression or assignment in the last loaded file (writes r2 I/O)",
  "| hexpatr                      refresh loaded layouts and applied annotations from current bytes",
  "| hexpatp[?+=-ijl] ...         create partial instances and masked search patterns (hexpatp? for help)",
  "| hexpatm [options] Type       print a libmagic decoder for a fixed type (hexpatm? for help)",
  "| hexpatt[j*v] [options] [Type [address]|pattern]  view a type at an address or a loaded pattern as a tree",
  "| hexpatx[j?] [length]         color a hexdump or inspect patterns at the current seek",
  "| hexpat?                      show this help",
  "| options: -q (evaluate only), -I dir (add #include / import search path)",
  "| file can be 'base64:<data>' to evaluate the encoded source instead of reading a file",
];

interface PatternSource { file: string; source: string; program: A.Program; host: R2Host; }
interface Session extends PatternSource { instance?: PatternInstance; stale?: string; rangeIndex: PatternRangeIndex; }
interface Placement { type: string; address: number; }

interface PatternTarget {
  session: Session;
  selection?: Pattern;
  placement?: Placement;
}

type AnnotationRecipe = { scope: string; io: string } & (
  { sessionScope: string; path?: string[] } |
  { source: PatternSource; placement: Placement }
);

const B64 = "base64:";
const sessions: Session[] = [];
const searchPatterns = new Map<string, SearchPattern>();
const annotationRecipes = new Map<number, AnnotationRecipe>();
let nextRecipe = 0;

function currentInstance(session: Session): PatternInstance {
  if (!session.instance) throw new Error(session.file + ": layout is stale, fix the bytes and run hexpatr");
  return session.instance;
}

function quietly<T>(host: R2Host, action: () => T): T {
  const saved = host.quiet;
  host.quiet = true;
  try { return action(); } finally { host.quiet = saved; }
}

const PATTERN_HELP = [
  "Usage: hexpatp[?+=-ijl] [options] [args]  # partial instances for /x searches",
  "| hexpatp [options] Type [field=expr ...]       one-shot /x bytes:mask; omitted fields are wildcards",
  "| hexpatp name                                /x bytes:mask of a named instance",
  "| hexpatp+ [options] name Type [field=expr ...]  create a named instance (all fields start unset)",
  "| hexpatp= name field=expr ...                 set fields; zero is a defined value",
  "| hexpatp- name field ...                      unset fields (or aggregates)",
  "| hexpatp- name                               delete the named instance; '*' deletes all",
  "| hexpatpi [options] name|Type [fields ...]    inspect offsets, sizes and set/unset fields",
  "| hexpatpj [options] name|Type [fields ...]    inspect as JSON, including bytes and bit mask",
  "| hexpatpl[j]                                 list named instances (optionally JSON)",
  "| options: -f file (compile types only), -I dir (includes), -a/--align 1|2|4|8|16",
  "| defaults: last loaded file, packed layout (-a 1); pointers use explicit hexpat widths",
  "| fields: nested.member=expr, array[index]=expr; enum names, arithmetic and quoted strings work",
  "| padding stays wildcarded; dynamic layouts and conflicting union fields are rejected",
  "| search: /x `hexpatp -f game.hexpat Player health=100 lives=3`",
];

const MAGIC_HELP = [
  "Usage: hexpatm [options] Type  # libmagic header decoder for pm",
  "| hexpatm [-f file] [-I dir] [-a N] Type  print a magic file for the type's fixed layout",
  "| defaults: types from the last loaded file, packed layout (-a 1)",
  "| options: -f file (compile types only), -I dir (includes), -a/--align 1|2|4|8|16",
  "| fields: nested structs, unions, arrays, strings, 1/2/4/8-byte integers and pointers, float/double",
  "| integers/enums print raw hex; padding is omitted; dynamic layouts and unsupported fields are rejected",
  "| export: hexpatm -f demo/test.hexpat MachHeader > /tmp/macho.magic",
  "| decode: pm /tmp/macho.magic @ 0  (increase block size with b if the header is larger)",
];

const EXPORT_HELP = [
  "Usage: hexpat*[fct?] [options]",
  "| hexpat* or hexpat*f [--meta] [-I dir] [file]  flag and color commands (.hexpat*f applies them)",
  "| hexpat*c [-f file] [-I dir] [-a N] Type [address]  C declaration for to",
  "| hexpat*t [-f file] [-I dir] [-a N] Type [address]  named pf format (.hexpat*t registers it)",
  "| hexpat*?   show export help",
  "| type exports default to the last loaded file and a fixed packed layout",
  "| -a/--align 1|2|4|8|16 selects fixed layout alignment",
  "| pass an address to export one concrete layout from the current bytes",
  "| C export: hexpat*c -f types.hexpat Header > /tmp/header.h",
  "| pf example: .hexpat*t -f types.hexpat Header; pf.Header @ 0x100",
];

const TREE_HELP = [
  "Usage: hexpatt[j*v] [options] [Type [address]|pattern]  # address-bound pattern tree",
  "| hexpatt                       tree of loaded patterns, with values, colors and attributes",
  "| hexpatt pattern               tree of a loaded pattern (nested paths also work)",
  "| hexpatt [-f file] [-I dir] Type [address]  decode a type at an r2 address (default: current seek)",
  "| hexpattj ...                  JSON including color, comment, displayName and attributes",
  "| hexpatt* [--meta] ...         export flags, colors and flag comments (use --meta for address metadata)",
  "| hexpattv [-c addr] ...        address-first field view, highlighting the byte cursor (or seek)",
  "| visual side column: e cmd.cprompt=hexpattv Header 0x100",
  "| types: last loaded file or -f file; only types and constants are loaded, not placements or main()",
  "| layouts: hexpat declarations, including data-dependent arrays; addresses honor base_address",
  "| examples: hexpatt -f demo/player.hexpat Player @ 0x100; hexpatt header",
  "| apply/remove flags: .hexpatt* Player @ 0x100; .hexpat-*",
];

const HEX_HELP = [
  "Usage: hexpatx[j?] [length] [@ address]",
  "| hexpatx [length]    hexdump colored by loaded patterns (default length: r2 block size)",
  "| hexpatxj [length]   matching fields and decoded values as JSON (default length: one byte)",
  "| hexpatx?            show this help",
];

/** Collect output lines and print them through r_cons at once (so ~grep and | work). */
class Out {
  lines: string[] = [];
  push = (s: string): void => { this.lines.push(s); };
  flush(): void { if (this.lines.length) r2.log(this.lines.join("\n")); this.lines = []; }
}

/** Read one CLI argument while retaining the remainder as pattern-language expressions. */
function word(src: string): { value: string; rest: string } {
  const s = src.trimStart();
  if (!s) return { value: "", rest: "" };
  const quote = s[0] === '"' || s[0] === "'" ? s[0] : "";
  let value = "", i = quote ? 1 : 0;
  for (; i < s.length; i++) {
    if (quote ? s[i] === quote : /\s/.test(s[i])) return { value, rest: s.substring(i + 1).trimStart() };
    if (quote && s[i] === "\\" && i + 1 < s.length && (s[i + 1] === quote || s[i + 1] === "\\")) i++;
    value += s[i];
  }
  if (quote) throw new Error("unterminated quoted argument");
  return { value, rest: "" };
}

function patternOptions(src: string, { alignment = true, metadata = false, cursor = false } = {}) {
  const opts = { file: "", includeDirs: [] as string[], alignment: undefined as number | undefined, metadata: false, cursor: "", rest: src.trim() };
  const allowed = ["-f", "--file", "-I"];
  if (alignment) allowed.push("-a", "--align");
  if (cursor) allowed.push("-c", "--cursor");
  while (opts.rest.startsWith("-")) {
    const flag = word(opts.rest);
    if (metadata && flag.value === "--meta") {
      opts.metadata = true;
      opts.rest = flag.rest;
      continue;
    }
    if (!allowed.includes(flag.value)) throw new Error("unknown layout option '" + flag.value + "'");
    const arg = word(flag.rest);
    if (!arg.value) throw new Error("missing value for " + flag.value);
    if (flag.value === "-f" || flag.value === "--file") opts.file = arg.value;
    else if (flag.value === "-I") opts.includeDirs.push(arg.value);
    else if (flag.value === "-c" || flag.value === "--cursor") opts.cursor = arg.value;
    else opts.alignment = Number(arg.value);
    opts.rest = arg.rest;
  }
  return opts;
}

function searchProgram(file: string, includeDirs: string[]): A.Program {
  if (!file) {
    const s = sessions[sessions.length - 1];
    if (!s) throw new Error("no types loaded: use -f file or load a pattern with hexpat");
    if (includeDirs.length) throw new Error("-I requires -f when compiling types");
    return s.program;
  }
  const host = new R2Host(r2);
  host.includeDirs = includeDirs;
  const inline = file.startsWith(B64);
  const src = inline ? b64(file.substring(B64.length), true) : host.readFile(file);
  if (!src) throw new Error("cannot read " + file);
  return compile(src, host, inline ? "base64" : file);
}

function patternCommand(tail: string, out: Out): void {
  const mode = tail[0] && "+=-ijl?".includes(tail[0]) ? tail[0] : "";
  let rest = (mode ? tail.substring(1) : tail).trim();
  if (mode === "?" || (!mode && (!rest || rest === "-h" || rest === "--help"))) {
    for (const line of PATTERN_HELP) out.push(line);
    return;
  }
  const named = (name: string): SearchPattern => {
    const p = searchPatterns.get(name);
    if (!p) throw new Error("no search instance '" + name + "'; use hexpatpl or hexpatp+");
    return p;
  };
  if (mode === "l") {
    const items = Array.from(searchPatterns, ([name, p]) => ({ name, type: p.type, size: p.size, alignment: p.alignment,
      state: p.state(), defined: p.fields().filter((f) => f.defined).length, fields: p.fields().length }));
    if (rest === "j") out.push(JSON.stringify(items));
    else if (rest) throw new Error("Usage: hexpatpl[j]");
    else for (const i of items) out.push(i.name + " " + i.type + " size=" + i.size + " align=" + i.alignment + " fields=" + i.defined + "/" + i.fields);
    return;
  }
  if (mode === "=" || mode === "-") {
    const arg = word(rest);
    if (!arg.value) throw new Error(mode === "=" ? "Usage: hexpatp= name field=expr ..." : "Usage: hexpatp- name [field ...]");
    if (mode === "-") {
      if (!arg.rest) {
        if (arg.value === "*") searchPatterns.clear();
        else { named(arg.value); searchPatterns.delete(arg.value); }
      } else {
        const p = named(arg.value), fields = arg.rest.split(/\s+/);
        for (const f of fields) p.state(f); // validate all paths before changing the instance
        for (const f of fields) p.unset(f);
      }
    } else named(arg.value).assign(arg.rest);
    return;
  }
  const opts = patternOptions(rest);
  let arg = word(opts.rest), name = "";
  if (mode === "+") {
    name = arg.value;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) throw new Error("search instance name must be an identifier");
    if (searchPatterns.has(name)) throw new Error("search instance '" + name + "' already exists; delete it with hexpatp-");
    arg = word(arg.rest);
  }
  if (!arg.value) throw new Error("missing type or instance name; see hexpatp?");
  let p = mode !== "+" && !opts.file ? searchPatterns.get(arg.value) : undefined;
  if (p) {
    name = arg.value;
    if (opts.alignment !== undefined || opts.includeDirs.length || arg.rest) throw new Error("use hexpatp= to update a named instance");
  } else {
    p = new SearchPattern(searchProgram(opts.file, opts.includeDirs), arg.value, { alignment: opts.alignment });
    if (arg.rest) p.assign(arg.rest);
  }
  if (mode === "+") { searchPatterns.set(name, p); return; }
  if (mode === "j") out.push(JSON.stringify({ ...(name ? { name } : {}), ...p.toJSON() }));
  else if (mode === "i") {
    out.push((name ? name + " " : "") + p.type + " size=" + p.size + " align=" + p.alignment + " (" + p.state() + ")");
    for (const f of p.fields()) out.push("  0x" + f.offset.toString(16).padStart(4, "0") + " " + String(f.size).padStart(4) +
      " " + f.path + " (" + f.type + (f.bits === undefined ? "" : ":" + f.bits) + ") = " + (f.defined ? JSON.stringify(f.value) : "unset"));
  } else out.push(p.toR2());
}

function magicCommand(rest: string, out: Out): void {
  if (!rest || ["?", "-h", "--help"].includes(rest)) {
    for (const line of MAGIC_HELP) out.push(line);
    return;
  }
  const opts = patternOptions(rest), arg = word(opts.rest);
  if (!arg.value || arg.rest) throw new Error("Usage: hexpatm [-f file] [-I dir] [-a N] Type");
  const p = new SearchPattern(searchProgram(opts.file, opts.includeDirs), arg.value, { alignment: opts.alignment });
  out.push(p.toMagic());
}

function patternAddress(expr: string): number {
  const address = Number(r2.cmdj("?j " + expr)?.uint64);
  if (!Number.isSafeInteger(address) || address < 0) throw new Error("invalid address");
  return address;
}

function exportCommand(tail: string, out: Out): void {
  const mode = tail[0] && !/\s/.test(tail[0]) ? tail[0] : "";
  const rest = (mode ? tail.substring(1) : tail).trim();
  if ((mode === "?" && !rest) || (!mode && ["-h", "--help"].includes(rest))) {
    for (const line of EXPORT_HELP) out.push(line);
    return;
  }
  if (!mode || mode === "f") {
    const opts = parseArgs(rest.split(/\s+/).filter(Boolean), true);
    annotationScript(target(opts, true).map((session) => ({ session })), out, opts.metadata);
    return;
  }
  if (mode !== "c" && mode !== "t") throw new Error("unknown export mode; see hexpat*?");
  const opts = patternOptions(rest), type = word(opts.rest);
  if (!type.value) throw new Error("missing export type; see hexpat*?");
  const program = searchProgram(opts.file, opts.includeDirs);
  let root: Pattern;
  if (type.rest) {
    if (opts.alignment !== undefined) throw new Error("--align requires a fixed layout without an address");
    const address = patternAddress(type.rest);
    const host = new R2Host(r2, programBase(program));
    const input = { size: () => host.size(), read: (offset: number, size: number) => host.read(offset, size) };
    root = decodeType(program, type.value, input, address - host.baseAddress).patterns[0];
  } else {
    root = fixedLayout(program, type.value, { alignment: opts.alignment, maxFields: 4096 }).root;
  }
  const layout = exportLayout(root);
  const bigEndian = r2.cmd("e cfg.bigendian").trim() === "true";
  if (mode === "c") {
    out.push(cStruct(r2, layout, bigEndian));
  } else {
    const command = printFormat(layout, bigEndian);
    if (Number(r2.cmd("pfs " + command.substring(command.indexOf(" ") + 1)).trim()) !== layout.size)
      throw new Error("pf cannot preserve the layout of " + layout.name);
    out.push(command);
  }
}

function treeCommand(tail: string, out: Out): void {
  const mode = tail[0] && "j*v?".includes(tail[0]) ? tail[0] : "";
  const rest = (mode ? tail.substring(1) : tail).trim();
  if (mode === "?" || rest === "-h" || rest === "--help") {
    for (const line of TREE_HELP) out.push(line);
    return;
  }
  const opts = patternOptions(rest, { alignment: false, metadata: mode === "*", cursor: mode === "v" }), arg = word(opts.rest);
  const cursor = mode === "v" ? patternAddress(opts.cursor || "$$c") : undefined;
  let targets: PatternTarget[];
  if (!arg.value) {
    if (opts.file || opts.includeDirs.length) throw new Error("missing type; see hexpatt?");
    targets = sessions.map((session) => ({ session }));
  } else {
    const last = sessions[sessions.length - 1];
    let p: Pattern | undefined;
    if (!opts.file && !arg.rest && last) {
      const instance = currentInstance(last);
      p = instance.get(arg.value);
      if (!p && /^[a-zA-Z_]\w*[.\[]/.test(arg.value)) {
        const v = instance.evaluateExpression(arg.value);
        if (!(v instanceof Pattern)) throw new Error("tree requires a pattern");
        p = v;
      }
    }
    if (p) {
      if (opts.includeDirs.length) throw new Error("-I requires -f when compiling types");
      targets = [{ session: last, selection: p }];
    } else {
      const program = searchProgram(opts.file, opts.includeDirs);
      const host = new R2Host(r2, programBase(program));
      host.includeDirs = opts.file ? opts.includeDirs : last.host.includeDirs;
      host.quiet = true;
      const address = patternAddress(arg.rest || "$$");
      const source = { file: opts.file || last.file, source: opts.file || last.source, program, host };
      const placement = { type: arg.value, address };
      targets = [{ session: decodePlacement(source, placement), placement }];
    }
  }
  if (mode === "j") {
    out.push(JSON.stringify(targets.flatMap((target) => {
      const { host } = target.session;
      const instance = currentInstance(target.session);
      return targetPatterns(target).filter((p) => !p.hidden).map((p) => patternToJson(instance, p, { base: host.baseAddress }));
    })));
  } else if (mode === "*") {
    annotationScript(targets, out, opts.metadata);
  } else if (cursor !== undefined && targets.length) {
    const color = Number(r2.cmd("e scr.color").trim()) || 0;
    const views = targets.map((target) => ({ instance: currentInstance(target.session),
      base: target.session.host.baseAddress, roots: targetPatterns(target), rangeIndex: target.session.rangeIndex }));
    dumpPatternView(views, cursor, color, out.push);
  } else {
    const color = Number(r2.cmd("e scr.color").trim()) > 0;
    for (const target of targets) {
      const { host } = target.session;
      const instance = currentInstance(target.session);
      dumpTree(instance, out.push, { base: host.baseAddress, color, patterns: targetPatterns(target) });
    }
    if (!targets.length) out.push("no patterns loaded, run 'hexpatt?' for help");
  }
}

function hexViewCommand(tail: string, out: Out): void {
  const json = tail.startsWith("j");
  const expression = (json ? tail.slice(1) : tail).trim();
  if (expression === "?" || expression === "-h" || expression === "--help") {
    for (const line of HEX_HELP) out.push(line);
    return;
  }
  const block = json ? undefined : r2.cmdj("bj");
  const start = Number(r2.cmdj("?j $$")?.uint64);
  const length = expression ? Number(r2.cmdj("?j " + expression)?.uint64) : json ? 1 : Number(block?.blocksize);
  if (!Number.isSafeInteger(start) || start < 0) throw new Error("invalid seek address");
  const end = start + length;
  if (!Number.isSafeInteger(length) || length < 0 || !Number.isSafeInteger(end)) throw new Error("invalid hexdump length");
  if (block?.blocksize_limit > 0 && length > block.blocksize_limit) throw new Error("hexdump length exceeds the max block size (bm)");

  const color = json ? 0 : Number(r2.cmd("e scr.color").trim()) || 0;
  const matches: PatternMatch[] = [];
  const fields: (PatternJson & { file: string; path: string })[] = [];
  const stale: { file: string; error: string }[] = [];
  for (const { instance, host, file, stale: error, rangeIndex } of json || color ? sessions : []) {
    if (!instance) {
      if (error) stale.push({ file, error });
      continue;
    }
    const base = host.baseAddress;
    quietly(host, () => {
      for (const match of patternsInRange(instance, start - base, end - base, instance.patterns, rangeIndex)) {
        const absolute = { ...match, start: base + match.start, end: base + match.end };
        if (json) {
          fields.push({ file, path: fieldPath(match.path),
            ...patternToJson(instance, match.pattern, { base, shallow: true }),
            addr: absolute.start, offset: match.start, size: match.end - match.start, color: matchColor(match) });
        } else {
          matches.push(absolute);
        }
      }
    });
  }
  if (json) {
    out.push(JSON.stringify({ addr: start, size: length, patterns: fields, stale: stale.length ? stale : undefined }));
  } else if (length) {
    const bytes = new R2Host(r2).read(start, length);
    const [cols, pairs, address, hex, ascii] = r2.cmd("e hex.cols;e hex.pairs;e hex.addr;e hex.bytes;e hex.ascii").trim().split("\n");
    const columns = Number(cols);
    dumpHexView(bytes, start, matches, {
      columns: Number.isSafeInteger(columns) && columns > 0 ? columns : 16,
      pairs: pairs === "true", address: address === "true", hex: hex === "true", ascii: ascii === "true",
      color,
    }, out.push);
  }
}

function parseArgs(args: string[], allowMetadata = false) {
  const r = { quiet: false, includeDirs: [] as string[], file: "", metadata: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-q") r.quiet = true;
    else if (a === "-I") r.includeDirs.push(args[++i] || ".");
    else if (allowMetadata && a === "--meta") r.metadata = true;
    else r.file = a;
  }
  return r;
}

function programBase(program: A.Program): number {
  const ba = (pragma(program, "base_address") || "").match(/0x[0-9a-fA-F]+|\d+/);
  return ba ? parseInt(ba[0]) : R2Host.binBaseAddress(r2);
}

function load(file: string, includeDirs: string[], quiet = false): Session {
  const host = new R2Host(r2);
  const source = file;
  const inline = file.startsWith(B64);
  const src = inline ? b64(file.substring(B64.length), true) : host.readFile(file);
  if (inline) file = "base64";
  else if (!src || src.trim() === "") throw new Error("cannot read " + file);
  host.includeDirs = includeDirs;
  host.quiet = quiet;
  const program = compile(src || "", host, file);
  host.baseAddress = programBase(program);
  return { file, source, program, instance: evaluate(program, host), host, rangeIndex: new PatternRangeIndex() };
}

function decodePlacement(source: PatternSource, placement: Placement): Session {
  return { ...source, instance: decodeType(source.program, placement.type, source.host, placement.address - source.host.baseAddress),
    rangeIndex: new PatternRangeIndex() };
}

/** Sessions to show: the given file (replacing the loaded ones) or all loaded. */
function target(a: ReturnType<typeof parseArgs>, quietPrints = false): Session[] {
  if (!a.file) return sessions;
  const s = load(a.file, a.includeDirs, quietPrints);
  s.host.quiet = false;
  sessions.length = 0;
  sessions.push(s);
  return a.quiet ? [] : sessions;
}

const ANNOTATION_PREFIX = "hexpat.gen.";
const APPLIED_EXPORTS = "hexpat/exports/";

function targetPatterns(target: PatternTarget): Pattern[] {
  return target.selection ? [target.selection] : currentInstance(target.session).patterns;
}

function patternPath(pattern: Pattern): string[] {
  const path: string[] = [];
  for (let p: Pattern | undefined = pattern; p; p = p.parent) {
    if (p.parent?.pointee === p) path.push("deref");
    else if (p.parent?.kind === "array") path.push(p.name.replace(/^\[(\d+)\]$/, "$1"));
    else path.push(p.name);
  }
  return path.reverse();
}

/** FNV-1a keeps scope names short even for inline sources and template types. */
function annotationScope({ source, host }: PatternSource, placement?: Placement, path?: string[]): string {
  const key = JSON.stringify([source, host.includeDirs, host.baseAddress, placement, path]);
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < key.length; i++) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(key.charCodeAt(i))) * 0x100000001b3n);
  }
  return ANNOTATION_PREFIX + hash.toString(16).padStart(16, "0");
}

function flagPath(path: string[]): string {
  return path.map((segment) => {
    if (!segment) return "_x";
    return segment.replace(/_x|[^a-zA-Z0-9_]/g, (s) =>
      "_x" + s.charCodeAt(0).toString(16).padStart(4, "0") + s.slice(1));
  }).join(".");
}

/** Printable ASCII only (non-printables become '.'), capped for comments. */
function printable(s: string, max = 64): string {
  const t = s.replace(/[^\x20-\x7e]/g, ".");
  return t.length > max ? t.substring(0, max) + "..." : t;
}

function appliedKey(scope: string): string {
  return APPLIED_EXPORTS + scope.slice(ANNOTATION_PREFIX.length);
}

function appliedExports(): Map<string, { recipe: number; metadata: boolean }> {
  const applied = new Map<string, { recipe: number; metadata: boolean }>();
  for (const line of r2.cmd("k " + APPLIED_EXPORTS + "*").trim().split("\n").sort()) {
    const match = /^([0-9a-f]{16})=(flags|meta)\.(\d+)$/.exec(line);
    const recipe = Number(match?.[3]);
    if (match && Number.isSafeInteger(recipe)) applied.set(ANNOTATION_PREFIX + match[1], { recipe, metadata: match[2] === "meta" });
  }
  return applied;
}

function currentIO(): string {
  const file = r2.cmdj("ij")?.core;
  return JSON.stringify([file?.fd, file?.file]);
}

function findPattern(instance: PatternInstance, path: string[]): Pattern | undefined {
  let pattern = instance.patterns.find((p) => p.name === path[0]);
  for (const part of path.slice(1)) {
    if (!pattern) return undefined;
    if (pattern.kind === "array" && /^\d+$/.test(part)) pattern = pattern.entry(Number(part));
    else if (pattern.kind === "pointer" && part === "deref") pattern = pattern.pointee;
    else pattern = pattern.member(part);
  }
  return pattern;
}

/** Integers read better in hex in the disassembly; everything else as formatted. */
function commentValue(inst: PatternInstance, p: Pattern): string {
  const v = inst.value(p);
  if (typeof v === "bigint" && !p.enumInfo && !p.formatFn && !p.transformFn) return v < 0n ? "-0x" + (-v).toString(16) : "0x" + v.toString(16);
  return inst.formatPattern(p, true);
}

function annotationScript(targets: PatternTarget[], out: Out, withMetadata: boolean): void {
  const io = currentIO();
  const commands = ["fs+hexpat"];
  const recipes = new Map<number, AnnotationRecipe>();
  for (const { recipe } of appliedExports().values()) nextRecipe = Math.max(nextRecipe, recipe);
  for (const { session, placement, selection } of targets) {
    const path = selection ? patternPath(selection) : undefined;
    const scope = annotationScope(session, placement, path);
    const { file, source, program, host } = session;
    const recipe = placement
      ? { scope, io, source: { file, source, program, host }, placement }
      : { scope, io, sessionScope: annotationScope(session), path };
    const id = ++nextRecipe;
    recipes.set(id, recipe);
    quietly(host, () => appendAnnotations(scope, session, commands, withMetadata, path, selection));
    // The marker is written by the emitted script, so a preview does not apply the scope.
    commands.push("k " + appliedKey(scope) + "=" + (withMetadata ? "meta." : "flags.") + id);
  }
  commands.push("fs-");
  for (const [id, recipe] of recipes) annotationRecipes.set(id, recipe);
  out.push(commands.join("\n"));
}

function appendAnnotations(scope: string, session: Session, commands: string[], withMetadata: boolean, selectionPath?: string[], selection?: Pattern): void {
  const inst = currentInstance(session);
  const { host } = session;
  const base = host.baseAddress;
  const metadata: string[] = [];
  const names = new Map<string, number>();
  commands.push("f-" + scope + ".*");
  walkPatterns(inst, (p: Pattern, path: string[]) => {
    if (p.local || p.section !== 0) return false;
    const addr = "0x" + (base + p.offset).toString(16);
    const fullPath = selectionPath ? selectionPath.concat(path.slice(1)) : path;
    const key = scope + "." + flagPath(fullPath);
    const count = names.get(key) || 0;
    names.set(key, count + 1);
    const name = count ? key + ".." + count : key;
    const color = patternColor(p);
    commands.push("f " + name + " " + Math.max(1, p.size) + " @ " + addr);
    if (color) commands.push("fc " + name + "=rgb:" + color);
    if (p.comment) commands.push("fC " + name + " base64:" + b64(printable(p.comment, 256)));
    if (p.kind === "string" || p.kind === "wstring") {
      if (withMetadata) {
        metadata.push("Cs " + p.size + " @ " + addr);
        metadata.push("CCu base64:" + b64(p.typeName + " " + p.name + " = " + printable(String(inst.value(p)))) + " @ " + addr);
      }
      return false;
    }
    if (p.kind === "array" && p.proto && !p.proto.isComposite()) {
      if (withMetadata && p.count && p.proto.kind !== "enum") metadata.push("Cd " + p.proto.size + " " + p.count + " @ " + addr);
      return false;
    }
    if (!withMetadata) return true;
    if (p.kind === "pointer") {
      metadata.push("CCu base64:" + b64(p.typeName + " " + p.name + " = 0x" + (base + Number(inst.value(p))).toString(16)) + " @ " + addr);
      return true;
    }
    if (!p.isComposite() && p.kind !== "padding") {
      if (p.kind !== "bitfield_field") metadata.push("Cd " + p.size + " @ " + addr);
      const t = p.kind === "bitfield_field" ? p.typeName + ":" + p.bits : p.typeName;
      metadata.push("CCu base64:" + b64((t ? t + " " : "") + p.name + " = " + commentValue(inst, p)) + " @ " + addr);
    }
    return true;
  }, selection ? [selection] : inst.patterns);
  if (metadata.length) {
    commands.push("CS+" + scope, "C-*");
    for (const command of metadata) commands.push(command);
    commands.push("CS-");
  } else {
    commands.push("CS-" + scope);
  }
}

function annotationCleanup(out: Out): void {
  const spaces = r2.cmdj("CSj") as { name: string }[];
  out.push("fs+hexpat");
  out.push("f-" + ANNOTATION_PREFIX + "*");
  out.push("fs-");
  for (const { name } of spaces) {
    if (name.startsWith(ANNOTATION_PREFIX) && /^[0-9a-f]{16}$/.test(name.slice(ANNOTATION_PREFIX.length))) {
      out.push("CS-" + name);
    }
  }
  for (const scope of appliedExports().keys()) out.push("k " + appliedKey(scope) + "=");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clearAnnotations(scope: string): void {
  r2.cmd("fs+hexpat\nf-" + scope + ".*\nfs-\nCS-" + scope);
}

/** Rebuild each loaded layout, then replace only annotation scopes that were applied. */
function refresh(out: Out, written = false): number {
  let layouts = 0, scopes = 0;
  const problems: string[] = [];
  const loaded = new Map<string, Session>();
  for (const session of sessions) {
    const { program, host, file } = session;
    loaded.set(annotationScope(session), session);
    session.rangeIndex = new PatternRangeIndex();
    try {
      session.instance = quietly(host, () => evaluate(program, host));
      session.stale = undefined;
      layouts++;
    } catch (error) {
      session.instance = undefined;
      session.stale = errorText(error);
      problems.push(file + ": layout is stale (" + session.stale + ")");
    }
  }

  const applied = appliedExports();
  const io = applied.size ? currentIO() : "";
  for (const [scope, settings] of applied) {
    const recipe = annotationRecipes.get(settings.recipe);
    if (!recipe || recipe.scope !== scope || recipe.io !== io) continue;
    try {
      let session: Session | undefined;
      let selection: Pattern | undefined, path: string[] | undefined;
      if ("placement" in recipe) {
        session = decodePlacement(recipe.source, recipe.placement);
      } else {
        session = loaded.get(recipe.sessionScope);
        if (!session) continue; // An unloaded source leaves its exported snapshot in r2.
        path = recipe.path;
        if (path && session.instance) selection = findPattern(session.instance, path);
      }
      if (!session.instance || (path && !selection)) {
        clearAnnotations(scope);
        continue;
      }
      const commands = ["fs+hexpat"];
      quietly(session.host, () => appendAnnotations(scope, session, commands, settings.metadata, path, selection));
      commands.push("fs-");
      r2.cmd(commands.join("\n"));
      scopes++;
    } catch (error) {
      clearAnnotations(scope);
      const file = "placement" in recipe ? recipe.source.file : loaded.get(recipe.sessionScope)?.file;
      problems.push((file || scope) + ": could not refresh annotations (" + errorText(error) + ")");
    }
  }

  if (!written) out.push("refreshed " + layouts + (layouts === 1 ? " layout" : " layouts") +
    " and " + scopes + (scopes === 1 ? " annotation scope" : " annotation scopes"));
  for (const problem of problems) console.error("hexpat: " + (written ? "bytes written, " : "") + problem);
  return problems.length;
}

function list(out: Out, json: boolean): void {
  if (json) {
    out.push(JSON.stringify(sessions.map((s, i) => ({
      index: i, file: s.file, base: s.host.baseAddress, stale: s.stale,
      patterns: (s.instance?.patterns || []).map((p) => ({ name: p.name, type: p.typeName, addr: s.host.baseAddress + p.offset, size: p.size })),
    }))));
    return;
  }
  sessions.forEach((s, i) => {
    if (!s.instance) { out.push(i + " " + s.file + " (stale: " + s.stale + ")"); return; }
    out.push(i + " " + s.file + " (" + s.instance.patterns.length + " patterns)");
    for (const p of s.instance.patterns) {
      out.push("  0x" + (s.host.baseAddress + p.offset).toString(16).padStart(8, "0") + " " + String(p.size).padStart(6) + "  " + p.name + " (" + p.typeName + ")");
    }
  });
}

/** Number of member declarations in a struct/union/bitfield body (including conditional ones). */
function countFields(body: A.Stmt[]): number {
  let n = 0;
  for (const st of body) {
    switch (st.s) {
      case "decl": n++; break;
      case "multi": n += st.decls.length; break;
      case "if": n += countFields(st.then) + countFields(st.else || []); break;
      case "while": case "for": case "try": case "block": case "nsctx": n += countFields(st.body); break;
      case "match": for (const c of st.cases) n += countFields(c.body); break;
    }
  }
  return n;
}

/** One line summary of the loaded sessions: types with their field counts, functions and placed patterns. */
function stats(ss: Session[]): string {
  const comp: string[] = [];
  let enums = 0, fns = 0, patterns = 0, size = 0;
  for (const s of ss) {
    const instance = currentInstance(s);
    for (const st of s.program.body) {
      if (st.s === "struct" || st.s === "union" || st.s === "bitfield") comp.push(st.ns.concat(st.name).join("::") + ":" + countFields(st.body));
      else if (st.s === "enum") enums++;
      else if (st.s === "fn") fns++;
    }
    patterns += instance.patterns.length;
    for (const p of instance.patterns) size += p.size;
  }
  return "types " + comp.length + (comp.length ? " (" + comp.join(" ") + ")" : "") +
    " enums " + enums + " fns " + fns + " patterns " + patterns + " size " + size;
}

function hexpatCommand(cmd: string): void {
  const out = new Out();
  const sub = cmd.substr(6, 1);
  const rest = cmd.substr(sub === " " || sub === "" ? 6 : 7).trim();
  const args = rest.split(/\s+/).filter((x) => x);
  try {
    for (const s of sessions) s.instance?.invalidateData();
    switch (sub) {
      case "?": case "h": for (const l of HELP) out.push(l); break;
      case "": case " ":
        if (args.indexOf("-h") >= 0 || args.indexOf("--help") >= 0) { for (const l of HELP) out.push(l); break; }
        const targets = target(parseArgs(args));
        if (targets.length === 0 && args.length === 0) {
          out.push("no patterns loaded, run 'hexpat?' for help");
        } else {
          for (const s of targets) currentInstance(s).dump(out.push, s.host.baseAddress);
        }
        break;
      case "+": {
        const a = parseArgs(args);
        if (!a.file) { out.push("Usage: hexpat+ [-I dir] file"); break; }
        const s = load(a.file, a.includeDirs);
        sessions.push(s);
        if (!a.quiet) out.push((sessions.length - 1) + " " + s.file + " (" + currentInstance(s).patterns.length + " patterns)");
        break;
      }
      case "-": {
        if (cmd.charAt(7) === "*") {
          if (rest !== "*") throw new Error("Usage: hexpat-*");
          annotationCleanup(out);
        } else if (rest === "v") out.push(VERSION);
        else if (rest === "" || rest === "*") sessions.length = 0;
        else {
          const n = parseInt(rest, 10);
          if (isNaN(n) || n < 0 || n >= sessions.length) throw new Error("no loaded pattern file #" + rest);
          sessions.splice(n, 1);
        }
        break;
      }
      case "j": {
        const all: any[] = [];
        for (const s of target(parseArgs(args), true)) for (const j of toJson(currentInstance(s), { base: s.host.baseAddress })) all.push(j);
        out.push(JSON.stringify(all));
        break;
      }
      case "*": exportCommand(cmd.substring(7), out); break;
      case "l": list(out, rest === "j" || args[0] === "j"); break;
      case "s": {
        // errors go to stdout too, so frontends get a single line in any case
        try {
          out.push(stats(target(parseArgs(args), true)));
        } catch (e) {
          out.push("error: " + (e instanceof Error ? e.message : String(e)));
        }
        break;
      }
      case "e": {
        if (!rest) { out.push("Usage: hexpate expr (e.g. header.value = 3)"); break; }
        const session = sessions[sessions.length - 1];
        const host = session?.host || new R2Host(r2, R2Host.binBaseAddress(r2));
        const instance = session ? currentInstance(session) : evaluate(compile("", undefined), host);
        const writes = host.writes;
        let completed = false;
        try {
          const value = instance.evaluateExpression(rest);
          const description = instance.describe(value, host.baseAddress);
          if (description !== "") out.push(description);
          completed = true;
        } finally {
          if (host.writes !== writes) {
            const problems = refresh(out, true);
            if (!completed && !problems) console.error("hexpat: bytes written before expression failed");
          }
        }
        break;
      }
      case "r": {
        if (rest) out.push("Usage: hexpatr");
        else refresh(out);
        break;
      }
      case "p": patternCommand(cmd.substring(7), out); break;
      case "m": magicCommand(rest, out); break;
      case "t": treeCommand(cmd.substring(7), out); break;
      case "x": hexViewCommand(cmd.substring(7), out); break;
      default:
        for (const l of HELP) out.push(l);
    }
  } catch (e) {
    out.flush();
    console.error("hexpat: " + (e instanceof PatternError ? "error: " : "") + errorText(e));
    return;
  }
  out.flush();
}

(function () {
  const r2 = (globalThis as any).r2;
  if (!r2 || !r2.plugin) return; // not running inside r2
  r2.unload("core", "hexpat");
  r2.plugin("core", function () {
    return {
      name: "hexpat",
      license: "MIT",
      desc: "evaluate ImHex pattern (.hexpat) files",
      call: function (cmd: string) {
        if (!cmd.startsWith("hexpat")) return false;
        const c = cmd.charAt(6);
        if (c !== "" && " ?h+-j*lesprmtx".indexOf(c) < 0) return false;
        hexpatCommand(cmd);
        return true;
      },
    };
  });
})();
