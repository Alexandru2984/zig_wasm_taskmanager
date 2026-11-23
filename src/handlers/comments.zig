const std = @import("std");
const zap = @import("zap");
const db = @import("../db/db.zig");
const models = @import("../domain/models.zig");
const http = @import("../util/http.zig");
const ids = @import("../db/http_client.zig");
const validation = @import("../util/task_comments.zig");
const limits = @import("../util/rate_limiter.zig");

fn failure(r: zap.Request, err: anyerror) !void {
    if (err == error.StaleTask) return http.jsonError(r, 412, "This comment changed. Refresh and review it before saving.");
    try http.mutationError(r, err, "Discussion request could not be confirmed. Refresh before retrying.");
}

pub fn route(r: zap.Request, raw: []const u8, a: std.mem.Allocator) !void {
    var parts = std.mem.splitScalar(u8, raw, '/');
    const task = http.decodePathSegment(a, parts.first()) orelse "";
    const segment = parts.next() orelse "";
    const raw_comment = parts.next();
    const comment = if (raw_comment) |value| http.decodePathSegment(a, value) else null;
    if (!ids.validRecordIdFor(task, "tasks") or !std.mem.eql(u8, segment, "comments") or parts.next() != null or
        (raw_comment != null and (comment == null or !ids.validRecordIdFor(comment.?, "task_comments"))))
    {
        try http.jsonError(r, 400, "Invalid discussion path");
        return;
    }
    const method = r.method orelse "";
    const reading = std.mem.eql(u8, method, "GET");
    const creating = comment == null and std.mem.eql(u8, method, "POST");
    const deleting = comment != null and std.mem.eql(u8, method, "DELETE");
    const editing = comment != null and std.mem.eql(u8, method, "PUT");
    if (!reading and !creating and !deleting and !editing) {
        r.setHeader("Allow", if (comment == null) "GET, POST" else "GET, PUT, DELETE") catch {};
        try http.jsonError(r, 405, "Method not allowed");
        return;
    }
    const user = http.getCurrentUserId(a, r) orelse {
        try http.jsonError(r, 401, "Not authenticated");
        return;
    };
    const limiter = if (reading) &limits.task_search_limiter else &limits.task_write_limiter;
    if (limiter.*) |*budget| if (!budget.isAllowed(user)) {
        r.setHeader("Retry-After", "60") catch {};
        try http.jsonError(r, 429, "Too many requests. Please wait 1 minute.");
        return;
    };
    if (reading) {
        // Preserve the cursor spelling; facil.io's general parameter parser
        // coerces values such as 01 into numbers before returning strings.
        const after = validation.cursor(r.getParamSlice("after") orelse "0") catch {
            try http.jsonError(r, 400, "Invalid comment page position");
            return;
        };
        const raw_result = db.impl.getCommentThread(a, user, task, if (comment == null) after else 0, comment) catch |err| return failure(r, err);
        defer a.free(raw_result);
        const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.CommentThread), a, raw_result, .{ .ignore_unknown_fields = true });
        defer parsed.deinit();
        if (parsed.value.len != 1 or parsed.value[0].result.len != 1) return error.InvalidResponse;
        const thread = parsed.value[0].result[0];
        const writable = !thread.archived and !std.mem.eql(u8, thread.role, "viewer");
        for (thread.items) |*item| {
            item.can_edit = writable and item.deleted_at == null and std.mem.eql(u8, item.author_id, user);
            item.can_delete = writable and item.deleted_at == null and (std.mem.eql(u8, item.author_id, user) or std.mem.eql(u8, thread.role, "owner") or std.mem.eql(u8, thread.role, "admin"));
        }
        if (comment != null) {
            if (thread.items.len != 1) {
                try http.jsonError(r, 404, "Comment not found");
                return;
            }
            r.setHeader("ETag", try std.fmt.allocPrint(a, "\"v{d}\"", .{thread.items[0].version})) catch {};
            try http.jsonSuccess(r, thread.items[0]);
        } else try http.jsonSuccess(r, .{
            .task_id = task,
            .membership_id = thread.membership_id,
            .role = thread.role,
            .archived = thread.archived,
            .retained = thread.retained,
            .items = thread.items[0..@min(25, thread.items.len)],
            .next_cursor = if (thread.items.len > 25) @as(?i64, thread.items[24].seq) else null,
        });
        return;
    }
    const raw_result = if (creating) blk: {
        const input = http.parseBody(a, r, models.CreateCommentRequest) catch {
            try http.jsonError(r, 400, "Comment text, client ID and current membership are required");
            return;
        };
        if (!validation.validKey(input.client_id) or !validation.validMembership(input.membership_id) or !validation.validBody(input.body) or !validation.validMentions(input.mentions)) {
            try http.jsonError(r, 400, "Invalid comment: use nonblank text of at most 2,000 bytes and current membership");
            return;
        }
        break :blk db.impl.createTaskComment(a, user, task, input) catch |err| return failure(r, err);
    } else blk: {
        const tag = r.getHeader("if-match") orelse {
            try http.jsonError(r, 428, "Read the comment and send its ETag in If-Match");
            return;
        };
        const version = @import("../util/task_version.zig").parse(tag) catch {
            try http.jsonError(r, 400, "If-Match must contain one exact comment revision");
            return;
        };
        const input = http.parseBody(a, r, models.ChangeCommentRequest) catch {
            try http.jsonError(r, 400, "Current membership is required");
            return;
        };
        if (!validation.validMembership(input.membership_id) or (!deleting and (input.body == null or !validation.validBody(input.body.?) or !validation.validMentions(input.mentions orelse &.{})))) {
            try http.jsonError(r, 400, "Invalid comment text or membership");
            return;
        }
        break :blk db.impl.changeTaskComment(a, user, task, comment.?, input, version, deleting) catch |err| return failure(r, err);
    };
    defer a.free(raw_result);
    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.TaskComment), a, raw_result, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();
    if (parsed.value.len != 1 or parsed.value[0].result.len != 1) return error.InvalidResponse;
    const item = parsed.value[0].result[0];
    r.setHeader("ETag", try std.fmt.allocPrint(a, "\"v{d}\"", .{item.version})) catch {};
    if (creating) try http.jsonCreated(r, item) else try http.jsonSuccess(r, item);
}
