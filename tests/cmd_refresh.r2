e io.cache=true
wx 0203041526414243 @ 0
wx 0203041526414243 @ 0x10
wx 0147444546 @ 0x20
fs review
f keep 1 @ 0
CS notes
CC my comment @ 0
Cd 2 @ 0
.hexpat* --meta tests/annotation_types.pat
.hexpatt* --meta record.items[1].code
.hexpatt* -f tests/annotation_types.pat Record 0x10
hexpatt* --meta -f tests/annotation_types.pat Record 0x10~hexpat/exports
hexpatt* --meta -f tests/annotation_types.pat Record 0x20~hexpat/exports
?e -- a typed edit rebuilds the tree, hexdump and applied scopes
e scr.color=3
hexpatx 1 @ 7
e scr.color=0
hexpate record.count = 1
hexpate sizeof(record)
hexpatt record.items
e scr.color=3
hexpatx 1 @ 7
e scr.color=0
hexpatxj @ 7
fs+hexpat
f~.record
f~.value.count
fs-
CS+`CS~hexpat.gen.[2]`
CC. @ 0
Cd*
CS-
?e -- external writes refresh one-shot placements and preserve flags-only export
wx 01 @ 0x10
hexpatr
fs+hexpat
f~.value
fs-
CS~hexpat.gen.
?e -- a write followed by a failed expression still refreshes the layout
hexpate fail_after_write(2)
hexpate sizeof(record)
fs+hexpat
f~.record.items.1.code
fs-
?e -- failed reevaluation reports the successful write and clears stale annotations
hexpate record.count = 255
p8 1 @ 0
hexpatl
hexpatl j
hexpatt record
hexpate sizeof(record)
e scr.color=3
hexpatx 1 @ 0
e scr.color=0
hexpatxj @ 0
fs+hexpat
f~.record
f~.value.count
fs-
CS~hexpat.gen.
CC. @ 0
Cd. @ 0
?e -- correcting the bytes restores previously applied scopes
wx 02 @ 0
hexpatr
hexpate sizeof(record)
fs+hexpat
f~.record.items.1.code
fs-
CS~hexpat.gen.
?e -- cleanup prevents refresh from bringing removed annotations back
hexpate record.count = 255
.hexpat-*
wx 01 @ 0
hexpatr
hexpate sizeof(record)
f~keep
f~hexpat.gen.
CS~hexpat.gen.
CC. @ 0
wcr
