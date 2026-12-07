import { PatternInstance, Pattern, PatternMatch, patternsInRange } from "../lib/index";
import { patternByteRange, PatternRangeIndex } from "../lib/output";
import { MAIN_SECTION } from "../lib/patterns";
import { compareFields, foreground, matchColor } from "./hexview";

interface PatternView {
  instance: PatternInstance;
  roots: Pattern[];
  base: number;
  rangeIndex: PatternRangeIndex;
}

const ARRAY_ROWS = 8;

/** Render the fields with bare addresses that panels can treat as seek targets. */
export function dumpPatternView(views: PatternView[], cursor: number, color: number, print: (s: string) => void): void {
  let selected: PatternMatch | undefined;
  for (const { instance, roots, base, rangeIndex } of views) {
    for (const match of patternsInRange(instance, cursor - base, cursor - base + 1, roots, rangeIndex)) {
      if (!selected || compareFields(match, selected) < 0) selected = match;
    }
  }
  const ancestors = new Map<Pattern, Pattern>();
  const focus = selected?.pattern;
  for (let child = focus; child?.parent; child = child.parent) ancestors.set(child.parent, child);

  for (const { instance, roots, base } of views) {
    const visit = (pattern: Pattern, path: string[], indent: string): void => {
      if (pattern.hidden || pattern.kind === "padding") return;
      const { start, end } = patternByteRange(pattern);
      if (!pattern.local && pattern.section === MAIN_SECTION && start < end) {
        const address = "0x" + (base + start).toString(16).padStart(8, "0");
        const active = pattern === focus;
        const style = color ? (active ? "\x1b[7m" : foreground(matchColor({ pattern, path, start, end }), color)) : "";
        const value = instance.describePattern(pattern, base, pattern.name, false)
          .replace(/[\x00-\x1f\x7f]/g, (c) => "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0"));
        print(address + (active ? " > " : "   ") + style + indent + value + (style ? "\x1b[0m" : ""));
      }
      if (pattern.sealed) return;
      const childIndent = indent + "  ";
      const child = (p: Pattern, key: string): void => visit(p, path.concat(key), childIndent);
      if (pattern.kind === "array") {
        const count = pattern.entryCount();
        const index = Number(ancestors.get(pattern)?.name.match(/^\[(\d+)\]$/)?.[1] ?? 0);
        const first = Math.max(0, Math.min(index - Math.floor(ARRAY_ROWS / 2), count - ARRAY_ROWS));
        const last = Math.min(count, first + ARRAY_ROWS);
        if (first) print("             " + indent + "... (" + first + " earlier)");
        for (let i = first; i < last; i++) child(pattern.entry(i)!, String(i));
        if (last < count) print("             " + indent + "... (" + (count - last) + " more)");
      } else if (pattern.kind === "pointer") {
        if (pattern.pointee) child(pattern.pointee, "deref");
      } else if (pattern.isComposite()) {
        for (const p of pattern.children || []) child(p, p.name);
      }
    };
    for (const root of roots) visit(root, [root.name], "");
  }
}
