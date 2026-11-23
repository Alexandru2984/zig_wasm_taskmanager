const std = @import("std");
const zap = @import("zap");
const db = @import("../db/db.zig").impl;
const models = @import("../domain/models.zig");
const http = @import("../util/http.zig");
const ids = @import("../db/http_client.zig");
const validation = @import("../util/task_comments.zig");
const limits = @import("../util/rate_limiter.zig");
const max_seq = 9007199254740991;

fn failure(r: zap.Request, err: anyerror) !void {
    if (err == error.StaleTask) return http.jsonError(r, 412, "This notification setting changed. Refresh before saving.");
    try http.mutationError(r, err, "Notification request could not be confirmed. Refresh before retrying.");
}
fn revision(r: zap.Request) ?i64 {
    const tag = r.getHeader("if-match") orelse {
        http.jsonError(r, 428, "Read the current ETag before saving") catch {};
        return null;
    };
    return @import("../util/task_version.zig").parse(tag) catch {
        http.jsonError(r, 400, "If-Match must contain one exact revision") catch {};
        return null;
    };
}
fn sendOne(comptime T: type, a: std.mem.Allocator, r: zap.Request, raw: []const u8) !void {
    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(T), a, raw, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();
    if (parsed.value.len != 1 or parsed.value[0].result.len != 1) return error.InvalidResponse;
    const item = parsed.value[0].result[0];
    r.setHeader("ETag", try std.fmt.allocPrint(a, "\"v{d}\"", .{item.version})) catch {};
    try http.jsonSuccess(r, item);
}

pub fn route(r: zap.Request, path: []const u8, a: std.mem.Allocator) !void {
    const prefs = std.mem.eql(u8, path, "/api/notification-preferences");
    const list = std.mem.eql(u8, path, "/api/notifications");
    const count = std.mem.eql(u8, path, "/api/notifications/count");
    const all = std.mem.eql(u8, path, "/api/notifications/read-all");
    const method = r.method orelse "";
    const reading = std.mem.eql(u8, method, "GET");
    const writing = if (all) std.mem.eql(u8, method, "POST") else std.mem.eql(u8, method, "PUT");
    if ((!reading and !writing) or ((list or count) and !reading) or (all and !writing) or (!prefs and !list and !count and !all and reading)) {
        r.setHeader("Allow", if (list or count) "GET" else if (all) "POST" else if (prefs) "GET, PUT" else "PUT") catch {};
        try http.jsonError(r, 405, "Method not allowed");
        return;
    }
    const actor = http.getCurrentUserId(a, r) orelse {
        try http.jsonError(r, 401, "Not authenticated");
        return;
    };
    const limiter = if (reading) &limits.task_search_limiter else &limits.task_write_limiter;
    if (limiter.*) |*budget| if (!budget.isAllowed(actor)) {
        r.setHeader("Retry-After", "60") catch {};
        try http.jsonError(r, 429, "Too many requests. Please wait 1 minute.");
        return;
    };
    if (prefs) {
        var mentions: ?bool = null;
        var version: i64 = 0;
        if (!reading) {
            version = revision(r) orelse return;
            const input = http.parseBody(a, r, struct { mentions: bool }) catch {
                try http.jsonError(r, 400, "A boolean mentions setting is required");
                return;
            };
            mentions = input.mentions;
        }
        const raw = db.notificationPreferences(a, actor, mentions, version) catch |err| return failure(r, err);
        defer a.free(raw);
        return sendOne(models.NotificationPreferences, a, r, raw);
    }
    if (list or count) {
        const before = if (r.getParamSlice("before")) |value| validation.cursor(value) catch {
            try http.jsonError(r, 400, "Invalid notification page position");
            return;
        } else max_seq + 1;
        const raw = db.getNotifications(a, actor, before, count) catch |err| return failure(r, err);
        defer a.free(raw);
        const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.NotificationPage), a, raw, .{ .ignore_unknown_fields = true });
        defer parsed.deinit();
        if (parsed.value.len != 1 or parsed.value[0].result.len != 1) return error.InvalidResponse;
        const page = parsed.value[0].result[0];
        try http.jsonSuccess(r, .{ .items = page.items[0..@min(25, page.items.len)], .unread = page.unread, .total = page.total, .through_seq = page.through_seq, .next_cursor = if (page.items.len > 25) @as(?i64, page.items[24].seq) else null });
        return;
    }
    if (all) {
        const input = http.parseBody(a, r, struct { through_seq: i64 }) catch {
            try http.jsonError(r, 400, "The loaded notification sequence is required");
            return;
        };
        if (input.through_seq < 0 or input.through_seq > max_seq) {
            try http.jsonError(r, 400, "Invalid notification sequence");
            return;
        }
        const raw = db.readAllNotifications(a, actor, input.through_seq) catch |err| return failure(r, err);
        defer a.free(raw);
        try http.jsonSuccess(r, .{ .status = "success" });
        return;
    }
    const id = http.decodePathSegment(a, path["/api/notifications/".len..]) orelse "";
    if (!ids.validRecordIdFor(id, "mention_notifications")) {
        try http.jsonError(r, 400, "Invalid notification ID");
        return;
    }
    const version = revision(r) orelse return;
    const input = http.parseBody(a, r, struct { read: ?bool = null, dismissed: ?bool = null }) catch {
        try http.jsonError(r, 400, "A boolean read/dismissed state is required");
        return;
    };
    if (input.read == null and input.dismissed == null) {
        try http.jsonError(r, 400, "Choose a read/dismissed state");
        return;
    }
    const raw = db.changeNotification(a, actor, id, version, input.read, input.dismissed) catch |err| return failure(r, err);
    defer a.free(raw);
    try sendOne(models.MentionNotification, a, r, raw);
}
