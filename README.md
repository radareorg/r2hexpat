# r2hexpat

[![CI](https://github.com/radareorg/r2hexpat/actions/workflows/ci.yml/badge.svg)](https://github.com/radareorg/r2hexpat/actions/workflows/ci.yml)

ImHex Pattern Language (`.hexpat`) implementation in TypeScript, shipped as a
host-independent library plus an r2js plugin.

--pancake

<p align="center"><img src="hexpat.jpg" alt="r2hexpat"></p>

## Build

You need radare2 and r2frida (for the `r2frida-compile` program) installed.

```
make
make user-install
```

## Run

r2 -q -i hexpat.r2.js -c 'hexpat demo/test.hexpat' /bin/ls

See [worked examples](doc/examples.md) for visual cursor tracking, field edits,
exports and masked searches.

Commands (all output goes through r2's console, so `~grep` and `|` work):

| command | description |
| --- | --- |
| `hexpat [-q] [-I dir] [file]` | evaluate file (replacing the loaded ones) and show its patterns; without file show the loaded ones |
| `hexpat+ [-I dir] file` | evaluate file and add it to the loaded ones |
| `hexpat- [n]` | unload all loaded files (or the nth) |
| `hexpat-v` | show the r2hexpat version |
| `hexpatj [file]` | patterns as JSON (`hexpatj~{}` to indent) |
| `hexpat*f [--meta] [file]` | export flags, colors and flag comments, with optional address metadata (`hexpat*` is an alias) |
| `hexpat*c [options] Type [address]` | export a C declaration for cparse |
| `hexpat*t [options] Type [address]` | export a named `pf` format (`.hexpat*t` registers it) |
| `hexpat*?` | export syntax and examples |
| `hexpat-*` | export cleanup of generated annotations (`.hexpat-*` applies it) |
| `hexpatl[j]` | list loaded files and their top-level patterns |
| `hexpate expr` | evaluate an expression or assignment in the last loaded file (`hexpate sizeof(header)`, `hexpate header.value = 3`) |
| `hexpatr` | refresh loaded layouts and applied annotations after external I/O edits |
| `hexpatp[?+=-ijl] ...` | build partial instances and masked search patterns (`hexpatp?` for help) |
| `hexpatm [options] Type` | print a libmagic header decoder (`hexpatm?` for help) |
| `hexpatt[j*v] [options] [Type [address]\|pattern]` | view a type at an address or a loaded pattern as a tree, JSON, r2 commands or a cursor-aware view (`hexpatt?` for help) |
| `hexpatx[j] [length]` | colored hexdump or JSON field lookup at the current seek (`hexpatx?` for help) |
| `hexpats [file]` | one-line summary (types with their field count, enums, functions, patterns, size) or the error, meant for status bars |
| `hexpat?` | help |

Any `file` argument can be `base64:<data>` to evaluate the encoded source
directly, so frontends (like iaito) can feed the contents of an editor on every
change and show `hexpats base64:...` in a status bar for live feedback.

Addresses are r2 addresses: pattern offsets are translated by the binary's
base address (`ij.bin.baddr`), or `#pragma base_address 0x...`.

`hexpate header.value = 3` writes the field's bytes through r2 I/O, using its
declared size and byte order. Compound assignments (`+=`, `|=`, etc.), array
entries and bitfield members also work. Open r2 with `-w`, or enable
`e io.cache=true` to stage edits in r2's write cache. Successful assignments
refresh the loaded layouts and applied annotations. Run `hexpatr` after
editing bytes with `wx` or resetting the I/O cache. If a write succeeds and
the new data fails evaluation, r2hexpat reports the write, marks the layout
stale, and clears its applied annotations. Correct the data through r2 I/O
and run `hexpatr` to restore them. Fields with `[[transform(...)]]` require
editing the underlying bytes.
Quote the whole r2 command when it contains operators that r2 handles itself,
for example `"hexpate header.value |= 8"` or `"hexpate header.value >= 3"`.

## Address-bound trees and flag colors

`hexpatt` displays a type's fields as a tree. Each row starts with its address
or `local` and includes the field's value or size and evaluated attributes
such as `color`, `comment` and `name`.

```text
hexpatt -f types.hexpat Header @ 0x100
hexpat -q types.hexpat
hexpatt Header 0x100
hexpatt header
hexpatt header.inner
hexpatt
```

A type uses the current r2 seek when no address is given; an explicit address
can be an r2 expression or flag name. `-f file` supplies types without loading
the file's placements, executing its top-level statements or calling `main()`.
It accepts `base64:` sources and `-I dir` for includes. Without `-f`, types come
from the last loaded file. Type decoding follows ordinary hexpat declarations,
including data-dependent arrays and pointers, and honors the binary base
address or `#pragma base_address`. These one-shot views preserve loaded files
and search instances. A loaded pattern name or nested path shows its existing
tree; no arguments shows all loaded patterns.

Rows display their color attributes even with `e scr.color=0`; enabling colors
also colors the rows. Enclosing aggregate colors apply to members that have no
explicit color of their own. `hexpattj` and `hexpatj` expose `color`, `comment`,
`displayName` and evaluated `attributes` in JSON.

`hexpat*f`, `hexpat*` and `hexpatt*` export flags in the `hexpat` flagspace. Flag names
have the form `hexpat.gen.<scope>.<field.path>`, including the full path for
nested selections. Each loaded source, type placement and selected subtree
has its own scope. Reapplying the same target replaces its previous flags
and their metadata. Colors and pattern comments use `fc` and `fC`.

Add `--meta` before the file or type to export decoded value comments and
`Cd`/`Cs` data hints into the target's metaspace. Reapplying with `--meta`
replaces that metadata. Reapplying with the default flags-only mode clears
it. Both modes preserve metadata in other metaspaces.

Refresh keeps the flags-only or `--meta` settings of each applied scope,
including one-shot placements, for exports applied in the current plugin
session. Unloading a pattern file leaves the annotations from its loaded
patterns as a snapshot.

Open a scratch buffer with `r2 -q -i hexpat.r2.js malloc://64` and run the
following commands to apply the same colored header at two addresses. The
second application also adds decoded value comments to the annotated dump.

```text
e scr.color=3
.hexpatt* -f tests/tree_types.pat Header 0x0
.hexpatt* --meta -f tests/tree_types.pat Header 0x10
f~.value.count
pxa 16 @ 0x10
.hexpat-*
```

### Export one representation

The following commands run in r2 with the plugin loaded.

```text
.hexpat*f tests/export_types.pat
hexpat*c -f tests/export_types.pat WordPair > /tmp/word_pair.h
to /tmp/word_pair.h
.hexpat*t -f tests/export_types.pat Record
pf.Record @ 0x20
```

Use the dot prefix to apply the flag script or register the named print format.
`hexpat*c` prints a header you can import with `to`. Each command selects just
one representation.

C and `pf` exports use the last loaded source or compile the types from
`-f file`. They use a fixed packed layout by default. Pass `-a 2`, `4`, `8`,
or `16` to choose the maximum field alignment. For a data-dependent layout,
pass a positional address such as `hexpat*t Counted 0x40`. That format describes
the instance read at that address.

The exporters flatten nested field names and preserve byte offsets and size.
The C export uses byte storage when cparse cannot preserve a typed layout or
when a field has a different byte order from the target. Named `pf` formats
decode numeric fields using the current `cfg.bigendian` as their starting
byte order. Re-export a format after changing that setting.

`hexpat-*` prints a removal script for flags and metaspaces owned by these
exports. Apply it with `.hexpat-*`, including after unloading the patterns.
`hexpat-` (or `hexpat- *`, with a space) unloads the pattern files.
Projects with older `hexpat.<field>` flags or address metadata need a one-time
manual cleanup of those annotations.

## Frida Luma patterns

`patterns/luma/` contains Luma's ELF, Mach-O, and PE/COFF patterns from
revision `a41bc8f`. [Luma source](https://github.com/frida/luma/tree/a41bc8f5bca7898013733fb2ee16e59877e22873/Patterns)
and [MIT license](patterns/luma/LICENSE.md).

The ELF pattern specifies the bit order of `.eh_frame_hdr` pointer encodings
for both little- and big-endian files.

Open the executable with `r2 -n` so the pattern reads file offsets. For example,
to decode a Mach-O file with the local plugin bundle, run:

```sh
r2 -n -q -i hexpat.r2.js -c 'hexpat patterns/luma/macho.hexpat' /bin/ls
```

Use `elf.hexpat` for ELF files and `pe.hexpat` for PE executables and COFF objects.

## Pattern-colored hexdumps

With the plugin loaded and a Game Boy ROM open in r2, run:

```text
e scr.color=3
hexpat -q patterns/gameboy.hexpat
hexpatx 32 @ 0x134
hexpatxj @ 0x147
```

`hexpatx` reads the current r2 bytes, including cached writes, and colors
the hex and ASCII columns from the loaded patterns. Its default length
is the r2 block size. It honors `scr.color`, `hex.cols`, `hex.pairs`,
`hex.addr`, `hex.bytes`, and `hex.ascii`. Colors come from pattern attributes
or a stable palette. Among overlapping fields, the deepest field wins,
then the smallest byte range, then the first field in tree order. Padding
and hidden fields leave gaps.

`hexpatxj` defaults to one byte and reports every matching pattern with its
full path, byte range, decoded value and comment where available. Overlapping
union members and bitfield fields appear together. Both commands use the
loaded layout and leave flags and address metadata untouched.

### Follow the hex cursor

`hexpattv` shows field addresses and values and highlights the field under
the cursor. Use it as the visual right column or as a panel alongside the
hex view. See the [cursor and Panels walkthrough](doc/examples.md#follow-a-struct-in-the-hexdump).

## Search patterns

`hexpatp` instantiates a type without a backing address. All fields start
**unset**. Set only the fields you know; the rest, including padding, become
wildcards. Its normal output is a single `bytes:mask` argument for r2's `/x`,
including bit masks for individual bitfield members:

```sh
r2 -q -i hexpat.r2.js \
  -c '/x `hexpatp -f demo/player.hexpat -a 8 Player health=100 lives=3`' target.bin
```

`-f` compiles types and constant globals from a file, resolving includes with
`-I dir`. It does not decode placements or execute the file's top-level code
or `main()`. Without `-f`, the last file loaded with `hexpat` supplies the types.
The file can also be `base64:<data>`. One-shot patterns do not create a named
instance or change r2 I/O.

For interactive use, create a named instance and refine it:

```text
hexpatp+ -f demo/player.hexpat -a 8 wanted Player
hexpatpi wanted
hexpatp= wanted health=100 lives=3 role=Role::Rogue position.z=3
hexpatp wanted
/x `hexpatp wanted`
hexpatp- wanted role position
hexpatpi wanted
hexpatpj wanted
hexpatpl
hexpatp- wanted
```

| command | result |
| --- | --- |
| `hexpatp [options] Type [field=expr ...]` | one-shot `/x` pattern |
| `hexpatp name` | named instance's `/x` pattern |
| `hexpatp+ [options] name Type [field=expr ...]` | create a named instance |
| `hexpatp= name field=expr ...` | set fields atomically |
| `hexpatp- name field ...` | unset fields or entire nested aggregates |
| `hexpatp- name` / `hexpatp- *` | delete one / all named instances |
| `hexpatpi name` / `hexpatpj name` | inspect fields as text / JSON |
| `hexpatpl` / `hexpatplj` | list named instances as text / JSON |

Options go before the type or instance name: `-f file`, `-I dir`, and
`-a N` (also `--align N`). Nested paths and constant array indices work, e.g.
`position.z=3` and `values[2]=0x1234`. Values are hexpat expressions, including
enum names, arithmetic, booleans, and quoted strings with spaces. Multiple
assignments can be separated by whitespace or commas. A zero value is **set**;
it constrains zero bytes with `ff` mask bytes. An unset field contributes no
mask bits. JSON reports `defined` for each leaf and `unset`, `partial` or `set`
for the instance. Overlapping union fields are independent constraints;
conflicting values are rejected, and unsetting one preserves the others.

Quote the whole r2 command when it contains r2 operators or template brackets,
for example `"hexpatp -f types.hexpat Array<u16,2> values[1]=1|2"`.

The default layout is packed (`-a 1`). `-a 2`, `4`, `8` or `16` aligns each
member to its natural alignment, capped at that number, and includes struct
tail padding in array strides. Power-of-two scalar widths use their width
as their natural alignment; other widths and ImHex bitfields align to one
byte. `[[packed]]` on a type and `[[align(N)]]` on a member override this policy.
Explicit `padding[N]` and aggregate `[[fixed_size(N)]]` remain wildcarded.
Pointer widths stay explicit (`Player *next : u64;` in the example).

This is an explicit layout policy: it does not infer a C ABI or implement C
bitfield packing. Files with a non-packed `abi` pragma require an explicit `-a` selection.
Choose the layout that matches the target; r2's `search.align` separately
controls candidate addresses (e.g. `e search.align=8`). For background, see
[Frida's packed and native layout example](https://frida.re/news/2026/10/02/frida-17-20-0-released/).

Search types must have fixed, contiguous layouts. Arrays sized by an unset
field, variable-length arrays, conditionals, address-dependent layouts, and
transformed values are rejected instead of guessing their layout. Setting a
length field does not make a dynamic type static. `hexpat` and `hexpate` still
decode and modify ordinary placed patterns as before.

## Magic header decoders

`hexpatm` exports a fixed type as a text magic file for r2's `pm` or `file -m`:

```text
hexpatm -f demo/test.hexpat MachHeader > /tmp/macho.magic
pm /tmp/macho.magic @ 0
```

Without `-f`, it uses the types from the last file loaded with `hexpat`.
It accepts the same `-f file`, `-I dir`, `-a N` / `--align N` options as
`hexpatp`, including `base64:` sources, and compiles types without decoding
placements or running top-level statements or `main()`. Exporting leaves
the loaded files and search instances intact.

The decoder prints nested field paths, fixed array entries and all union
views at their declared offsets and byte order. Integers, enums, booleans,
`char16` scalars and pointer addresses print their raw hexadecimal bits;
`float` and `double` print numeric values. Fixed `char` arrays and `char`
scalars print bounded strings; `char16` arrays use libmagic's string16 types.
Padding is omitted. Each field uses an unconditional `x` test: this decodes
the selected header type rather than identifying its file format by a
signature. The first rule checks that the whole fixed header is available.
Increase r2's block size (`b N`) when the header exceeds the current block.

Dynamic layouts, transformed fields, bitfields, integer/pointer widths other
than 1, 2, 4 or 8 bytes, and `float16` are rejected. Use ordinary `hexpat`
evaluation for those types. Library callers can export the same decoder
with `new SearchPattern(program, "MachHeader").toMagic()`; any assigned
search values are ignored.

## Library

The library in `lib/` never talks to radare2. Embedders implement
`HexpatHost` (`lib/host.ts`) to provide the data and resolve includes:

```ts
import { runHexpat, HexpatHost } from "./lib/index";

const host: HexpatHost = {
  size: () => data.length,
  read: (addr, size) => data.subarray(addr, addr + size),
  print: (msg) => console.log(msg),              // std::print output
  resolve: (path, from) => undefined,            // #include / import sources
};
const inst = runHexpat(src, host);
inst.dump();
```

`toJson(inst)` serializes the placed patterns, `inst.evaluateExpression(src)`
evaluates an expression or assignment in the global scope of an evaluated pattern and
`BufferHost` is a ready-made host over a `Uint8Array`. `HostHooks` adds
functions, types, pragma handlers and `in` variables, like the C++ runtime's
`addFunction`/`addType`/`addPragma`.

`decodeType(program, "Header", host, offset)` decodes one type at a host-relative
offset after preparing types and constants only. Its root pattern is named
`value` (with underscores added if a constant already uses that name).
`dumpTree(inst, print, { base, color, maxEntries })` renders a tree
with metadata; `patterns` can select specific roots.

Hosts can implement `write(addr, bytes)` for interactive field assignments;
read-only hosts reject those writes. Assignments while evaluating a pattern
file retain ImHex's value overrides and do not write host data.

`SearchPattern` exposes the same partial instances without r2:

```ts
import { compile, SearchPattern } from "./lib/index";

const program = compile(source); // optional host resolves includes
const wanted = new SearchPattern(program, "Player", { alignment: 8 });
wanted.set({ health: 100, lives: 3, position: { z: 3 } });
wanted.isDefined("role");        // false
wanted.get("role");              // undefined
wanted.set("health", 0);         // a defined zero
wanted.assign("role=Role::Rogue");
wanted.unset("position");        // clear all position fields
wanted.state();                  // "partial"
const { bytes, mask } = wanted.encode(); // independent Uint8Array copies
console.log(wanted.toR2());
console.log(JSON.stringify(wanted));
```

`set()` merges partial objects and arrays, or sets a single field path;
`unset()` with no argument clears the whole instance. `state(path)` reports
aggregate state, `fields()` returns field offsets and definition status, and
`get(path)` returns `undefined` for unset leaves. Integer values are decoded
as `bigint`; supply `bigint` for values beyond JavaScript's safe integer range.
A pointer set to `null` is a defined zero pointer. Strings fill their fixed
field and pad with zero bytes. `SearchOptions` also accepts `maxSize` (default
1 MiB) and `maxFields` (default 65536). The library reads no target bytes while
creating or editing a search instance.

## Test

    make check              # tsc type-check (lint)
    make test               # everything below
    make test-unit          # mock-host unit test
    make test-upstream      # upstream conformance suite under node
    make test-r2            # r2 golden tests: tests/*.hexpat vs .golden on tests/sample.bin
    make test-upstream-r2   # upstream suite inside r2's QuickJS (one r2 process)

`make test-corpus CORPUS=path/to/ImHex-Patterns` parses the whole
[ImHex-Patterns](https://github.com/WerWolv/ImHex-Patterns) corpus and
evaluates every pattern that ships sample data.

The conformance suite (`tests/upstream/`) holds the tests of the reference
C++ implementation, extracted by `tests/extract_upstream.py` from
`third_party/parser_cpp` and run against its `test_data`. Tests expected to
fail are listed in `tests/upstream/XFAIL`; `make test-upstream ARGS=-v`
shows errors and `ARGS=-u` regenerates the list. `sh tests/run_r2.sh -u`
regenerates the r2 goldens.

## Links

* [x64dbg data explorer](https://github.com/x64dbg/DataExplorer)
* [PatternLanguage C++ parser](https://github.com/WerWolv/PatternLanguage)
* [Frida's Go reimplementation](https://github.com/frida/frida-core.git)
* [Rust Hxy Library](https://github.com/landaire/hxy)
