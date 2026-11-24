const std = @import("std");
const zap = @import("zap");
const db = @import("../db/db.zig").impl;
const models = @import("../domain/models.zig");
const http = @import("../util/http.zig");
const validation = @import("../util/task_templates.zig");
const limits = @import("../util/rate_limiter.zig");

fn failure(r: zap.Request, err: anyerror) !void {
    if (err == error.StaleTask) return http.jsonError(r, 412, "This library or preference changed. Refresh and review before saving.");
    try http.mutationError(r, err, "Save outcome could not be confirmed. Refresh before another update.");
}
fn send(comptime T: type, a: std.mem.Allocator, r: zap.Request, raw: []const u8) !void {
    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(T), a, raw, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();
    if (parsed.value.len != 1 or parsed.value[0].result.len != 1) return error.InvalidResponse;
    const item = parsed.value[0].result[0];
    r.setHeader("ETag", try std.fmt.allocPrint(a, "\"v{d}\"", .{item.version})) catch {};
    try http.jsonSuccess(r, item);
}
pub fn route(r: zap.Request, path: []const u8, a: std.mem.Allocator) !void {
    const reading = std.mem.eql(u8, r.method orelse "", "GET");
    if (!reading and !std.mem.eql(u8, r.method orelse "", "PUT")) {
        r.setHeader("Allow", "GET, PUT") catch {};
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
        try http.jsonError(r, 429, "Too many requests. Wait 1 minute.");
        return;
    };
    var version: i64 = 0;
    if (!reading) {
        const tag = r.getHeader("if-match") orelse {
            try http.jsonError(r, 428, "Read the current ETag before saving");
            return;
        };
        version = @import("../util/task_version.zig").parse(tag) catch {
            try http.jsonError(r, 400, "If-Match must contain one exact revision");
            return;
        };
        if (version >= 9007199254740991) {
            try http.jsonError(r, 400, "Revision cannot be advanced");
            return;
        }
    }
    if (std.mem.eql(u8, path, "/api/getting-started")) {
        var hidden: ?bool = null;
        if (!reading) {
            const input = http.parseBody(a, r, struct { hidden: bool }) catch {
                try http.jsonError(r, 400, "A boolean hidden setting is required");
                return;
            };
            hidden = input.hidden;
        }
        const raw = db.gettingStartedPreferences(a, actor, hidden, version) catch |err| return failure(r, err);
        defer a.free(raw);
        return send(models.GettingStartedPreferences, a, r, raw);
    }
    const raw = if (reading) db.getTaskTemplates(a, actor) catch |err| return failure(r, err) else blk: {
        if (r.body) |body| if (body.len > 60000) {
            try http.jsonError(r, 400, "Template request is too large");
            return;
        };
        const input = http.parseBody(a, r, models.SaveTaskTemplates) catch {
            try http.jsonError(r, 400, "A template collection is required");
            return;
        };
        if (!validation.valid(input.items) or !try validation.fits(a, input.items)) {
            try http.jsonError(r, 400, "Use at most 20 valid templates within 48 KiB of encoded JSON");
            return;
        }
        break :blk db.saveTaskTemplates(a, actor, input.items, version) catch |err| return failure(r, err);
    };
    defer a.free(raw);
    try send(models.TaskTemplateCollection, a, r, raw);
}
