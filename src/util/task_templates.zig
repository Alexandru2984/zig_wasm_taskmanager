const std = @import("std");
const models = @import("../domain/models.zig");
const validation = @import("validation.zig");
pub const max_json_bytes = 48 * 1024;

fn text(value: []const u8, maximum: usize, multiline: bool) bool {
    if (value.len > maximum or !std.unicode.utf8ValidateSlice(value)) return false;
    for (value) |b| if (b == 127 or (b < 32 and !(multiline and (b == '\n' or b == '\r' or b == '\t')))) return false;
    return true;
}
pub fn valid(items: []const models.TaskTemplate) bool {
    if (items.len > 20) return false;
    for (items, 0..) |item, index| {
        if (item.id.len != 32 or std.mem.indexOfNone(u8, item.id, "0123456789abcdef") != null) return false;
        for (items[0..index]) |earlier| if (std.mem.eql(u8, earlier.id, item.id)) return false;
        if (!text(item.name, 80, false) or std.mem.trim(u8, item.name, " ").len == 0 or
            !text(item.title, 500, false) or std.mem.trim(u8, item.title, " ").len == 0 or
            !text(item.notes, 5000, true) or !validation.validateTaskPriority(item.priority)) return false;
        if (!std.mem.eql(u8, item.due_preset, "none") and !std.mem.eql(u8, item.due_preset, "today") and !std.mem.eql(u8, item.due_preset, "tomorrow") and !std.mem.eql(u8, item.due_preset, "monday")) return false;
        if (item.tags.len > 12) return false;
        for (item.tags, 0..) |tag, n| {
            if (tag.len == 0 or !text(tag, 32, false) or std.mem.indexOfScalar(u8, tag, ',') != null or !std.mem.eql(u8, tag, std.mem.trim(u8, tag, " "))) return false;
            for (item.tags[0..n]) |earlier| if (std.mem.eql(u8, earlier, tag)) return false;
        }
    }
    return true;
}
pub fn fits(a: std.mem.Allocator, items: []const models.TaskTemplate) !bool {
    const encoded = try std.json.Stringify.valueAlloc(a, items, .{});
    defer a.free(encoded);
    return encoded.len <= max_json_bytes;
}

test "templates bound Unicode bytes, plaintext and calendar presets" {
    var item = models.TaskTemplate{ .id = "a" ** 32, .name = "Review", .title = "ă" ** 250, .notes = "😀" ** 1250, .tags = &.{"work"}, .due_preset = "monday" };
    try std.testing.expect(valid(&.{item}));
    item.title = "ă" ** 251;
    try std.testing.expect(!valid(&.{item}));
    item.title = "Title";
    item.notes = "x" ** 5001;
    try std.testing.expect(!valid(&.{item}));
    item.notes = "line\nnext\tstep";
    try std.testing.expect(valid(&.{item}));
    item.notes = "bad\x00";
    try std.testing.expect(!valid(&.{item}));
    item.notes = "";
    item.due_preset = "yesterday";
    try std.testing.expect(!valid(&.{item}));
}
test "templates reject duplicate IDs, unroundtrippable tags and invalid encodings" {
    var item = models.TaskTemplate{ .id = "a" ** 32, .name = "Name", .title = "Title" };
    try std.testing.expect(!valid(&.{ item, item }));
    for ([_][]const u8{ "", " bad", "a,b", "x" ** 33, "\xff" }) |tag| {
        item.tags = &.{tag};
        try std.testing.expect(!valid(&.{item}));
    }
    item.tags = &.{ "x", "x" };
    try std.testing.expect(!valid(&.{item}));
    item.tags = &.{};
    item.id = "users:other";
    try std.testing.expect(!valid(&.{item}));
    item.id = "a" ** 32;
    item.name = " ";
    try std.testing.expect(!valid(&.{item}));
    item.name = "Name";
    item.title = "bad\nTitle";
    try std.testing.expect(!valid(&.{item}));
}
test "template collection budget measures escaped JSON rather than only text" {
    var items: [20]models.TaskTemplate = undefined;
    for (&items, 0..) |*item, i| {
        item.* = .{ .id = "a" ** 32, .name = "Name", .title = "Title", .notes = "\n" ** 2500 };
        _ = i;
    }
    try std.testing.expect(!try fits(std.testing.allocator, &items));
    try std.testing.expect(try fits(std.testing.allocator, items[0..1]));
}
