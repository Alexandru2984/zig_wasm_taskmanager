//! IANA time zones, read from the zoneinfo files of the system.
//!
//! Local times are seconds since 1970-01-01T00:00 on the clock of the zone, so the calendar
//! arithmetic for UTC works on them unchanged. `toUtc` follows RFC 5545 for the two hours of a
//! year that need a rule:
//!   - a local time that the clocks skip moves forward by the skipped amount: 03:30 on the
//!     day Bucharest goes from 03:00 to 04:00 becomes 04:30;
//!   - a local time that occurs twice means the first one.

const std = @import("std");

const directory = "/usr/share/zoneinfo/";
const max_file = 64 * 1024;

/// Browsers still report these names. Debian and Ubuntu moved them out of tzdata.
const renamed = std.StaticStringMap([]const u8).initComptime(.{
    .{ "Africa/Asmera", "Africa/Asmara" },
    .{ "America/Buenos_Aires", "America/Argentina/Buenos_Aires" },
    .{ "America/Catamarca", "America/Argentina/Catamarca" },
    .{ "America/Cordoba", "America/Argentina/Cordoba" },
    .{ "America/Godthab", "America/Nuuk" },
    .{ "America/Indianapolis", "America/Indiana/Indianapolis" },
    .{ "America/Jujuy", "America/Argentina/Jujuy" },
    .{ "America/Louisville", "America/Kentucky/Louisville" },
    .{ "America/Mendoza", "America/Argentina/Mendoza" },
    .{ "Asia/Calcutta", "Asia/Kolkata" },
    .{ "Asia/Katmandu", "Asia/Kathmandu" },
    .{ "Asia/Rangoon", "Asia/Yangon" },
    .{ "Asia/Saigon", "Asia/Ho_Chi_Minh" },
    .{ "Atlantic/Faeroe", "Atlantic/Faroe" },
    .{ "Europe/Kiev", "Europe/Kyiv" },
    .{ "Pacific/Enderbury", "Pacific/Kanton" },
    .{ "Pacific/Ponape", "Pacific/Pohnpei" },
    .{ "Pacific/Truk", "Pacific/Chuuk" },
});

/// The current name of a zone, or null when the text cannot be the name of one. "localtime"
/// is refused with everything else that has no region: it is the zone of the server.
pub fn canonical(name: []const u8) ?[]const u8 {
    if (name.len == 0 or name.len > 64) return null;
    for (name) |c| {
        if (!std.ascii.isAlphanumeric(c) and std.mem.indexOfScalar(u8, "_-+/", c) == null) return null;
    }
    if (std.mem.eql(u8, name, "UTC")) return name;
    if (std.mem.indexOfScalar(u8, name, '/') orelse 0 == 0) return null;
    if (std.mem.startsWith(u8, name, "posix/") or std.mem.startsWith(u8, name, "right/")) return null;
    return renamed.get(name) orelse name;
}

pub const Zone = struct {
    data: std.tz.Tz,
    /// What applies after the last transition in the file.
    rule: ?Rule,

    pub fn load(allocator: std.mem.Allocator, name: []const u8) !Zone {
        const known = canonical(name) orelse return error.TimeZoneUnavailable;
        var path_buffer: [directory.len + 64]u8 = undefined;
        const path = try std.fmt.bufPrint(&path_buffer, directory ++ "{s}", .{known});
        const bytes = std.fs.cwd().readFileAlloc(allocator, path, max_file) catch |err| switch (err) {
            error.OutOfMemory => return err,
            else => return error.TimeZoneUnavailable,
        };
        defer allocator.free(bytes);
        var stream = std.io.fixedBufferStream(bytes);
        var data = std.tz.Tz.parse(allocator, stream.reader()) catch return error.TimeZoneUnavailable;
        errdefer data.deinit();
        const footer = data.footer orelse "";
        const rule = if (footer.len == 0) null else Rule.parse(footer) catch return error.TimeZoneUnavailable;
        if (data.timetypes.len == 0) return error.TimeZoneUnavailable;
        return .{ .data = data, .rule = rule };
    }

    pub fn deinit(self: *Zone) void {
        self.data.deinit();
    }

    /// Seconds to add to UTC to get the local time at that moment.
    pub fn offsetAt(self: Zone, utc: i64) i64 {
        const list = self.data.transitions;
        if (list.len == 0 or utc >= list[list.len - 1].ts) {
            if (self.rule) |rule| return rule.offsetAt(utc);
            return if (list.len == 0) self.data.timetypes[0].offset else list[list.len - 1].timetype.offset;
        }
        if (utc < list[0].ts) return self.data.timetypes[0].offset;
        var low: usize = 0; // list[low].ts <= utc < list[high].ts
        var high: usize = list.len - 1;
        while (high - low > 1) {
            const middle = low + (high - low) / 2;
            if (list[middle].ts <= utc) low = middle else high = middle;
        }
        return list[low].timetype.offset;
    }

    pub fn toLocal(self: Zone, utc: i64) i64 {
        return utc + self.offsetAt(utc);
    }

    pub fn toUtc(self: Zone, local: i64) i64 {
        const day = 86400;
        const before = local - self.offsetAt(local - day);
        const after = local - self.offsetAt(local + day);
        const first = @min(before, after);
        const second = @max(before, after);
        if (self.toLocal(first) == local) return first;
        if (self.toLocal(second) == local) return second;
        return before; // skipped by the clocks
    }
};

/// The part of a POSIX TZ string that zoneinfo files end with: "EET-2EEST,M3.5.0/3,M10.5.0/4".
const Rule = struct {
    standard: i64,
    daylight: ?Daylight = null,

    const Daylight = struct { offset: i64, start: Change, end: Change };

    const Change = struct {
        kind: enum { month_week_day, julian, day_of_year },
        month: i64 = 0,
        week: i64 = 0,
        day: i64,
        time: i64 = 7200,

        /// Local time of the change in a year, on the clock that is in use before it.
        fn at(self: Change, year: i64) i64 {
            const start = daysFromCivil(year, 1, 1);
            const day = switch (self.kind) {
                .day_of_year => start + self.day,
                .julian => blk: {
                    // Counts 1 to 365 and never counts 29 February.
                    const leap = daysFromCivil(year, 3, 1) - daysFromCivil(year, 2, 1) == 29;
                    break :blk start + self.day - 1 + @as(i64, if (leap and self.day >= 60) 1 else 0);
                },
                .month_week_day => blk: {
                    const first = daysFromCivil(year, self.month, 1);
                    const next = if (self.month == 12) daysFromCivil(year + 1, 1, 1) else daysFromCivil(year, self.month + 1, 1);
                    const weekday = @mod(first + 4, 7); // 1970-01-01 was a Thursday
                    var found = first + @mod(self.day - weekday, 7) + (self.week - 1) * 7;
                    if (found >= next) found -= 7; // week 5 is the last one
                    break :blk found;
                },
            };
            return day * 86400 + self.time;
        }
    };

    fn offsetAt(self: Rule, utc: i64) i64 {
        const daylight = self.daylight orelse return self.standard;
        const year = yearOf(utc + self.standard);
        const start = daylight.start.at(year) - self.standard;
        const end = daylight.end.at(year) - daylight.offset;
        const summer = if (start < end) utc >= start and utc < end else utc >= start or utc < end;
        return if (summer) daylight.offset else self.standard;
    }

    fn parse(text: []const u8) !Rule {
        var p = Parser{ .text = text };
        try p.name();
        const standard = -try p.time();
        if (p.done()) return .{ .standard = standard };
        try p.name();
        const offset = if (p.done() or p.peek() == ',') standard + 3600 else -try p.time();
        try p.expect(',');
        const start = try p.change();
        try p.expect(',');
        const end = try p.change();
        if (!p.done()) return error.InvalidRule;
        return .{ .standard = standard, .daylight = .{ .offset = offset, .start = start, .end = end } };
    }

    const Parser = struct {
        text: []const u8,
        at: usize = 0,

        fn done(self: Parser) bool {
            return self.at >= self.text.len;
        }
        fn peek(self: Parser) u8 {
            return if (self.done()) 0 else self.text[self.at];
        }
        fn skip(self: *Parser, c: u8) bool {
            if (self.done() or self.peek() != c) return false;
            self.at += 1;
            return true;
        }
        fn expect(self: *Parser, c: u8) !void {
            if (!self.skip(c)) return error.InvalidRule;
        }
        fn name(self: *Parser) !void {
            const quoted = self.skip('<');
            const from = self.at;
            while (!self.done() and (std.ascii.isAlphabetic(self.peek()) or (quoted and self.peek() != '>'))) self.at += 1;
            if (self.at == from) return error.InvalidRule;
            if (quoted) try self.expect('>');
        }
        fn number(self: *Parser) !i64 {
            const from = self.at;
            while (std.ascii.isDigit(self.peek())) self.at += 1;
            return std.fmt.parseInt(u16, self.text[from..self.at], 10) catch error.InvalidRule;
        }
        fn time(self: *Parser) !i64 {
            const negative = self.skip('-');
            if (!negative) _ = self.skip('+');
            var seconds = try self.number() * 3600;
            if (self.skip(':')) seconds += try self.number() * 60;
            if (self.skip(':')) seconds += try self.number();
            return if (negative) -seconds else seconds;
        }
        fn change(self: *Parser) !Change {
            var result: Change = undefined;
            if (self.skip('M')) {
                const month = try self.number();
                try self.expect('.');
                const week = try self.number();
                try self.expect('.');
                result = .{ .kind = .month_week_day, .month = month, .week = week, .day = try self.number() };
                if (month < 1 or month > 12 or week < 1 or week > 5 or result.day > 6) return error.InvalidRule;
            } else if (self.skip('J')) {
                result = .{ .kind = .julian, .day = try self.number() };
            } else {
                result = .{ .kind = .day_of_year, .day = try self.number() };
            }
            if (self.skip('/')) result.time = try self.time();
            return result;
        }
    };
};

/// Days since the Unix epoch for a civil date. Howard Hinnant's days_from_civil,
/// which is exact for any proleptic Gregorian date and needs no leap-year
/// special cases at the call site.
pub fn daysFromCivil(y: i64, m: i64, d: i64) i64 {
    const y_adj = y - @as(i64, if (m <= 2) 1 else 0);
    const era = @divFloor(y_adj, 400);
    const yoe = y_adj - era * 400;
    const mp = @mod(m + 9, 12);
    const doy = @divTrunc(153 * mp + 2, 5) + d - 1;
    const doe = yoe * 365 + @divTrunc(yoe, 4) - @divTrunc(yoe, 100) + doy;
    return era * 146097 + doe - 719468;
}

fn yearOf(seconds: i64) i64 {
    const days = @divFloor(seconds, 86400);
    var year = 1970 + @divFloor(days * 400, 146097);
    while (daysFromCivil(year + 1, 1, 1) <= days) year += 1;
    while (daysFromCivil(year, 1, 1) > days) year -= 1;
    return year;
}

fn utcOf(y: i64, m: i64, d: i64, hour: i64, minute: i64) i64 {
    return daysFromCivil(y, m, d) * 86400 + hour * 3600 + minute * 60;
}

test "names that cannot be a zone are refused before they reach a path" {
    for ([_][]const u8{ "", "localtime", "Bucharest", "../etc/passwd", "/etc/passwd", "Europe/../../x", "right/Europe/Bucharest", "posix/UTC", "Europe/Bucharest\x00", "a/" ++ "b" ** 63 }) |name| {
        try std.testing.expectEqual(@as(?[]const u8, null), canonical(name));
    }
    try std.testing.expectEqualStrings("Europe/Bucharest", canonical("Europe/Bucharest").?);
    try std.testing.expectEqualStrings("Asia/Kolkata", canonical("Asia/Calcutta").?);
    try std.testing.expectEqualStrings("UTC", canonical("UTC").?);
    try std.testing.expectError(error.TimeZoneUnavailable, Zone.load(std.testing.allocator, "Europe/Atlantis"));
    try std.testing.expectError(error.TimeZoneUnavailable, Zone.load(std.testing.allocator, "Etc/"));
}

test "a skipped local time moves forward and a repeated one is the first" {
    var zone = try Zone.load(std.testing.allocator, "Europe/Bucharest");
    defer zone.deinit();
    // In the file (2026) and from the rule at its end (2090).
    for ([_]struct { y: i64, spring: i64, autumn: i64 }{
        .{ .y = 2026, .spring = 29, .autumn = 25 },
        .{ .y = 2090, .spring = 26, .autumn = 29 },
    }) |c| {
        try std.testing.expectEqual(utcOf(c.y, 3, c.spring, 0, 59), zone.toUtc(utcOf(c.y, 3, c.spring, 2, 59)));
        try std.testing.expectEqual(utcOf(c.y, 3, c.spring, 1, 30), zone.toUtc(utcOf(c.y, 3, c.spring, 3, 30)));
        try std.testing.expectEqual(utcOf(c.y, 3, c.spring, 1, 0), zone.toUtc(utcOf(c.y, 3, c.spring, 4, 0)));
        try std.testing.expectEqual(utcOf(c.y, 10, c.autumn, 0, 30), zone.toUtc(utcOf(c.y, 10, c.autumn, 3, 30)));
        try std.testing.expectEqual(utcOf(c.y, 10, c.autumn, 2, 0), zone.toUtc(utcOf(c.y, 10, c.autumn, 4, 0)));
    }
}

test "rules: southern summer, negative daylight time, quoted names, changes outside the day" {
    const sydney = try Rule.parse("AEST-10AEDT,M10.1.0,M4.1.0/3");
    try std.testing.expectEqual(@as(i64, 11 * 3600), sydney.offsetAt(utcOf(2040, 1, 1, 0, 0)));
    try std.testing.expectEqual(@as(i64, 10 * 3600), sydney.offsetAt(utcOf(2040, 7, 1, 0, 0)));
    const dublin = try Rule.parse("IST-1GMT0,M10.5.0,M3.5.0/1");
    try std.testing.expectEqual(@as(i64, 0), dublin.offsetAt(utcOf(2040, 1, 1, 0, 0)));
    try std.testing.expectEqual(@as(i64, 3600), dublin.offsetAt(utcOf(2040, 7, 1, 0, 0)));
    const nuuk = try Rule.parse("<-02>2<-01>,M3.5.0/-1,M10.5.0/0");
    try std.testing.expectEqual(@as(i64, -2 * 3600), nuuk.offsetAt(utcOf(2040, 3, 25, 0, 59)));
    try std.testing.expectEqual(@as(i64, -3600), nuuk.offsetAt(utcOf(2040, 3, 25, 1, 0)));
    try std.testing.expectEqual(@as(i64, 5 * 3600 + 1800), (try Rule.parse("IST-5:30")).offsetAt(0));
    for ([_][]const u8{ "", "E", "EET", "EET-2EEST,M3.5.0", "EET-2EEST,M13.5.0,M10.5.0", "EET-2x?" }) |text| {
        try std.testing.expectError(error.InvalidRule, Rule.parse(text));
    }
}
