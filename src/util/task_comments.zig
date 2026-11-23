const std = @import("std");
const ids = @import("../db/http_client.zig");

pub fn validBody(body: []const u8) bool {
    if (body.len == 0 or body.len > 2000 or !std.unicode.utf8ValidateSlice(body) or
        std.mem.trim(u8, body, " \t\r\n").len == 0) return false;
    for (body) |byte| if ((byte < 32 and byte != '\n' and byte != '\r' and byte != '\t') or byte == 127) return false;
    return true;
}

pub fn validKey(key: []const u8) bool {
    return key.len == 32 and std.mem.indexOfNone(u8, key, "0123456789abcdef") == null;
}

pub fn validMembership(value: []const u8) bool {
    return ids.validRecordIdFor(value, "workspace_members");
}

pub fn cursor(value: []const u8) !i64 {
    if (value.len == 0 or value.len > 16 or std.mem.indexOfNone(u8, value, "0123456789") != null or
        (value.len > 1 and value[0] == '0')) return error.InvalidCursor;
    const number = std.fmt.parseInt(i64, value, 10) catch return error.InvalidCursor;
    if (number > 9007199254740991) return error.InvalidCursor;
    return number;
}

test "comment text accepts plaintext and full Unicode byte limit, rejects empty/controls/invalid UTF8" {
    for ([_][]const u8{ "Hello\nteam\t!", "<script>alert(1)</script>", "ă" ** 1000 }) |body| try std.testing.expect(validBody(body));
    for ([_][]const u8{ "", " \t\r\n", "x" ** 2001, "a\x00b", "a\x7fb", "\xff" }) |body| try std.testing.expect(!validBody(body));
}

test "comment IDs, membership types and integer page positions are bounded" {
    try std.testing.expect(validKey("0123456789abcdef0123456789abcdef"));
    try std.testing.expect(!validKey("0123456789ABCDEF0123456789abcdef"));
    try std.testing.expect(!validKey("tasks:x"));
    try std.testing.expect(validMembership("workspace_members:a"));
    try std.testing.expect(!validMembership("users:a"));
    try std.testing.expectEqual(@as(i64, 25), try cursor("25"));
    for ([_][]const u8{ "", "01", "-1", "9007199254740992", "25;DELETE", "1.5" }) |value| try std.testing.expectError(error.InvalidCursor, cursor(value));
}

// Bound recipient validation before any database query or allocation-heavy work.
pub fn validMentions(values: []const []const u8) bool {
    if (values.len > 5) return false;
    for (values, 0..) |value, i| {
        if (!ids.validRecordIdFor(value, "users")) return false;
        for (values[0..i]) |earlier| if (std.mem.eql(u8, value, earlier)) return false;
    }
    return true;
}

test "mention targets require unique typed IDs and a bounded recipient set" {
    try std.testing.expect(validMentions(&.{ "users:a", "users:b" }));
    try std.testing.expect(!validMentions(&.{ "users:a", "users:a" }));
    try std.testing.expect(!validMentions(&.{"tasks:a"}));
    try std.testing.expect(!validMentions(&.{ "users:a", "users:b", "users:c", "users:d", "users:e", "users:f" }));
}
