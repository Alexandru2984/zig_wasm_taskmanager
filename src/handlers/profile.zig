const std = @import("std");
const log = @import("../util/log.zig");
const zap = @import("zap");
const db = @import("../db/db.zig");
const models = @import("../domain/models.zig");
const auth = @import("../services/auth.zig");
const validation = @import("../util/validation.zig");
const http = @import("../util/http.zig");
const timezone = @import("../util/timezone.zig");
const rate_limiter = @import("../util/rate_limiter.zig");

pub fn getProfile(r: zap.Request, req_alloc: std.mem.Allocator) !void {
    const user_id = http.getCurrentUserId(req_alloc, r) orelse {
        try http.jsonError(r, 401, "Not authenticated");
        return;
    };

    const db_result = db.getUserById(req_alloc, user_id) catch {
        try http.jsonError(r, 500, "Database error");
        return;
    };
    defer req_alloc.free(db_result);

    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.User), req_alloc, db_result, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();

    if (parsed.value.len == 0 or parsed.value[0].result.len == 0) {
        try http.jsonError(r, 404, "User not found");
        return;
    }
    const user = parsed.value[0].result[0];

    const response = models.UserProfile{
        .id = user.id,
        .email = user.email,
        .name = user.name,
        .email_verified = user.email_verified,
        .timezone = user.timezone,
    };

    try http.jsonSuccess(r, response);
}

pub fn updateProfile(r: zap.Request, req_alloc: std.mem.Allocator) !void {
    const user_id = http.getCurrentUserId(req_alloc, r) orelse {
        try http.jsonError(r, 401, "Not authenticated");
        return;
    };

    const request = http.parseBody(req_alloc, r, models.UpdateProfileRequest) catch {
        try http.jsonError(r, 400, "Invalid JSON body");
        return;
    };

    if (!validation.validateName(request.name)) {
        try http.jsonError(r, 400, "Invalid name format");
        return;
    }

    var zone = request.timezone;
    if (zone) |name| if (name.len > 0) {
        zone = timezone.canonical(name);
        var data = timezone.Zone.load(req_alloc, name) catch |err| {
            if (err == error.OutOfMemory) return err;
            try http.jsonError(r, 400, "Unknown time zone. Use an IANA name such as Europe/Bucharest.");
            return;
        };
        data.deinit();
    };

    _ = db.updateProfile(req_alloc, user_id, request.name, zone) catch {
        try http.jsonError(r, 500, "Failed to update profile");
        return;
    };
    db.logActivity(req_alloc, user_id, "update_profile", "user", user_id) catch |err| {
        log.warn("Failed to log profile activity: {}", .{err});
    };

    // Return updated profile
    // We could fetch it again, or just construct it if we trust the update
    // Let's fetch it to be sure and consistent
    const db_result = db.getUserById(req_alloc, user_id) catch {
        try http.jsonError(r, 500, "Database error");
        return;
    };
    defer req_alloc.free(db_result);

    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.User), req_alloc, db_result, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();

    if (parsed.value.len == 0 or parsed.value[0].result.len == 0) {
        try http.jsonError(r, 500, "Failed to retrieve updated profile");
        return;
    }
    const user = parsed.value[0].result[0];

    const response = models.UserProfile{
        .id = user.id,
        .email = user.email,
        .name = user.name,
        .email_verified = user.email_verified,
        .timezone = user.timezone,
    };

    try http.jsonSuccess(r, response);
}

pub fn changePassword(r: zap.Request, req_alloc: std.mem.Allocator) !void {
    const user_id = http.getCurrentUserId(req_alloc, r) orelse {
        try http.jsonError(r, 401, "Not authenticated");
        return;
    };

    // SECURITY: cap online brute-force of the current password (the session is
    // already valid, but old_password is still a secret worth protecting).
    if (rate_limiter.password_change_limiter) |*limiter| {
        if (!limiter.isAllowed(user_id)) {
            r.setHeader("Retry-After", "900") catch {};
            try http.jsonError(r, 429, "Too many password change attempts. Please wait 15 minutes.");
            return;
        }
    }

    const request = http.parseBody(req_alloc, r, models.ChangePasswordRequest) catch {
        try http.jsonError(r, 400, "Invalid JSON body");
        return;
    };

    // Verify old password
    // Need to fetch user first to get hash
    const db_result = db.getUserById(req_alloc, user_id) catch {
        try http.jsonError(r, 500, "Database error");
        return;
    };
    defer req_alloc.free(db_result);

    const parsed = try std.json.parseFromSlice([]models.SurrealResponse(models.User), req_alloc, db_result, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();

    if (parsed.value.len == 0 or parsed.value[0].result.len == 0) {
        try http.jsonError(r, 404, "User not found");
        return;
    }
    const user = parsed.value[0].result[0];

    const valid = auth.verifyPassword(req_alloc, user.password_hash, request.old_password) catch false;
    if (!valid) {
        try http.jsonError(r, 403, "Invalid old password");
        return;
    }

    // SECURITY: Prevent reusing same password
    if (std.mem.eql(u8, request.new_password, request.old_password)) {
        try http.jsonError(r, 400, "New password must be different from current password");
        return;
    }

    // Validate new password
    const pwd_result = validation.validatePasswordStrength(request.new_password);
    if (!pwd_result.valid) {
        if (pwd_result.too_short) {
            try http.jsonError(r, 400, "New password must be at least 8 characters");
        } else if (pwd_result.too_long) {
            try http.jsonError(r, 400, "New password is too long");
        } else if (pwd_result.common) {
            try http.jsonError(r, 400, "That password is too common. Please choose a less guessable one.");
        } else {
            try http.jsonError(r, 400, "New password must contain at least one letter and one number");
        }
        return;
    }

    // Update password
    const new_hash = try auth.hashPassword(req_alloc, request.new_password);
    const new_session = db.changePasswordAtomic(req_alloc, user_id, user.password_hash, new_hash) catch |err| {
        try http.mutationError(r, err, "Failed to change password");
        return;
    };
    http.setAuthCookie(r, new_session);
    db.logActivity(req_alloc, user_id, "change_password", "user", user_id) catch |err| {
        log.warn("Failed to log password activity: {}", .{err});
    };

    try http.jsonSuccess(r, models.SuccessResponse{ .status = "Password updated successfully" });
}
