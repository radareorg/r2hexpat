e io.cache=true
wx 414243444546474811220000ab000000 @ 0
e hex.cols=4
e hex.pairs=false
hexpat -q tests/hexview.pat
?e -- the same bytes keep their color when the view starts inside a field
e scr.color=3
hexpatx 4 @ 0
hexpatx 4 @ 1
hexpatx 1 @ 4
hexpatx 2 @ 8
?e -- terminal color modes
e scr.color=1
hexpatx 3 @ 0
e scr.color=2
hexpatx 3 @ 0
e scr.color=0
?e -- plain rows, a partial row and default block length
hexpatx 2 + 4 @ 0
b 2
hexpatx @ 8
b 256
?e -- values at the current seek and all overlapping interpretations
s 1
hexpatxj
hexpatxj @ 8
hexpatxj @ 12
hexpatxj @ 31
hexpatxj @ 3
hexpatxj @ 32
s
?e -- the view leaves flags and metadata intact
f keep 1 @ 0
CC my comment @ 0
hexpatx 2 @ 0
f~keep
f~hexpat.gen.
CC. @ 0
CS~hexpat.gen.
?e -- a dump without loaded patterns still shows bytes
hexpat-
hexpatx 2 @ 0
hexpatxj @ 0
?e -- addresses use the translated buffer base
wcr
omv 1 0x1000
wx 51 @ 0x1001
hexpat -q base64:I3ByYWdtYSBiYXNlX2FkZHJlc3MgMHgxMDAwCnU4IHJlbG9jYXRlZCBAIDEgW1tjb2xvcigiMzNDQzExIildXTsK
e scr.color=3
hexpatx 1 @ 0x1001
e scr.color=0
hexpatxj @ 0x1001
?e -- invalid length
hexpatx -1
wcr
