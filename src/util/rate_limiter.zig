// Rate Limiter Module
// SECURITY: Prevents brute-force attacks on auth endpoints
// Uses sliding window counter per IP

const std = @import("std");

/// Rate limit configuration
pub const RateLimitConfig = struct {
    max_requests: u32 = 5, // Max requests per window
    window_seconds: u64 = 60, // Window size in seconds
    max_keys: usize = 4096,
    max_key_bytes: usize = 256,
};

/// Rate limiter state for a single IP
const IpState = struct {
    count: u32,
    window_start: i64,
};

/// Thread-safe rate limiter using HashMap
pub const RateLimiter = struct {
    map: std.StringHashMap(IpState),
    config: RateLimitConfig,
    allocator: std.mem.Allocator,
    mutex: std.Thread.Mutex,
    last_capacity_cleanup: i64 = -1,

    pub fn init(allocator: std.mem.Allocator, config: RateLimitConfig) RateLimiter {
        return .{
            .map = std.StringHashMap(IpState).init(allocator),
            .config = config,
            .allocator = allocator,
            .mutex = .{},
        };
    }

    pub fn deinit(self: *RateLimiter) void {
        // Free all keys
        var it = self.map.keyIterator();
        while (it.next()) |key| {
            self.allocator.free(key.*);
        }
        self.map.deinit();
    }

    /// Check if request is allowed for this IP
    /// Returns true if allowed, false if rate limited
    pub fn isAllowed(self: *RateLimiter, ip: []const u8) bool {
        self.mutex.lock();
        defer self.mutex.unlock();

        const now = std.time.timestamp();
        const window_size: i64 = @intCast(self.config.window_seconds);
        if (ip.len == 0 or ip.len > self.config.max_key_bytes) return false;

        // SECURITY: every allocation failure below denies the request rather
        // than allowing it. This limiter guards login and password reset; an
        // attacker who can drive the process to OOM should not thereby switch
        // brute-force protection off. Memory pressure makes requests fail
        // either way — failing them as 429 is the safe half of that choice.
        if (self.map.get(ip)) |state| {
            // Check if we're in a new window
            if (now - state.window_start >= window_size) {
                // New window - reset
                self.map.put(ip, .{ .count = 1, .window_start = now }) catch return false;
                return true;
            }

            // Same window - check count
            if (state.count >= self.config.max_requests) {
                return false; // Rate limited!
            }

            // Increment count
            self.map.put(ip, .{ .count = state.count + 1, .window_start = state.window_start }) catch return false;
            return true;
        } else {
            // New IP - add to map
            if (!self.hasCapacity(now)) return false;
            const ip_copy = self.allocator.dupe(u8, ip) catch return false;
            self.map.put(ip_copy, .{ .count = 1, .window_start = now }) catch {
                self.allocator.free(ip_copy);
                return false;
            };
            return true;
        }
    }

    /// Check whether a request would currently be allowed WITHOUT consuming
    /// budget. Pair with isAllowed() on the failure path when you only want to
    /// count failures (e.g. failed logins) so success never burns the budget.
    pub fn peek(self: *RateLimiter, ip: []const u8) bool {
        self.mutex.lock();
        defer self.mutex.unlock();

        const now = std.time.timestamp();
        const window_size: i64 = @intCast(self.config.window_seconds);

        if (ip.len == 0 or ip.len > self.config.max_key_bytes) return false;

        if (self.map.get(ip)) |state| {
            if (now - state.window_start >= window_size) return true; // window expired
            return state.count < self.config.max_requests;
        }
        return self.hasCapacity(now);
    }

    /// Get remaining requests for an IP
    pub fn getRemaining(self: *RateLimiter, ip: []const u8) u32 {
        self.mutex.lock();
        defer self.mutex.unlock();

        const now = std.time.timestamp();
        const window_size: i64 = @intCast(self.config.window_seconds);
        if (ip.len == 0 or ip.len > self.config.max_key_bytes) return 0;

        if (self.map.get(ip)) |state| {
            if (now - state.window_start >= window_size) {
                return self.config.max_requests;
            }
            if (state.count >= self.config.max_requests) {
                return 0;
            }
            return self.config.max_requests - state.count;
        }
        return if (self.hasCapacity(now)) self.config.max_requests else 0;
    }

    /// Clean up old entries (call periodically)
    pub fn cleanup(self: *RateLimiter) void {
        self.mutex.lock();
        defer self.mutex.unlock();
        self.cleanupLocked(std.time.timestamp());
    }

    fn hasCapacity(self: *RateLimiter, now: i64) bool {
        if (self.map.count() < self.config.max_keys) return true;
        // Bound a full-map scan to once per second during a new-key flood.
        if (self.last_capacity_cleanup != now) {
            self.last_capacity_cleanup = now;
            self.cleanupLocked(now);
        }
        return self.map.count() < self.config.max_keys;
    }

    fn cleanupLocked(self: *RateLimiter, now: i64) void {
        const window_size: i64 = @intCast(self.config.window_seconds);
        // Fixed-size batches: cleanup must also work under memory pressure.
        while (true) {
            var keys: [128][]const u8 = undefined;
            var count: usize = 0;
            var it = self.map.iterator();
            while (it.next()) |entry| {
                if (now - entry.value_ptr.window_start >= window_size) {
                    keys[count] = entry.key_ptr.*;
                    count += 1;
                    if (count == keys.len) break;
                }
            }
            for (keys[0..count]) |key| {
                _ = self.map.remove(key);
                self.allocator.free(key);
            }
            if (count < keys.len) break;
        }
    }
};

/// Key for limits that must hold for a whole network. One IPv6 customer
/// controls at least a /64, so counting single IPv6 addresses limits nobody.
/// IPv4 addresses, mapped or not, count one by one. Text that is not an address
/// is used as it is.
pub fn networkKey(buf: *[23]u8, ip: []const u8) []const u8 {
    const address = std.net.Ip6Address.parse(ip, 0) catch return ip;
    const bytes = address.sa.addr;
    if (std.mem.startsWith(u8, &bytes, &([_]u8{0} ** 10 ++ [_]u8{ 0xff, 0xff }))) {
        return std.fmt.bufPrint(buf, "{d}.{d}.{d}.{d}", .{ bytes[12], bytes[13], bytes[14], bytes[15] }) catch ip;
    }
    const hex = std.fmt.bytesToHex(bytes[0..8].*, .lower);
    return std.fmt.bufPrint(buf, "{s}/64", .{hex}) catch ip;
}

// Global rate limiters for different endpoints
pub var login_limiter: ?RateLimiter = null;
pub var login_account_limiter: ?RateLimiter = null;
pub var signup_limiter: ?RateLimiter = null;
pub var signup_network_limiter: ?RateLimiter = null;
pub var forgot_password_limiter: ?RateLimiter = null;
pub var verify_limiter: ?RateLimiter = null;
pub var reset_password_limiter: ?RateLimiter = null;
pub var resend_verification_limiter: ?RateLimiter = null;
pub var task_write_limiter: ?RateLimiter = null;
pub var task_read_limiter: ?RateLimiter = null;
pub var task_search_limiter: ?RateLimiter = null;
pub var workspace_invite_limiter: ?RateLimiter = null;
pub var password_change_limiter: ?RateLimiter = null;
pub var account_export_limiter: ?RateLimiter = null;

/// Initialize all rate limiters
pub fn initAll(allocator: std.mem.Allocator) void {
    account_export_limiter = RateLimiter.init(allocator, .{ .max_requests = 3, .window_seconds = 60 });
    // Login: 5 attempts per minute
    login_limiter = RateLimiter.init(allocator, .{ .max_requests = 5, .window_seconds = 60 });
    // Login per account/email: slows distributed credential stuffing.
    login_account_limiter = RateLimiter.init(allocator, .{ .max_requests = 10, .window_seconds = 300 });

    // Signup: 3 per minute (limit account creation abuse, not enumeration)
    signup_limiter = RateLimiter.init(allocator, .{ .max_requests = 3, .window_seconds = 60 });
    // Signup per network: the answer for a taken address differs from the answer
    // for a free one, so bound how many addresses one network can probe.
    signup_network_limiter = RateLimiter.init(allocator, .{ .max_requests = 10, .window_seconds = 3600 });

    // Forgot password: 3 per minute
    forgot_password_limiter = RateLimiter.init(allocator, .{ .max_requests = 3, .window_seconds = 60 });

    // Email verify: 10 per minute per IP (brute-force protection; per-user check also kicks in)
    verify_limiter = RateLimiter.init(allocator, .{ .max_requests = 10, .window_seconds = 60 });

    // Reset password submission: 5 per minute per IP
    reset_password_limiter = RateLimiter.init(allocator, .{ .max_requests = 5, .window_seconds = 60 });

    // Resend verification: 3 per 5 minutes (expensive: triggers SMTP send)
    resend_verification_limiter = RateLimiter.init(allocator, .{ .max_requests = 3, .window_seconds = 300 });

    // Task write operations (create/toggle/delete): 60 per minute per user.
    // Stops an authenticated user from spamming the DB.
    task_write_limiter = RateLimiter.init(allocator, .{ .max_requests = 60, .window_seconds = 60 });
    task_read_limiter = RateLimiter.init(allocator, .{ .max_requests = 600, .window_seconds = 60 });
    task_search_limiter = RateLimiter.init(allocator, .{ .max_requests = 120, .window_seconds = 60 });
    // Workspace invites trigger email. Keep the budget tight per inviting user.
    workspace_invite_limiter = RateLimiter.init(allocator, .{ .max_requests = 10, .window_seconds = 3600 });
    // Password change verifies the current password — cap online guessing at
    // 5 per 15 minutes per user even when the session is already valid.
    password_change_limiter = RateLimiter.init(allocator, .{ .max_requests = 5, .window_seconds = 900 });

    std.debug.print("✅ Rate limiters initialized\n", .{});
}

/// Cleanup all rate limiters
pub fn cleanupAll() void {
    if (account_export_limiter) |*l| l.cleanup();
    if (login_limiter) |*l| l.cleanup();
    if (login_account_limiter) |*l| l.cleanup();
    if (signup_limiter) |*l| l.cleanup();
    if (signup_network_limiter) |*l| l.cleanup();
    if (forgot_password_limiter) |*l| l.cleanup();
    if (verify_limiter) |*l| l.cleanup();
    if (reset_password_limiter) |*l| l.cleanup();
    if (resend_verification_limiter) |*l| l.cleanup();
    if (task_write_limiter) |*l| l.cleanup();
    if (task_read_limiter) |*l| l.cleanup();
    if (task_search_limiter) |*l| l.cleanup();
    if (workspace_invite_limiter) |*l| l.cleanup();
    if (password_change_limiter) |*l| l.cleanup();
}

var cleanup_thread: ?std.Thread = null;
var cleanup_running: std.atomic.Value(bool) = std.atomic.Value(bool).init(false);

fn cleanupLoop() void {
    while (cleanup_running.load(.acquire)) {
        // Sleep for 60 seconds (check every minute)
        // We sleep in small chunks to allow faster shutdown
        var i: usize = 0;
        while (i < 60 and cleanup_running.load(.acquire)) : (i += 1) {
            std.Thread.sleep(1 * std.time.ns_per_s);
        }

        if (cleanup_running.load(.acquire)) {
            cleanupAll();
        }
    }
}

pub fn startCleanupThread() !void {
    if (cleanup_thread != null) return;

    cleanup_running.store(true, .release);
    cleanup_thread = try std.Thread.spawn(.{}, cleanupLoop, .{});
    std.debug.print("✅ Rate limiter cleanup thread started\n", .{});
}

pub fn stopCleanupThread() void {
    if (cleanup_thread) |thread| {
        cleanup_running.store(false, .release);
        thread.join();
        cleanup_thread = null;
        std.debug.print("🛑 Rate limiter cleanup thread stopped\n", .{});
    }
}

/// Cleanup all rate limiters
pub fn deinitAll() void {
    stopCleanupThread();
    if (account_export_limiter) |*l| l.deinit();
    account_export_limiter = null;

    if (login_limiter) |*l| l.deinit();
    if (login_account_limiter) |*l| l.deinit();
    if (signup_limiter) |*l| l.deinit();
    if (signup_network_limiter) |*l| l.deinit();
    if (forgot_password_limiter) |*l| l.deinit();
    if (verify_limiter) |*l| l.deinit();
    if (reset_password_limiter) |*l| l.deinit();
    if (resend_verification_limiter) |*l| l.deinit();
    if (task_write_limiter) |*l| l.deinit();
    if (task_read_limiter) |*l| l.deinit();
    if (task_search_limiter) |*l| l.deinit();
    if (workspace_invite_limiter) |*l| l.deinit();
    if (password_change_limiter) |*l| l.deinit();

    login_limiter = null;
    login_account_limiter = null;
    signup_limiter = null;
    signup_network_limiter = null;
    forgot_password_limiter = null;
    verify_limiter = null;
    reset_password_limiter = null;
    resend_verification_limiter = null;
    task_write_limiter = null;
    task_read_limiter = null;
    task_search_limiter = null;
    workspace_invite_limiter = null;
    password_change_limiter = null;
}

// ---------- Tests ----------

test "isAllowed permits up to max then blocks, per key" {
    var rl = RateLimiter.init(std.testing.allocator, .{ .max_requests = 3, .window_seconds = 60 });
    defer rl.deinit();

    try std.testing.expect(rl.isAllowed("a"));
    try std.testing.expect(rl.isAllowed("a"));
    try std.testing.expect(rl.isAllowed("a"));
    try std.testing.expect(!rl.isAllowed("a")); // 4th over the limit
    // A different key keeps its own budget.
    try std.testing.expect(rl.isAllowed("b"));
}

test "peek does not consume budget but reflects exhaustion" {
    var rl = RateLimiter.init(std.testing.allocator, .{ .max_requests = 2, .window_seconds = 60 });
    defer rl.deinit();

    // Peeking repeatedly must not use up the budget.
    try std.testing.expect(rl.peek("k"));
    try std.testing.expect(rl.peek("k"));
    try std.testing.expect(rl.peek("k"));

    // Full budget is still available.
    try std.testing.expect(rl.isAllowed("k"));
    try std.testing.expect(rl.isAllowed("k"));
    try std.testing.expect(!rl.isAllowed("k"));

    // Once exhausted, peek reports blocked too.
    try std.testing.expect(!rl.peek("k"));
}

test "new rate-limit keys fail closed at capacity without resetting existing budgets" {
    var rl = RateLimiter.init(std.testing.allocator, .{ .max_requests = 2, .max_keys = 2, .max_key_bytes = 4 });
    defer rl.deinit();
    try std.testing.expect(!rl.isAllowed(""));
    try std.testing.expect(!rl.isAllowed("large"));
    try std.testing.expect(rl.isAllowed("a"));
    try std.testing.expect(rl.isAllowed("b"));
    try std.testing.expect(!rl.isAllowed("c"));
    try std.testing.expect(!rl.peek("c"));
    try std.testing.expectEqual(@as(u32, 0), rl.getRemaining("c"));
    try std.testing.expect(rl.isAllowed("a"));
    try std.testing.expect(!rl.isAllowed("a"));
    try std.testing.expectEqual(@as(u32, 2), rl.map.count());
    rl.map.getPtr("b").?.window_start -= 61;
    rl.cleanup();
    try std.testing.expect(rl.isAllowed("c"));
    try std.testing.expect(!rl.isAllowed("a"));
}

test "rate-limit cleanup frees multiple stack batches without allocations" {
    var rl = RateLimiter.init(std.testing.allocator, .{});
    defer rl.deinit();
    for (0..300) |i| {
        var key: [16]u8 = undefined;
        try std.testing.expect(rl.isAllowed(try std.fmt.bufPrint(&key, "key{d}", .{i})));
    }
    var it = rl.map.valueIterator();
    while (it.next()) |state| state.window_start -= 61;
    rl.cleanup();
    try std.testing.expectEqual(@as(u32, 0), rl.map.count());
}

test "network keys group an IPv6 /64 and keep IPv4 addresses apart" {
    var a: [23]u8 = undefined;
    var b: [23]u8 = undefined;
    const same = networkKey(&a, "2001:db8:1:2::1");
    try std.testing.expectEqualStrings("20010db800010002/64", same);
    try std.testing.expectEqualStrings(same, networkKey(&b, "2001:DB8:1:2:ffff:1:2:3"));
    try std.testing.expect(!std.mem.eql(u8, same, networkKey(&b, "2001:db8:1:3::1")));
    try std.testing.expectEqualStrings("192.0.2.7", networkKey(&b, "192.0.2.7"));
    try std.testing.expectEqualStrings("192.0.2.7", networkKey(&b, "::ffff:192.0.2.7"));
    try std.testing.expectEqualStrings("unknown", networkKey(&b, "unknown"));
}

test "a network cannot probe more than ten signups an hour by changing address" {
    initAll(std.testing.allocator);
    defer deinitAll();
    var key: [23]u8 = undefined;
    for (0..10) |i| {
        var ip: [32]u8 = undefined;
        const address = try std.fmt.bufPrint(&ip, "2001:db8::{x}", .{i + 1});
        try std.testing.expect(signup_network_limiter.?.isAllowed(networkKey(&key, address)));
    }
    try std.testing.expect(!signup_network_limiter.?.isAllowed(networkKey(&key, "2001:db8::ffff")));
    try std.testing.expect(signup_network_limiter.?.isAllowed(networkKey(&key, "2001:db8:0:1::1")));
    try std.testing.expect(signup_network_limiter.?.isAllowed(networkKey(&key, "192.0.2.1")));
}
