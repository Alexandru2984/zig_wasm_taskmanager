const std = @import("std");
const log = @import("../util/log.zig");
const zap = @import("zap");
const db = @import("../db/db.zig");
const models = @import("../domain/models.zig");
const http = @import("../util/http.zig");
const validation = @import("../util/validation.zig");
const rate_limiter = @import("../util/rate_limiter.zig");

fn expectedVersion(r: zap.Request) !?i64 {
    const header = r.getHeader("if-match") orelse {
        try http.jsonError(r, 428, "Read the current task and send its ETag in If-Match. Reload older app tabs.");
        return null;
    };
    return @import("../util/task_version.zig").parse(header) catch {
        try http.jsonError(r, 400, "If-Match must contain one exact task version, for example \"v0\".");
        return null;
    };
}

fn taskEtag(r: zap.Request, a: std.mem.Allocator, task: models.Task) !void {
    try r.setHeader("ETag", try std.fmt.allocPrint(a, "\"v{d}\"", .{task.version}));
}

pub fn getTask(r: zap.Request, id: []const u8, a: std.mem.Allocator) !void {
    const user = http.getCurrentUserId(a, r) orelse {
        try http.jsonError(r, 401, "Not authenticated");
        return;
    };
    if (rate_limiter.task_read_limiter) |*limiter| {
        if (!limiter.isAllowed(user)) {
            r.setHeader("Retry-After", "60") catch {};
            try http.jsonError(r, 429, "Too many task reads. Please wait 1 minute.");
            return;
        }
    }
    const result = db.impl.getTaskForUser(a, id, user) catch {
        try http.jsonError(r, 503, "Task temporarily unavailable");
        return;
    };
    defer a.free(result);
    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.Task), a, result, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();
    if (parsed.value.len == 0 or parsed.value[0].result.len == 0) {
        try http.jsonError(r, 404, "Task unavailable");
        return;
    }
    const task = parsed.value[0].result[0];
    try taskEtag(r, a, task);
    try http.jsonSuccess(r, toResponse(task));
}

pub fn getTaskRelationships(r: zap.Request, id: []const u8, a: std.mem.Allocator) !void {
    const user = http.getCurrentUserId(a, r) orelse {
        try http.jsonError(r, 401, "Not authenticated");
        return;
    };
    if (rate_limiter.task_read_limiter) |*limiter| {
        if (!limiter.isAllowed(user)) {
            r.setHeader("Retry-After", "60") catch {};
            try http.jsonError(r, 429, "Too many task reads. Please wait 1 minute.");
            return;
        }
    }
    const result = db.impl.getTaskRelationships(a, id, user) catch |err| {
        if (err == error.NotFound) try http.jsonError(r, 404, "Task unavailable") else try http.jsonError(r, 503, "Task relationships temporarily unavailable");
        return;
    };
    defer a.free(result);
    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.TaskRelationships), a, result, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();
    if (parsed.value.len == 0 or parsed.value[0].result.len == 0) {
        try http.jsonError(r, 404, "Task unavailable");
        return;
    }
    const relations = parsed.value[0].result[0];
    try taskEtag(r, a, relations.task);
    try http.jsonSuccess(r, .{ .task = toResponse(relations.task), .prerequisites = relations.prerequisites });
}

/// 60 writes/min/user. Applied before DB access so a rogue client can't chew
/// through SurrealDB with runaway POST/PUT/DELETE.
fn rateLimitWrite(r: zap.Request, user_id: []const u8) !bool {
    if (rate_limiter.task_write_limiter) |*limiter| {
        if (!limiter.isAllowed(user_id)) {
            r.setHeader("Retry-After", "60") catch {};
            try http.jsonError(r, 429, "Too many requests. Please wait 1 minute.");
            return false;
        }
    }
    return true;
}

pub fn getTasks(r: zap.Request, req_alloc: std.mem.Allocator) !void {
    // An unauthenticated read used to answer 200 with an empty array, which is
    // indistinguishable from "you are signed in and have no tasks". The front
    // end could not tell an expired session from an empty list, and neither
    // could a monitoring check.
    const user_id = http.getCurrentUserId(req_alloc, r) orelse {
        try http.jsonError(r, 401, "Not authenticated");
        return;
    };

    r.parseQuery();
    const paging = @import("../util/task_page.zig");
    const options = paging.parse(try r.getParamStr(req_alloc, "page"), try r.getParamStr(req_alloc, "workspace_id"), try r.getParamStr(req_alloc, "cursor"), try r.getParamStr(req_alloc, "limit"), try r.getParamStr(req_alloc, "as_of"), std.time.milliTimestamp()) catch {
        try http.jsonError(r, 400, "Invalid pagination parameters");
        return;
    };
    if (rate_limiter.task_read_limiter) |*limiter| {
        if (!limiter.isAllowed(user_id)) {
            r.setHeader("Retry-After", "60") catch {};
            try http.jsonError(r, 429, "Too many task reads. Please wait 1 minute.");
            return;
        }
    }
    const db_result = db.getTasksByUser(req_alloc, user_id, options) catch |err| {
        if (err == error.PermissionDenied) {
            try http.jsonError(r, 403, "Workspace unavailable");
            return;
        }
        try http.jsonError(r, 503, "Tasks are temporarily unavailable. Please retry.");
        return;
    };
    defer req_alloc.free(db_result);

    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.Task), req_alloc, db_result, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();

    const rows = if (parsed.value.len > 0) parsed.value[0].result else &.{};
    // Old clients must never mistake a truncated array for a complete list.
    if (!options.paged and rows.len > options.limit) {
        try http.jsonError(r, 409, "This list requires pagination. Use /api/tasks?page=1 and follow next_cursor with as_of.");
        return;
    }

    var tasks = std.ArrayListUnmanaged(models.TaskResponse){};
    defer tasks.deinit(req_alloc);

    for (rows[0..@min(rows.len, options.limit)]) |task| {
        try tasks.append(req_alloc, toResponse(task));
    }

    if (options.paged) {
        try http.jsonSuccess(r, .{ .items = tasks.items, .next_cursor = if (rows.len > options.limit) @as(?[]const u8, rows[options.limit - 1].id) else null, .as_of = options.as_of });
    } else try http.jsonSuccess(r, tasks.items);
}

var active_searches = std.atomic.Value(u8).init(0);

pub fn taskView(r: zap.Request, a: std.mem.Allocator) !void {
    const user = http.getCurrentUserId(a, r) orelse {
        try http.jsonError(r, 401, "Not authenticated");
        return;
    };
    if (rate_limiter.task_search_limiter) |*limiter| {
        if (!limiter.isAllowed(user)) {
            r.setHeader("Retry-After", "60") catch {};
            try http.jsonError(r, 429, "Too many task views. Please wait 1 minute.");
            return;
        }
    }
    const view = @import("../util/task_view.zig");
    const input = http.parseBody(a, r, view.Input) catch {
        try http.jsonError(r, 400, "Invalid task view body");
        return;
    };
    const query = view.parse(a, user, input, std.time.milliTimestamp()) catch {
        try http.jsonError(r, 400, "Invalid task view or cursor. Refresh after changing filters.");
        return;
    };
    const slot = active_searches.fetchAdd(1, .acq_rel);
    defer _ = active_searches.fetchSub(1, .acq_rel);
    if (slot >= 2) {
        r.setHeader("Retry-After", "1") catch {};
        try http.jsonError(r, 503, "Task views are busy. Please retry.");
        return;
    }
    const raw = db.impl.taskView(a, user, query) catch |err| {
        try http.jsonError(r, if (err == error.PermissionDenied) 403 else if (err == error.NotFound) 404 else 503, if (err == error.PermissionDenied) "Workspace unavailable" else if (err == error.NotFound) "Parent task unavailable" else "Task view temporarily unavailable. Please retry.");
        return;
    };
    defer a.free(raw);
    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(view.Result), a, raw, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();
    if (parsed.value.len != 1 or parsed.value[0].result.len != 1) {
        try http.jsonError(r, 503, "Task view temporarily unavailable");
        return;
    }
    const result = parsed.value[0].result[0];
    var items = std.ArrayListUnmanaged(models.TaskResponse){};
    defer items.deinit(a);
    const limit = input.query.limit;
    for (result.rows[0..@min(result.rows.len, limit)]) |row| try items.append(a, toResponse(row.task));
    try http.jsonSuccess(r, .{
        .items = items.items,
        .next_cursor = if (result.rows.len > limit) try @import("../util/task_search.zig").next(a, query.search, result.rows[limit - 1]) else null,
        .as_of = query.search.as_of,
        .matched = result.matched,
        .counts = result.counts,
        .tags = result.tags[0..@min(50, result.tags.len)],
        .tags_more = result.tags.len > 50,
        .children = result.children,
    });
}

/// POST is deliberately read-only: search terms/tokens stay out of URL logs.
/// CSRF still applies, as for other authenticated POST requests.
pub fn searchTasks(r: zap.Request, a: std.mem.Allocator) !void {
    const user = http.getCurrentUserId(a, r) orelse {
        try http.jsonError(r, 401, "Not authenticated");
        return;
    };
    if (rate_limiter.task_search_limiter) |*limiter| {
        if (!limiter.isAllowed(user)) {
            r.setHeader("Retry-After", "60") catch {};
            try http.jsonError(r, 429, "Too many searches. Please wait 1 minute.");
            return;
        }
    }
    const search = @import("../util/task_search.zig");
    const input = http.parseBody(a, r, search.Input) catch {
        try http.jsonError(r, 400, "Invalid search body");
        return;
    };
    const query = search.parse(a, user, input, std.time.milliTimestamp()) catch {
        try http.jsonError(r, 400, "Invalid search filters or cursor. Start a new search after changing filters.");
        return;
    };
    // Leave request capacity for writes/auth; never queue unbounded DB scans.
    const slot = active_searches.fetchAdd(1, .acq_rel);
    defer _ = active_searches.fetchSub(1, .acq_rel);
    if (slot >= 2) {
        r.setHeader("Retry-After", "1") catch {};
        try http.jsonError(r, 503, "Search is busy. Please retry.");
        return;
    }
    const result = db.impl.searchTasks(a, user, query) catch |err| {
        try http.jsonError(r, if (err == error.PermissionDenied) 403 else 503, if (err == error.PermissionDenied) "Workspace unavailable" else "Search is temporarily unavailable. Please retry.");
        return;
    };
    defer a.free(result);
    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(search.Row), a, result, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();
    const rows = if (parsed.value.len > 0) parsed.value[0].result else &.{};
    var items = std.ArrayListUnmanaged(models.TaskResponse){};
    defer items.deinit(a);
    for (rows[0..@min(rows.len, input.limit)]) |row| {
        var task = toResponse(row.task);
        task.prerequisites_done = row.prerequisites_done;
        try items.append(a, task);
    }
    const cursor = if (rows.len > input.limit) try search.next(a, query, rows[input.limit - 1]) else null;
    try http.jsonSuccess(r, .{ .items = items.items, .next_cursor = cursor, .as_of = query.as_of });
}

pub fn getTrash(r: zap.Request, a: std.mem.Allocator) !void {
    const user = http.getCurrentUserId(a, r) orelse {
        try http.jsonError(r, 401, "Not authenticated");
        return;
    };
    r.parseQuery();
    const workspace = (try r.getParamStr(a, "workspace_id")) orelse "";
    const cursor = try r.getParamStr(a, "cursor");
    const ids = @import("../db/http_client.zig");
    if (!ids.validRecordIdFor(workspace, "workspaces") or (cursor != null and !ids.validRecordIdFor(cursor.?, "tasks"))) {
        try http.jsonError(r, 400, "Invalid workspace or cursor");
        return;
    }
    const result = db.impl.listTaskTrash(a, user, workspace, cursor) catch |err| {
        try http.mutationError(r, err, "Could not load trash");
        return;
    };
    defer a.free(result);
    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.Task), a, result, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();
    const rows = if (parsed.value.len > 0) parsed.value[0].result else &.{};
    var items = std.ArrayListUnmanaged(models.TaskResponse){};
    defer items.deinit(a);
    for (rows[0..@min(rows.len, 100)]) |task| try items.append(a, toResponse(task));
    try http.jsonSuccess(r, .{ .items = items.items, .next_cursor = if (rows.len > 100) @as(?[]const u8, rows[99].id) else null });
}

pub fn restoreTask(r: zap.Request, task_id: []const u8, a: std.mem.Allocator) !void {
    const user = http.getCurrentUserId(a, r) orelse {
        try http.jsonError(r, 401, "Not authenticated");
        return;
    };
    if (!try rateLimitWrite(r, user)) return;
    const Request = struct { delete_batch: ?[]const u8 = null };
    const request = if (std.mem.trim(u8, r.body orelse "", " \t\r\n").len == 0) Request{} else http.parseBody(a, r, Request) catch {
        try http.jsonError(r, 400, "Invalid JSON body");
        return;
    };
    if (request.delete_batch) |batch| {
        if (batch.len != 64 or std.mem.indexOfNone(u8, batch, "0123456789abcdef") != null) {
            try http.jsonError(r, 400, "Invalid deletion batch");
            return;
        }
    }
    const result = db.impl.restoreTask(a, task_id, user, request.delete_batch) catch |err| {
        try http.mutationError(r, err, "Could not restore task");
        return;
    };
    defer a.free(result);
    db.logActivity(a, user, "restore_task", "task", task_id) catch {};
    try http.jsonSuccess(r, models.SuccessResponse{ .status = "restored" });
}

pub fn createTask(r: zap.Request, req_alloc: std.mem.Allocator) !void {
    const user_id = http.getCurrentUserId(req_alloc, r) orelse {
        try http.jsonError(r, 401, "Login required");
        return;
    };
    if (!try rateLimitWrite(r, user_id)) return;

    const request = http.parseBody(req_alloc, r, models.CreateTaskRequest) catch {
        try http.jsonError(r, 400, "Invalid JSON body");
        return;
    };

    if (!validation.validateTaskTitle(request.title)) {
        try http.jsonError(r, 400, "Title must be between 1 and 500 characters");
        return;
    }

    if (request.due_date) |dd| {
        if (!validation.validateDueDate(dd)) {
            try http.jsonError(r, 400, "Invalid due_date format");
            return;
        }
        if (validation.isDueDateInPast(dd, std.time.timestamp())) {
            try http.jsonError(r, 400, "Due date must be in the future");
            return;
        }
    }

    const priority = request.priority orelse "normal";
    const status = request.status orelse "todo";
    const recurrence = request.recurrence orelse "none";
    if (!try validateTaskFields(r, priority, status, recurrence, request.notes, request.tags)) return;
    if (!try validateEffort(r, request.estimate_minutes, request.tracked_minutes)) return;
    if (!try validatePrerequisites(r, request.prerequisite_ids)) return;

    const workspace_id = if (request.workspace_id) |workspace|
        workspace
    else
        db.ensurePersonalWorkspace(req_alloc, user_id, "User") catch {
            try http.jsonError(r, 500, "Failed to initialize workspace");
            return;
        };
    const workspace_id_allocated = request.workspace_id == null;
    defer if (workspace_id_allocated) req_alloc.free(workspace_id);

    const writable = db.canWriteWorkspace(req_alloc, user_id, workspace_id) catch {
        try http.jsonError(r, 500, "Failed to verify workspace access");
        return;
    };
    if (!writable) {
        try http.jsonError(r, 403, "Forbidden: workspace is read-only or unavailable");
        return;
    }

    // A subtask must belong to a task the caller can already write to,
    // otherwise the parent link becomes a way to attach rows to someone
    // else's task.
    if (request.parent_id) |parent| {
        if (!std.mem.startsWith(u8, parent, "tasks:")) {
            try http.jsonError(r, 400, "Invalid parent task ID");
            return;
        }
        const parent_writable = db.canWriteTask(req_alloc, parent, user_id) catch false;
        if (!parent_writable) {
            try http.jsonError(r, 403, "Forbidden: parent task is not yours");
            return;
        }
        const parent_result = try db.getTaskById(req_alloc, parent);
        defer req_alloc.free(parent_result);
        const parsed_parent = try std.json.parseFromSlice([]models.SurrealResponse(models.Task), req_alloc, parent_result, .{ .ignore_unknown_fields = true });
        defer parsed_parent.deinit();
        if (parsed_parent.value.len == 0 or parsed_parent.value[0].result.len == 0) {
            try http.jsonError(r, 400, "Parent task is unavailable");
            return;
        }
        const parent_task = parsed_parent.value[0].result[0];
        if (parent_task.workspace_id == null or !std.mem.eql(u8, parent_task.workspace_id.?, workspace_id)) {
            try http.jsonError(r, 400, "Parent task must belong to the same workspace");
            return;
        }
        if (parent_task.parent_id != null) {
            try http.jsonError(r, 400, "Subtasks support one level of nesting");
            return;
        }
    }

    if (request.assignee_id) |assignee| {
        if (!std.mem.startsWith(u8, assignee, "users:")) {
            try http.jsonError(r, 400, "Invalid assignee ID");
            return;
        }
        if (!try assigneeIsMember(req_alloc, assignee, workspace_id)) {
            try http.jsonError(r, 400, "The assignee is not a member of this workspace");
            return;
        }
    }

    const db_result = db.createTask(req_alloc, .{
        .user_id = user_id,
        .workspace_id = workspace_id,
        .title = request.title,
        .priority = priority,
        .notes = request.notes orelse "",
        .tags = request.tags orelse &.{},
        .due_date = request.due_date,
        .estimate_minutes = request.estimate_minutes orelse 0,
        .tracked_minutes = request.tracked_minutes orelse 0,
        .milestone = request.milestone orelse false,
        .prerequisite_ids = request.prerequisite_ids orelse &.{},
        .status = status,
        .recurrence = recurrence,
        .parent_id = request.parent_id,
        .assignee_id = request.assignee_id,
    }) catch |err| {
        log.warn("Failed to create task: {}", .{err});
        try http.mutationError(r, err, "Failed to create task");
        return;
    };
    defer req_alloc.free(db_result);

    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.Task), req_alloc, db_result, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();

    if (parsed.value.len == 0 or parsed.value[0].result.len == 0) {
        try http.jsonError(r, 500, "Failed to create task");
        return;
    }
    const task = parsed.value[0].result[0];
    db.logActivity(req_alloc, user_id, "create_task", "task", task.id) catch |err| {
        log.warn("Failed to log create task activity: {}", .{err});
    };

    try taskEtag(r, req_alloc, task);
    try http.jsonCreated(r, toResponse(task));
}

fn toResponse(task: models.Task) models.TaskResponse {
    return .{
        .version = task.version,
        .id = task.id,
        .deleted_at = task.deleted_at,
        .delete_batch = task.delete_batch,
        .workspace_id = task.workspace_id,
        .title = task.title,
        .completed = task.completed,
        .created_at = task.created_at,
        .due_date = task.due_date,
        .estimate_minutes = task.estimate_minutes,
        .tracked_minutes = task.tracked_minutes,
        .milestone = task.milestone,
        .prerequisite_ids = task.prerequisite_ids,
        .priority = task.priority,
        .reminder_sent = task.reminder_sent,
        .notes = task.notes,
        .tags = task.tags,
        .updated_at = task.updated_at,
        .status = task.status,
        .recurrence = task.recurrence,
        .parent_id = task.parent_id,
        .assignee_id = task.assignee_id,
    };
}

/// An assignee has to be someone who can actually see the task. Without this
/// an admin could point a task at any account in the database by id, which
/// both leaks that the account exists and puts a stranger's name on work in a
/// workspace they are not part of.
fn assigneeIsMember(req_alloc: std.mem.Allocator, assignee_id: []const u8, workspace_id: []const u8) !bool {
    const role = db.getWorkspaceRole(req_alloc, assignee_id, workspace_id) catch return false;
    if (role) |r| {
        req_alloc.free(r);
        return true;
    }
    return false;
}

/// Shared validation for the fields create and update have in common.
/// Returns false when a response has already been written.
fn validateTaskFields(
    r: zap.Request,
    priority: ?[]const u8,
    status: ?[]const u8,
    recurrence: ?[]const u8,
    notes: ?[]const u8,
    tags: ?[]const []const u8,
) !bool {
    if (priority) |v| if (!validation.validateTaskPriority(v)) {
        try http.jsonError(r, 400, "Invalid priority");
        return false;
    };
    if (status) |v| if (!validation.validateTaskStatus(v)) {
        try http.jsonError(r, 400, "Invalid status");
        return false;
    };
    if (recurrence) |v| if (!validation.validateRecurrence(v)) {
        try http.jsonError(r, 400, "Invalid recurrence");
        return false;
    };
    if (notes) |v| if (v.len > 5000) {
        try http.jsonError(r, 400, "Notes must be at most 5000 characters");
        return false;
    };
    if (tags) |v| if (!validateTags(v)) {
        try http.jsonError(r, 400, "Tags must be 1-32 characters, at most 12 per task");
        return false;
    };
    return true;
}

/// Tags are free-form labels, so they get their own limits rather than
/// inheriting the title's. Capping both the count and each label's length
/// stops a single task from carrying an unbounded array into the database.
const MAX_TAGS = 12;
const MAX_TAG_LEN = 32;

fn validateEffort(r: zap.Request, estimate: ?i64, tracked: ?i64) !bool {
    for ([_]?i64{ estimate, tracked }) |field| {
        if (field) |minutes| {
            if (minutes < 0 or minutes > models.max_task_minutes) {
                try http.jsonError(r, 400, "Task effort must be between 0 and 525600 whole minutes");
                return false;
            }
        }
    }
    return true;
}

fn validatePrerequisites(r: zap.Request, optional: ?[]const []const u8) !bool {
    const ids = optional orelse return true;
    if (ids.len > models.max_task_prerequisites) {
        try http.jsonError(r, 400, "A task can have at most 12 prerequisites.");
        return false;
    }
    for (ids, 0..) |id, index| {
        if (id.len > 128 or !@import("../db/http_client.zig").validRecordIdFor(id, "tasks")) {
            try http.jsonError(r, 400, "Invalid prerequisite task ID.");
            return false;
        }
        for (ids[0..index]) |previous| {
            if (std.mem.eql(u8, id, previous)) {
                try http.jsonError(r, 400, "Prerequisites must be distinct.");
                return false;
            }
        }
    }
    return true;
}

fn validateTags(tags: []const []const u8) bool {
    if (tags.len > MAX_TAGS) return false;
    for (tags) |tag| {
        if (tag.len == 0 or tag.len > MAX_TAG_LEN) return false;
        for (tag) |c| {
            // Control bytes only; labels are displayed with textContent, so
            // punctuation and non-ASCII are fine and useful.
            if (c < 0x20 or c == 0x7F) return false;
        }
    }
    return true;
}

/// PUT /api/tasks/:id
///
/// A body with fields patches those fields. A body-less PUT toggles
/// completion, which is what the checkbox in the UI has always sent and what
/// this route used to do unconditionally.
pub fn updateTask(r: zap.Request, task_id: []const u8, req_alloc: std.mem.Allocator) !void {
    const user_id = http.getCurrentUserId(req_alloc, r) orelse {
        try http.jsonError(r, 401, "Unauthorized");
        return;
    };
    const body = r.body orelse "";
    const has_body = std.mem.trim(u8, body, " \t\r\n").len > 0;
    if (!has_body) {
        try toggleTask(r, task_id, req_alloc);
        return;
    }
    if (!try rateLimitWrite(r, user_id)) return;

    const request = http.parseBody(req_alloc, r, models.UpdateTaskRequest) catch {
        try http.jsonError(r, 400, "Invalid JSON body");
        return;
    };

    if (request.title) |title| {
        if (!validation.validateTaskTitle(title)) {
            try http.jsonError(r, 400, "Title must be between 1 and 500 characters");
            return;
        }
    }
    if (!try validateTaskFields(r, request.priority, request.status, request.recurrence, request.notes, request.tags)) return;
    if (!try validateEffort(r, request.estimate_minutes, request.tracked_minutes)) return;
    if (!try validatePrerequisites(r, request.prerequisite_ids)) return;
    // An empty due_date is the documented way to clear one, so it skips the
    // format check that a real value must pass.
    if (request.due_date) |dd| {
        if (dd.len > 0) {
            if (!validation.validateDueDate(dd)) {
                try http.jsonError(r, 400, "Invalid due_date format");
                return;
            }
            if (validation.isDueDateInPast(dd, std.time.timestamp())) {
                try http.jsonError(r, 400, "Due date must be in the future");
                return;
            }
        }
    }
    // SECURITY: authorization before the write, same as toggle and delete. A
    // task in a shared workspace is writable by its members; a personal task
    // only by its owner.
    const can_write = db.canWriteTask(req_alloc, task_id, user_id) catch {
        try http.jsonError(r, 500, "Failed to verify ownership");
        return;
    };
    if (!can_write) {
        try http.jsonError(r, 403, "Forbidden: not your task");
        return;
    }

    if (request.assignee_id) |assignee| {
        if (assignee.len > 0) {
            if (!@import("../db/http_client.zig").validRecordIdFor(assignee, "users")) {
                try http.jsonError(r, 400, "Invalid assignee ID");
                return;
            }
            const task_result = try db.getTaskById(req_alloc, task_id);
            defer req_alloc.free(task_result);
            const current = try std.json.parseFromSlice([]models.SurrealResponse(models.Task), req_alloc, task_result, .{ .ignore_unknown_fields = true });
            defer current.deinit();
            if (current.value.len == 0 or current.value[0].result.len == 0) {
                try http.jsonError(r, 404, "Task not found");
                return;
            }
            const workspace = current.value[0].result[0].workspace_id;
            if (workspace == null or !try assigneeIsMember(req_alloc, assignee, workspace.?)) {
                try http.jsonError(r, 400, "The assignee is not a member of this workspace");
                return;
            }
        }
    }

    const version = (try expectedVersion(r)) orelse return;
    const db_result = db.updateTask(req_alloc, task_id, user_id, .{
        .expected_version = version,
        .title = request.title,
        .priority = request.priority,
        .notes = request.notes,
        .completed = request.completed,
        .tags = request.tags,
        .due_date = request.due_date,
        .estimate_minutes = request.estimate_minutes,
        .tracked_minutes = request.tracked_minutes,
        .milestone = request.milestone,
        .prerequisite_ids = request.prerequisite_ids,
        .status = request.status,
        .recurrence = request.recurrence,
        .assignee_id = request.assignee_id,
    }) catch |err| {
        if (err == error.Conflict) {
            try http.jsonError(r, 409, "Task changed. Refresh and retry.");
            return;
        }
        try http.mutationError(r, err, "Failed to update task");
        return;
    };
    defer req_alloc.free(db_result);

    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.Task), req_alloc, db_result, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();
    if (parsed.value.len == 0 or parsed.value[0].result.len == 0) {
        try http.jsonError(r, 404, "Task not found");
        return;
    }

    const task = parsed.value[0].result[0];
    db.logActivity(req_alloc, user_id, "update_task", "task", task.id) catch |err| {
        log.warn("Failed to log update task activity: {}", .{err});
    };

    try taskEtag(r, req_alloc, task);
    try http.jsonSuccess(r, toResponse(task));
}

pub fn toggleTask(r: zap.Request, task_id: []const u8, req_alloc: std.mem.Allocator) !void {
    const user_id = http.getCurrentUserId(req_alloc, r) orelse {
        try http.jsonError(r, 401, "Unauthorized");
        return;
    };
    if (!try rateLimitWrite(r, user_id)) return;

    const is_owner = db.verifyTaskOwnership(req_alloc, task_id, user_id) catch {
        try http.jsonError(r, 500, "Failed to verify ownership");
        return;
    };

    if (!is_owner) {
        try http.jsonError(r, 403, "Forbidden: not your task");
        return;
    }

    const version = (try expectedVersion(r)) orelse return;
    const db_result = db.toggleTask(req_alloc, task_id, user_id, version) catch |err| {
        if (err == error.Conflict) {
            try http.jsonError(r, 409, "Task changed. Refresh and retry.");
            return;
        }
        try http.mutationError(r, err, "Failed to toggle task");
        return;
    };
    defer req_alloc.free(db_result);

    // Parse result to return updated task
    // toggleTask returns the updated records
    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.Task), req_alloc, db_result, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();

    if (parsed.value.len == 0 or parsed.value[0].result.len == 0) {
        try http.jsonError(r, 500, "Failed to toggle task");
        return;
    }
    const task = parsed.value[0].result[0];
    db.logActivity(req_alloc, user_id, "toggle_task", "task", task.id) catch |err| {
        log.warn("Failed to log toggle task activity: {}", .{err});
    };

    try taskEtag(r, req_alloc, task);
    try http.jsonSuccess(r, toResponse(task));
}

pub fn deleteTask(r: zap.Request, task_id: []const u8, req_alloc: std.mem.Allocator) !void {
    const user_id = http.getCurrentUserId(req_alloc, r) orelse {
        try http.jsonError(r, 401, "Unauthorized");
        return;
    };
    if (!try rateLimitWrite(r, user_id)) return;

    const is_owner = db.verifyTaskOwnership(req_alloc, task_id, user_id) catch {
        try http.jsonError(r, 500, "Failed to verify ownership");
        return;
    };

    if (!is_owner) {
        try http.jsonError(r, 403, "Forbidden: not your task");
        return;
    }

    // Subtasks go with the parent. Leaving them behind would strand rows that
    // no view lists, since a subtask is only ever shown under its parent.
    const version = (try expectedVersion(r)) orelse return;
    const result = db.deleteTaskWithChildren(req_alloc, task_id, user_id, version) catch |err| {
        try http.mutationError(r, err, "Failed to delete task");
        return;
    };
    defer req_alloc.free(result);
    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.Task), req_alloc, result, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();
    db.logActivity(req_alloc, user_id, "delete_task", "task", task_id) catch |err| {
        log.warn("Failed to log delete task activity: {}", .{err});
    };

    try http.jsonSuccess(r, .{ .status = "success", .delete_batch = parsed.value[0].result[0].delete_batch });
}
