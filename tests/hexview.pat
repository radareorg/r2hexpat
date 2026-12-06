struct Header {
    char magic[2] [[color("FF0000"), name("Magic"), comment("signature")]];
    u8 length [[color("00FF00")]];
    u8 skipped [[highlight_hidden]];
    padding[1];
} [[color("0000FF")]];

union Payload {
    u16 word [[color("CC33FF")]];
    u8 tag [[color("FFCC00")]];
};

bitfield Flags {
    lo : 3;
    hi : 5;
};

Header header @ 0;
Payload payload @ 8;
Flags flags @ 12;
u8 bytes[16] @ 16;
