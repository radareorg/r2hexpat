struct Entry {
    u8 code;
};

struct Record {
    u8 count [[color("123456"), comment("Record count")]];
    if (count > 1) {
        u16 optional;
    }
    Entry items[count];
    char label[3];
};

Record record @ 0;
