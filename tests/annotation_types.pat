struct Entry {
    u8 code;
};

struct Record {
    u8 count [[color("123456"), comment("Record count")]];
    std::assert(count <= 4, "record count exceeds 4");
    if (count > 1) {
        u16 optional;
    }
    Entry items[count];
    char label[3];
};

Record record @ 0;

fn fail_after_write(u8 count) {
    record.count = count;
    std::assert(false, "assignment failed after writing");
};
