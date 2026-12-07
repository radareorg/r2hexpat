?e -- export commands
hexpat*?
e cfg.bigendian=false
e io.cache=true
wx 0112340000ffff0080 @ 0x20
wx 0234127856 @ 0x40
?e -- flag export and application
hexpat*f tests/export_types.pat~fc
.hexpat*f
f~header.tag
?e -- standalone pf format
hexpat*t Record
.hexpat*t Record
pfs.Record
pfj.Record @ 0x20
e cfg.bigendian=true
.hexpat*t Record
pfj.Record @ 0x20
e cfg.bigendian=false
?e -- concrete data-dependent layouts
hexpat*t Counted
.hexpat*t Counted 0x40
pfj.Counted @ 0x40
hexpat*c Counted 0x40
?e -- C exports preserve layout and existing types
"td struct hexpat_export_probe { char kept; };"
hexpat*c -f tests/export_types.pat WordPair
hexpat*c Record
hexpat*c Record > /tmp/r2hexpat-export-record.h
tk Record
tk struct.hexpat_export_probe
tk hexpat_export_probe_2
to /tmp/r2hexpat-export-record.h
tk struct.Record.tag
tk struct.Record.length
tk struct.Record.samples
tss Record
?e -- the selected exports leave the loaded pattern available
hexpatl
.hexpat-*
wcr
e io.cache=false
