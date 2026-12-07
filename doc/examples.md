# r2hexpat examples

Run the examples from the repository root so the pattern paths resolve. Build
the plugin with `make`, then open a scratch buffer. The `text` blocks below
contain commands to enter at the r2 prompt.

```sh
r2 -q -i hexpat.r2.js malloc://128
```

## Follow a struct in the hexdump

Load a placed header at address zero and apply its flag colors. Set
`cmd.cprompt` to show the struct alongside the visual hexdump.

```text
wx 414243444546474811220000ab000000 @ 0
hexpat -q tests/hexview.pat
.hexpat*f
fs hexpat
e scr.color=3
e hex.cols=8
s 0
e cmd.cprompt=hexpattv header
V
```

Press `c` to enable the hex cursor and `l` twice to reach address `0x02`.
The `length` row is now selected. Its leading address is the start of the field,
even when the cursor is inside a multibyte value.

```text
0x00000000   header (Header) size=5
0x00000000     Magic (char[2]) = "AB"
0x00000002 >   length (u8) = 67 (0x43)
0x00000003     skipped (u8) = 68 (0x44)
```

For a type without a placement, use a fixed address in the command. For
example, `hexpattv Header 0x100` decodes the bytes at `0x100` on every
redraw while the highlight follows the cursor. The `-c address` option lets
you test a selection from the command line.

### Click a field and edit its bytes in Panels

Quit visual mode with `q` and open Panels with `v`. Use `e` to set the
command of each pane.

| Pane | Command |
| --- | --- |
| Hex bytes | `xc` |
| Struct | `hexpattv -c $$$c header` |

With the hex pane focused, press `c` and move the cursor. The struct pane
uses `$$$c` to follow the active byte. This requires a radare2 build with
Panels cursor support for `$$$c`. Keep the struct pane's cache off for live
updates.

Click `0x00000002` in the struct pane to seek the synchronized hex pane to
`length`. Switch back to the hex pane, press `c` and `i`, and enter `5a`
to write one byte in the hex column. The struct row updates to `90 (0x5a)`.
For a real file, open with `-w` or enable `e io.cache=true` to stage edits.

## Inspect a field or decode a type at another address

With the header loaded above, use `hexpatx` for a colored dump and
`hexpatxj` to look up which loaded fields cover one byte. Here the byte at
`0x02` belongs to `header.length`.

```text
hexpatx 16 @ 0
hexpatxj @ 2
hexpatt header.length
```

Use `-f` with `hexpatt` to decode a type from a different source. This reads
only the given type at the given address. The file's placements and top-level
statements are skipped.

```text
wx 021234aabb @ 0x40
hexpatt -f tests/tree_types.pat Header 0x40
hexpattj -f tests/tree_types.pat Header 0x40
```

The big-endian `word` is `0x1234` at `0x41`. The two entries at `0x43`
and `0x44` are sized by the count byte at `0x40`. Use the JSON form when
you need the offsets and values in a script.

## Edit a placed field by name

With `tests/hexview.pat` loaded, change the length through the pattern. The
assignment writes using the field's declared width and byte order.

```text
hexpate header.length = 5
p8 4 @ 0
hexpatt header.length
```

The four bytes are now `41420544`. r2hexpat refreshes loaded layouts and
applied annotations after its own writes. After a raw edit such as
`wx 07 @ 2`, run `hexpatr` to reevaluate loaded placements and update their
annotations.

## Export flags, C, or a print format

Start a fresh scratch session and load the example with a mixed-endian record
at `0x20`.

```text
e cfg.bigendian=false
wx 0112340000ffff0080 @ 0x20
wx 01000000feffffff @ 0x40
hexpat -q tests/export_types.pat
hexpat*?
```

Choose the representation you need. `hexpat*f` previews the flag script and
`.hexpat*f` applies it. Select the `hexpat` flagspace to see the result in
`pxa`. Use `--meta` to include address comments and data hints.

```text
hexpat*f
.hexpat*f --meta
fs hexpat
pxa 9 @ 0x20
```

Generate a C declaration to use with the r2 type database. The exporter
checks the member offsets and size against cparse and uses byte storage when
needed. This example imports the two-word struct and displays `0x00000001`
and `0xfffffffe` at `0x40`. The latter represents `-2` as a signed 32-bit
integer.

```text
hexpat*c WordPair > /tmp/r2hexpat-word-pair.h
to /tmp/r2hexpat-word-pair.h
tp WordPair @ 0x40
```

Register a named `pf` format to decode the record using its byte order and
padding. The `length` is `0x1234`, and `samples` is `[-1, -32768]`.

```text
.hexpat*t Record
pf.Record @ 0x20
pfj.Record @ 0x20
```

For a libmagic decoder of the same record, use `hexpatm`.

```text
hexpatm Record > /tmp/r2hexpat-record.magic
pm /tmp/r2hexpat-record.magic @ 0x20
```

## Find records by a few fields

Start a fresh scratch session and write two aligned `Player` records. Both
have health `100` and three lives. The first is a mage and the second a rogue.

```text
wx 640000000300000001ffffff112233445566778899aabbccddeeff0011223344 @ 0
wx 640000000300000002ffffff112233445566778899aabbccddeeff0011223344 @ 0x40
e search.in=io.maps
e search.from=0
e search.to=0x60
e search.align=8
e search.flags=false
hexpatp+ -f demo/player.hexpat -a 8 wanted Player
hexpatp= wanted health=100 lives=3
/x `hexpatp wanted`
hexpatp= wanted role=Role::Rogue
/x `hexpatp wanted`
```

The first search finds records at `0x00` and `0x40`. Adding the role leaves
only the record at `0x40`. Fields you leave unset are wildcards. Use
`hexpatpi wanted` to check the offsets and constraints, and
`hexpatp- wanted` to remove the search instance.
