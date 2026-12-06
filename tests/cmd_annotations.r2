e io.cache=true
wx 0203041526414243 @ 0
wx 0147444546 @ 0x10
fs hexpat
f hexpat.manual 1 @ 0x20
fs review
f review.keep 1 @ 0
CS notes
CC my comment @ 0
Cd 2 @ 0
?e -- the same type creates independent flags at two addresses
.hexpatt* -f tests/annotation_types.pat Record 0
.hexpatt* -f tests/annotation_types.pat Record 0x10
fs~review
fs+hexpat
f~.value.count
fc*
fC `f~.value.count[2]:0`
fs-
CS~hexpat.gen.
CC. @ 0
Cd. @ 0
?e -- address metadata is opt-in and does not replace user metadata
.hexpatt* --meta -f tests/annotation_types.pat Record 0
CS~notes
CC. @ 0
Cd. @ 0
CS+`CS~hexpat.gen.[2]`
CC. @ 0
Cd. @ 0
Cs*
CS-
?e -- reverting one placement to flags-only clears only its metadata
.hexpatt* --meta -f tests/annotation_types.pat Record 0x10
.hexpatt* -f tests/annotation_types.pat Record review.keep
CS~hexpat.gen.
fs+hexpat
f~.value.count
fs-
?e -- reapplying a loaded source replaces its old flags and address metadata
.hexpat-*
.hexpat* --meta tests/annotation_types.pat
fs+hexpat
f~.record.optional
f~.record.items.1
fs-
CS+`CS~hexpat.gen.[2]`
Cd*
CS-
wx 01 @ 0
.hexpat* --meta tests/annotation_types.pat
fs+hexpat
f~.record
fs-
CS+`CS~hexpat.gen.[2]`
CC*
Cd*
Cs*
CS-
?e -- subtree exports use the complete indexed path
.hexpatt* record.items[0].code
.hexpatt* --meta record.items[0].code
fs+hexpat
f~.record.items.0.code
fs-
?e -- loaded sources with the same field name have independent flags
hexpat -q base64:dTggdGFnIEAgMzI7
hexpat+ -q base64:dTggdGFnIEAgMzY7
.hexpat*
fs+hexpat
f~.tag
fs-
?e -- cleanup works after unload and preserves unrelated flags and metadata
hexpat-
hexpat-*
.hexpat-*
fs~review
f
fs+hexpat
f
fs-
CS
CC. @ 0
Cd. @ 0
wcr
