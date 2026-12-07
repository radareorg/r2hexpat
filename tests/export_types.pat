struct Record {
  u8 tag [[color("ff8800")]];
  be u16 length;
  padding[2];
  le s16 samples[2];
};
struct WordPair {
  le u32 first;
  le s32 second;
};
struct Counted {
  u8 count;
  le u16 values[count];
};
Record header @ 0x20;
