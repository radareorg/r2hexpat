e io.cache=true
wx 414243444546474811220000ab000000 @ 0
wx 000102030405060708090a0b0c0d0e0f @ 16
wx 021234aabb @ 0x40
hexpat -q tests/hexview.pat
?e -- loaded struct, default selection follows seek
hexpattv header @ 2
hexpattv header @ 6
?e -- the cursor and the struct base are independent
e scr.color=3
hexpattv -c 0x42 -f tests/tree_types.pat Header 0x40 @ 0x20
e scr.color=0
?e -- an overlapping union selects the smallest leaf
hexpattv payload @ 8
hexpattv payload @ 9
?e -- an array scrolls to the selected entry
hexpattv bytes @ 28
?e -- the view re-decodes an anchored type after edits
wx 01111190 @ 0x40
hexpattv -c 0x43 -f tests/tree_types.pat Header 0x40
wcr
