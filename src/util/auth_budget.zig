const std = @import("std");

/// Non-blocking admission for entire password workflows, including decoy
/// verification. No waiting queue may occupy the remaining request threads.
pub const Budget = struct {
    mutex: std.Thread.Mutex = .{},
    active: usize = 0,
    limit: usize,

    pub fn init(threads: usize) Budget {
        return .{ .limit = @min(2, @max(1, threads -| 1)) };
    }

    pub fn acquire(self: *Budget) bool {
        self.mutex.lock();
        defer self.mutex.unlock();
        if (self.active >= self.limit) return false;
        self.active += 1;
        return true;
    }

    pub fn release(self: *Budget) void {
        self.mutex.lock();
        defer self.mutex.unlock();
        std.debug.assert(self.active > 0);
        self.active -= 1;
    }
};

pub fn passwordWorkflow(method: []const u8, path: []const u8) bool {
    if (std.mem.eql(u8, method, "POST")) {
        for ([_][]const u8{ "/api/auth/signup", "/api/auth/login", "/api/auth/reset-password" }) |route| {
            if (std.mem.eql(u8, path, route)) return true;
        }
        return std.mem.startsWith(u8, path, "/api/workspaces/") and std.mem.endsWith(u8, path, "/owner");
    }
    return (std.mem.eql(u8, method, "PUT") and std.mem.eql(u8, path, "/api/profile/password")) or
        (std.mem.eql(u8, method, "DELETE") and std.mem.eql(u8, path, "/api/account"));
}

test "password budget reserves threads, refuses without queuing and recovers" {
    const single = Budget.init(2);
    try std.testing.expectEqual(@as(usize, 1), single.limit);
    var budget = Budget.init(16);
    try std.testing.expect(budget.acquire());
    try std.testing.expect(budget.acquire());
    try std.testing.expect(!budget.acquire());
    budget.release();
    try std.testing.expect(budget.acquire());
    budget.release();
    budget.release();
    try std.testing.expectEqual(@as(usize, 0), budget.active);
}

test "all password workflows share admission, reads and unrelated writes do not" {
    for ([_][]const u8{ "/api/auth/login", "/api/auth/signup", "/api/auth/reset-password", "/api/workspaces/workspaces%3Aa/owner" }) |path| {
        try std.testing.expect(passwordWorkflow("POST", path));
        try std.testing.expect(!passwordWorkflow("GET", path));
    }
    try std.testing.expect(passwordWorkflow("PUT", "/api/profile/password"));
    try std.testing.expect(passwordWorkflow("DELETE", "/api/account"));
    try std.testing.expect(!passwordWorkflow("POST", "/api/tasks"));
    try std.testing.expect(!passwordWorkflow("GET", "/api/health"));
    try std.testing.expect(!passwordWorkflow("POST", "/api/auth/forgot-password"));
}
