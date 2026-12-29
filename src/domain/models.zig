const std = @import("std");

// ==========================================
// DOMAIN ENTITIES
// ==========================================

pub const User = struct {
    id: []const u8,
    email: []const u8,
    password_hash: []const u8,
    name: []const u8,
    avatar: ?[]const u8 = null,
    /// IANA name. Repeating tasks of a user without one are calculated in UTC.
    timezone: ?[]const u8 = null,
    email_verified: bool = false,
    verification_token: ?[]const u8 = null,
    verification_expires: ?i64 = null,
    reset_token: ?[]const u8 = null,
    reset_expires: ?i64 = null,
};

pub const Task = struct {
    version: i64 = 0,
    deleted_at: ?i64 = null,
    delete_batch: ?[]const u8 = null,
    id: []const u8,
    user_id: []const u8,
    workspace_id: ?[]const u8 = null,
    title: []const u8,
    completed: bool = false,
    created_at: []const u8, // SurrealDB returns datetime as string in JSON
    due_date: ?[]const u8 = null,
    estimate_minutes: i64 = 0,
    tracked_minutes: i64 = 0,
    milestone: bool = false,
    prerequisite_ids: []const []const u8 = &.{},
    priority: []const u8 = "normal",
    reminder_sent: bool = false,
    reminder_attempts: i64 = 0,
    notes: []const u8 = "",
    tags: []const []const u8 = &.{},
    updated_at: ?[]const u8 = null,
    status: []const u8 = "todo",
    recurrence: []const u8 = "none",
    recurrence_anchor: ?[]const u8 = null,
    parent_id: ?[]const u8 = null,
    assignee_id: ?[]const u8 = null,
};

pub const Session = struct {
    token: []const u8,
    user_id: []const u8,
    expires_at: []const u8,
};

// ==========================================
// API REQUEST/RESPONSE MODELS
// ==========================================

// --- Auth ---

pub const LoginRequest = struct {
    email: []const u8,
    password: []const u8,
};

pub const SignupRequest = struct {
    email: []const u8,
    password: []const u8,
    name: ?[]const u8 = null,
};

pub const AuthResponse = struct {
    user: UserProfile,
};

pub const UserProfile = struct {
    id: []const u8,
    email: []const u8,
    name: []const u8,
    email_verified: bool = false,
    timezone: ?[]const u8 = null,
};

pub const UpdateProfileRequest = struct {
    name: []const u8,
    /// Absent keeps the stored zone, an empty string removes it.
    timezone: ?[]const u8 = null,
    // avatar: ?[]const u8 = null, // Not implemented in DB yet fully?
};

pub const ChangePasswordRequest = struct {
    old_password: []const u8,
    new_password: []const u8,
};

// --- Tasks ---

pub const max_task_minutes = 525600;
pub const max_task_prerequisites = 12;

pub const CreateTaskRequest = struct {
    title: []const u8,
    workspace_id: ?[]const u8 = null,
    due_date: ?[]const u8 = null,
    estimate_minutes: ?i64 = null,
    tracked_minutes: ?i64 = null,
    milestone: ?bool = null,
    prerequisite_ids: ?[]const []const u8 = null,
    priority: ?[]const u8 = null,
    notes: ?[]const u8 = null,
    tags: ?[]const []const u8 = null,
    status: ?[]const u8 = null,
    recurrence: ?[]const u8 = null,
    parent_id: ?[]const u8 = null,
    assignee_id: ?[]const u8 = null,
};

pub const TaskResponse = struct {
    version: i64 = 0,
    deleted_at: ?i64 = null,
    delete_batch: ?[]const u8 = null,
    id: []const u8,
    workspace_id: ?[]const u8 = null,
    title: []const u8,
    completed: bool,
    created_at: []const u8,
    due_date: ?[]const u8 = null,
    estimate_minutes: i64 = 0,
    tracked_minutes: i64 = 0,
    milestone: bool = false,
    prerequisite_ids: []const []const u8 = &.{},
    prerequisites_done: ?usize = null,
    priority: []const u8 = "normal",
    reminder_sent: bool = false,
    notes: []const u8 = "",
    tags: []const []const u8 = &.{},
    updated_at: ?[]const u8 = null,
    status: []const u8 = "todo",
    recurrence: []const u8 = "none",
    parent_id: ?[]const u8 = null,
    assignee_id: ?[]const u8 = null,
};

/// Partial task update. Every field is optional; omitting one leaves the
/// stored value untouched. `due_date: ""` clears the date, which is why it is
/// a string rather than a nullable date.
pub const UpdateTaskRequest = struct {
    title: ?[]const u8 = null,
    priority: ?[]const u8 = null,
    notes: ?[]const u8 = null,
    completed: ?bool = null,
    tags: ?[]const []const u8 = null,
    due_date: ?[]const u8 = null,
    estimate_minutes: ?i64 = null,
    tracked_minutes: ?i64 = null,
    milestone: ?bool = null,
    prerequisite_ids: ?[]const []const u8 = null,
    status: ?[]const u8 = null,
    recurrence: ?[]const u8 = null,
    /// Empty string clears the assignment, matching due_date's convention.
    assignee_id: ?[]const u8 = null,
};

pub const TaskPrerequisite = struct {
    id: []const u8,
    title: []const u8,
    completed: bool,
    milestone: bool = false,
};

pub const TaskRelationships = struct {
    task: Task,
    prerequisites: []const TaskPrerequisite,
};

pub const Workspace = struct {
    id: []const u8,
    name: []const u8,
    owner_id: []const u8,
    created_at: []const u8,
    archived: bool = false,
    archive_version: i64 = 0,
};

pub const WorkspaceMembership = struct {
    id: []const u8,
    workspace_id: []const u8,
    user_id: []const u8,
    role: []const u8,
    created_at: []const u8,
};

pub const WorkspaceInvite = struct {
    id: []const u8,
    workspace_id: []const u8,
    email: []const u8,
    role: []const u8,
    token: []const u8,
    invited_by: []const u8,
    expires_at: i64,
    accepted_at: ?i64 = null,
    created_at: []const u8,
};

pub const WorkspaceResponse = struct {
    id: []const u8,
    name: []const u8,
    role: []const u8,
    created_at: []const u8,
    archived: bool = false,
    archive_version: i64 = 0,
};

pub const ArchiveWorkspaceRequest = struct {
    archived: bool,
    expected_version: i64,
};

pub const SavedView = struct {
    id: []const u8,
    name: []const u8,
    search: []const u8,
    filter: []const u8,
    tagFilter: ?[]const u8,
    sort: []const u8,
    view: []const u8,
};

pub const SavedViewSet = struct {
    membership_id: []const u8,
    version: i64,
    items: []const SavedView,
};

pub const SaveViewsRequest = struct {
    expected_membership: []const u8,
    expected_version: i64,
    items: []const SavedView,
};

pub const ExportSavedViews = struct {
    workspace_id: []const u8,
    version: i64,
    items: []const SavedView,
};

pub const CreateWorkspaceRequest = struct {
    name: []const u8,
};

pub const RenameWorkspaceRequest = struct {
    name: []const u8,
    expected_name: []const u8,
};

pub const TransferWorkspaceRequest = struct {
    user_id: []const u8,
    password: []const u8,
};

// Deliberately excludes email, membership IDs, timestamps and account secrets.
pub const DirectoryMember = struct {
    user_id: []const u8,
    name: []const u8,
    role: []const u8,
};

pub const WorkspaceMemberResponse = struct {
    id: []const u8,
    user_id: []const u8,
    email: []const u8,
    name: []const u8,
    role: []const u8,
    created_at: []const u8,
};

pub const CreateWorkspaceInviteRequest = struct {
    email: []const u8,
    role: []const u8,
};

pub const ChangeMemberRoleRequest = struct {
    user_id: []const u8,
    role: []const u8,
};

pub const RemoveMemberRequest = struct {
    user_id: []const u8,
};

pub const RevokeInviteRequest = struct {
    invite_id: []const u8,
};

pub const PendingInviteResponse = struct {
    id: []const u8,
    email: []const u8,
    role: []const u8,
    expires_at: i64,
    created_at: []const u8,
};

pub const AcceptWorkspaceInviteRequest = struct {
    token: []const u8,
};

pub const WorkspaceInviteResponse = struct {
    id: []const u8,
    workspace_id: []const u8,
    email: []const u8,
    role: []const u8,
    expires_at: i64,
    accepted_at: ?i64 = null,
    created_at: []const u8,
};

pub const ActivityEvent = struct {
    id: []const u8,
    user_id: []const u8,
    action: []const u8,
    entity_type: []const u8,
    entity_id: []const u8 = "",
    created_at: []const u8,
};

pub const ActivityResponse = struct {
    id: []const u8,
    action: []const u8,
    entity_type: []const u8,
    entity_id: []const u8 = "",
    created_at: []const u8,
};

// --- Account & data ---

pub const SessionResponse = struct {
    id: []const u8,
    created_at: []const u8,
    expires_at: []const u8,
    /// True for the session making the request, so the UI can label it and
    /// refuse to offer "revoke" for the device you are holding.
    current: bool = false,
};

pub const DeleteAccountRequest = struct {
    password: []const u8,
};

pub const ExportTask = struct {
    version: i64 = 0,
    deleted_at: ?i64 = null,
    delete_batch: ?[]const u8 = null,
    status: []const u8 = "todo",
    recurrence: []const u8 = "none",
    parent_id: ?[]const u8 = null,
    assignee_id: ?[]const u8 = null,
    id: []const u8,
    title: []const u8,
    notes: []const u8 = "",
    tags: []const []const u8 = &.{},
    completed: bool = false,
    priority: []const u8 = "normal",
    due_date: ?[]const u8 = null,
    estimate_minutes: i64 = 0,
    tracked_minutes: i64 = 0,
    milestone: bool = false,
    prerequisite_ids: []const []const u8 = &.{},
    created_at: []const u8,
    updated_at: ?[]const u8 = null,
    workspace_id: ?[]const u8 = null,
};

pub const MailDelivery = struct {
    id: []const u8,
    kind: []const u8,
    reference_id: []const u8,
    status: []const u8,
    attempts: u32,
    created_at: i64,
    last_error: []const u8,
};

pub const ExportDocument = struct {
    exported_at: i64,
    account: UserProfile,
    tasks: []const ExportTask,
    workspaces: []const WorkspaceResponse,
    activity: []const ActivityResponse,
    email_deliveries: []const MailDelivery = &.{},
    saved_views: []const ExportSavedViews = &.{},
    task_templates: TaskTemplateCollection = .{},
    getting_started: GettingStartedPreferences = .{},
    comments: []const TaskComment = &.{},
    notifications: []const ExportNotification = &.{},
    notification_preferences: NotificationPreferences = .{},
};

pub const TaskTemplate = struct {
    id: []const u8,
    name: []const u8,
    title: []const u8,
    notes: []const u8 = "",
    tags: []const []const u8 = &.{},
    priority: []const u8 = "normal",
    due_preset: []const u8 = "none",
};
pub const TaskTemplateCollection = struct { version: i64 = 0, items: []const TaskTemplate = &.{} };
pub const SaveTaskTemplates = struct { items: []const TaskTemplate };
pub const GettingStartedPreferences = struct { hidden: bool = false, version: i64 = 0 };

pub const Mention = struct { user_id: []const u8, name: []const u8 };
pub const NotificationPreferences = struct { mentions: bool = true, version: i64 = 0 };
pub const ExportNotification = struct {
    id: []const u8,
    task_id: []const u8,
    workspace_id: []const u8,
    comment_id: []const u8,
    seq: i64,
    version: i64,
    read: bool,
    dismissed: bool,
    created_at: []const u8,
};
pub const MentionNotification = struct {
    id: []const u8,
    task_id: []const u8,
    workspace_id: []const u8,
    comment_id: []const u8,
    task_title: []const u8,
    workspace_name: []const u8,
    author_name: []const u8,
    seq: i64,
    version: i64,
    read: bool,
    created_at: []const u8,
};
pub const NotificationPage = struct { items: []MentionNotification, unread: i64, total: i64, through_seq: i64 };

pub const TaskComment = struct {
    id: []const u8,
    task_id: []const u8,
    workspace_id: []const u8,
    author_id: []const u8,
    author_name: []const u8 = "Former teammate",
    body: []const u8,
    mentions: []const Mention = &.{},
    mention_slots: i64 = 0,
    seq: i64,
    version: i64,
    created_at: []const u8,
    updated_at: ?[]const u8 = null,
    deleted_at: ?[]const u8 = null,
    can_edit: bool = false,
    can_delete: bool = false,
};

pub const CommentThread = struct {
    task_id: []const u8,
    membership_id: []const u8,
    role: []const u8,
    archived: bool,
    retained: i64,
    items: []TaskComment,
};

pub const CreateCommentRequest = struct { client_id: []const u8, membership_id: []const u8, body: []const u8, mentions: []const []const u8 = &.{} };
pub const ChangeCommentRequest = struct { membership_id: []const u8, body: ?[]const u8 = null, mentions: ?[]const []const u8 = null };

// --- Common ---

pub const ErrorResponse = struct {
    error_message: []const u8,

    // Custom JSON serialization to map "error_message" to "error" key
    // or we just use "error" as field name, but "error" is a keyword in Zig.
    // We can use @"" syntax or just use a different name and rely on custom stringify if needed.
    // For simplicity, let's use a wrapper or just `error_msg` and hope we can customize key.
    // std.json doesn't support custom keys easily without custom stringify.
    // Let's use `err` or just build a struct with `error` field using @"" syntax.
};

pub const ApiError = struct {
    @"error": []const u8,
};

pub const SuccessResponse = struct {
    status: []const u8 = "success",
};

pub const HealthResponse = struct {
    status: []const u8,
};

pub const ReadyResponse = struct {
    status: []const u8,
    database: []const u8,
    config_loaded: bool,
};

// ==========================================
// DB RESPONSE MODELS
// ==========================================

pub fn SurrealResponse(comptime T: type) type {
    return struct {
        time: []const u8,
        status: []const u8,
        result: []T,
    };
}
