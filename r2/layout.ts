import { Pattern } from "../lib/patterns";

type FieldKind = "unsigned" | "signed" | "float" | "char" | "bytes" | "padding";

interface Field {
  name: string;
  offset: number;
  width: number;
  count: number;
  kind: FieldKind;
  bigEndian: boolean;
}

interface Layout {
  name: string;
  size: number;
  fields: Field[];
}

const C_KEYWORDS = new Set((
  "alignas alignof auto bool break case char const constexpr continue default do double else enum extern " +
  "false float for goto if inline int long nullptr register restrict return short signed sizeof static " +
  "static_assert struct switch thread_local true typedef typeof typeof_unqual union unsigned void volatile " +
  "while _Alignas _Alignof _Atomic _BitInt _Bool _Complex _Decimal128 _Decimal32 _Decimal64 _Generic " +
  "_Imaginary _Noreturn _Static_assert _Thread_local"
).split(" "));

function identifier(input: string): string {
  const name = input.replace(/[^a-zA-Z0-9_]+/g, "_").slice(0, 100);
  return /^[a-zA-Z]/.test(name) && !C_KEYWORDS.has(name) ? name : "hexpat_" + name;
}

function fieldKind(p: Pattern): FieldKind {
  if (p.kind === "float" && (p.size === 4 || p.size === 8)) return "float";
  if (p.kind === "char" || p.kind === "string") return "char";
  if ([1, 2, 4, 8].includes(p.size) && !p.inner) {
    if (p.kind === "signed" || p.fieldKind === "signed") return "signed";
    if (["unsigned", "enum", "pointer", "bool", "char16"].includes(p.kind)) return "unsigned";
  }
  return "bytes";
}

/** Flatten structs and aggregate arrays. Keep scalar arrays compact and overlays as bytes. */
export function exportLayout(root: Pattern): Layout {
  if (!Number.isSafeInteger(root.size) || root.size <= 0 || root.size > 0x100000)
    throw new Error("export requires a nonempty layout of at most 1 MiB");
  const names = new Set<string>();
  const unique = (path: string): string => {
    const base = identifier(path);
    let name = base;
    for (let i = 2; names.has(name); i++) name = base + "_" + i;
    names.add(name);
    return name;
  };
  const leaves: Field[] = [];
  const visit = (p: Pattern, path: string): void => {
    if (p.local || p.section !== root.section || p.kind === "padding" || !p.size) return;
    if (p.kind === "struct") {
      for (const child of p.children || []) visit(child, path ? path + "_" + child.name : child.name);
      return;
    }
    if (p.kind === "array" && !p.proto) {
      for (let i = 0; i < p.entryCount(); i++) visit(p.entry(i)!, path + "_" + i);
      return;
    }
    if (leaves.length >= 4096) throw new Error("export exceeds 4096 fields");
    const scalar = p.proto || p;
    const kind = fieldKind(scalar);
    const width = kind === "bytes" || kind === "char" ? 1 : scalar.size;
    leaves.push({ name: unique(path || "value"), offset: p.offset - root.offset, width,
      count: p.size / width, kind, bigEndian: scalar.be });
  };
  visit(root, "");
  const fields: Field[] = [];
  const pad = (offset: number, count: number): void => {
    if (count > 0) fields.push({ name: unique("padding_" + offset.toString(16)), offset,
      width: 1, count, kind: "padding", bigEndian: false });
  };
  let end = 0;
  for (const f of leaves.sort((a, b) => a.offset - b.offset)) {
    if (!Number.isSafeInteger(f.offset) || !Number.isSafeInteger(f.count) || f.offset < end
        || f.offset + f.width * f.count > root.size)
      throw new Error("overlapping or out-of-range export field '" + f.name + "'");
    pad(end, f.offset - end);
    fields.push(f);
    end = f.offset + f.width * f.count;
  }
  pad(end, root.size - end);
  return { name: identifier(root.typeName || root.name || "layout"), size: root.size, fields };
}

function repeat(code: string, count: number): string {
  return count === 1 ? code : "[" + count + "]" + code;
}

export function printFormat(layout: Layout, bigEndian: boolean): string {
  const format: string[] = [], names: string[] = [];
  for (const f of layout.fields) {
    if (f.kind === "padding") {
      format.push(repeat(".", f.count));
      continue;
    }
    if (f.width > 1 && bigEndian !== f.bigEndian) {
      format.push("e");
      bigEndian = f.bigEndian;
    }
    let code: string;
    switch (f.kind) {
      case "bytes": format.push("[" + f.count + "]X"); names.push(f.name); continue;
      case "char": code = "c"; break;
      case "float": code = f.width === 4 ? "f" : "F"; break;
      case "signed": code = "n" + f.width; break;
      case "unsigned":
        code = f.width === 1 ? "b" : f.count === 1 ? { 2: "w", 4: "d", 8: "q" }[f.width]! : "N" + f.width;
        break;
    }
    format.push(repeat(code, f.count));
    names.push(f.name);
  }
  return "pf." + layout.name + " " + format.join("") + (names.length ? " " + names.join(" ") : "");
}

interface CMember {
  name: string;
  offset: number;
  type: string;
  count: number;
}

function cMembers(layout: Layout, bigEndian: boolean, bytesOnly = false): CMember[] {
  return layout.fields.map(({ name, offset, width, count, kind, bigEndian: fieldEndian }) => {
    // Natural C alignment must preserve both the offset and sizeof(struct).
    if (bytesOnly || (width > 1 && (offset % width || layout.size % width || fieldEndian !== bigEndian)))
      return { name, offset, type: "char", count: width * count };
    const type = kind === "signed" ? "int" + width * 8 + "_t"
      : kind === "unsigned" ? "uint" + width * 8 + "_t"
        : kind === "float" ? (width === 4 ? "float" : "double") : "char";
    return { name, offset, type, count };
  });
}

function declaration(name: string, fields: CMember[], newline: string): string {
  return ["struct " + name + " {", ...fields.map((f) =>
    "  " + f.type + " " + f.name + (f.count === 1 ? "" : "[" + f.count + "]") + ";"), "};"].join(newline);
}

export function cStruct(r2: R2JsBridge, layout: Layout, bigEndian: boolean): string {
  // Import a temporary tag to query the parser without touching any user type.
  const prefix = "hexpat_export_probe";
  let probe = prefix;
  for (let i = 2; r2.cmd("tk " + probe).trim(); i++) probe = prefix + "_" + i;
  const matches = (fields: CMember[]): boolean => {
    const key = "struct." + probe;
    try {
      r2.cmd('"td ' + declaration(probe, fields, " ") + '"');
      if (r2.cmd("tk " + key).trim() !== fields.map((f) => f.name).join(",")) return false;
      if (Number(r2.cmd("tss " + probe).trim()) !== layout.size) return false;
      return fields.every((f) => {
        const [type, offset, count] = r2.cmd("tk " + key + "." + f.name).trim().split(",");
        return type === f.type && Number(offset) === f.offset && Number(count) === (f.count === 1 ? 0 : f.count);
      });
    } finally { r2.cmd("t- " + probe); }
  };
  let fields = cMembers(layout, bigEndian);
  if (!matches(fields)) {
    fields = cMembers(layout, bigEndian, true);
    if (!matches(fields)) throw new Error("cparse cannot preserve the layout of " + layout.name);
  }
  const header = fields.some((f) => f.type.endsWith("_t")) ? "#include <stdint.h>\n\n" : "";
  return header + declaration(layout.name, fields, "\n");
}
