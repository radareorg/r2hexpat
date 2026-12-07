// Data: tests/upstream/test_data.bin, a PNG beginning with 89 50 4E 47.
import std.core;
import std.mem;
import std.string;

bitfield Flags {
    bool signed : 1;
    unsigned magnitude : 7;
} [[bitfield_order(std::core::BitfieldOrder::LeastToMostSignificant, 8)]];
Flags flags @ 0;
std::assert(flags.signed && flags.magnitude == 0x44, "typed bitfield names and order");
be Flags bigFlags @ 0;
std::assert(bigFlags.signed && bigFlags.magnitude == 0x44, "explicit order on a big-endian bitfield");
std::assert(signed(0xffffffff) == -1, "signed cast");

struct Header {
    Wrapper<Payload<u16>> Payload;
    u8 next @ addressof(Payload) + sizeof(Payload);
};
struct Wrapper<T> { T item; };
struct Payload<T> { T value; };
std::core::set_endian(std::mem::Endian::Little);
Header header @ 0;
std::assert(header.Payload.item.value == 0x5089 && header.next == 0x4e,
    "nested forward template and field shadowing its type");
std::assert(std::mem::read_unsigned(0, 2, std::mem::Endian::Big) == 0x8950, "explicit big endian read");

std::string::NullString tag @ 12;
std::assert(sizeof(tag) == 5 && tag == "IHDR", "null-terminated string size and value");
std::assert(std::string::starts_with(tag, "IH"), "prefix of a transformed string");
std::assert(std::string::replace("aaaa", "aa", "$&") == "$&$&", "literal substring replacements");
std::assert(std::math::max(0x20000000000001, 0x20000000000000) == 0x20000000000001, "integer maximum retains precision");
