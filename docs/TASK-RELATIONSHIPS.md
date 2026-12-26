# Dependencies and milestones

Open **Links** on any task in the list, board or subtask list. Search for tasks
in the selected workspace, add up to 12 direct prerequisites, and save the
change. The panel shows which prerequisites are complete, unavailable or still
pending. Search uses bounded pages and includes subtasks. Only tasks in the
same workspace (or the same owner's unattached legacy space) can be linked.

A **milestone** is a regular task representing a target, with an optional
deadline, independent status and a set of prerequisites. Create one by choosing
Milestone in the task composer's Type field, or mark an existing task as a
milestone in its dependency panel. Open Plan → Milestones for paginated
milestones, ordered by deadline. Each row shows the completion progress of its
direct prerequisites. This is a task-level progress measure, and ordinary
workspace task counts and subtasks retain their existing semantics.

## Completion and lifecycle

- A task can be moved to Done only when every direct prerequisite is active
  and complete. Other task edits, moving to In progress, and removing links
  remain possible when work is blocked. A task completed earlier retains that
  status if a prerequisite is subsequently reopened or deleted. Reopening and
  completing it again checks the current prerequisites.
- Soft deletion keeps dependency references. A trashed prerequisite is shown
  as unavailable and prevents a new completion until it is restored or the link
  is removed. Cycle checks traverse retained trash too, so restoring a task
  cannot introduce a cycle. Permanent account deletion removes inbound links
  to the deleted tasks and advances the affected task versions.
- Recurring milestones carry their milestone marker and estimate into the
  next occurrence. The new occurrence starts without prerequisite links or
  logged time, since the original links refer to the prior instance.
- Guests have the same direct-link and completion rules. Permanent guest
  deletion removes inbound links. The Zig/WASM store validates its graph and
  the snapshot stores links as task-list indexes, remapped when tasks are
  removed or hydrated with new WASM IDs. Browser storage fallback also supports
  dependencies. Old snapshots contain no links or milestones by default.

## API and migration

Migration `022_task_relationships` adds `milestone` and `prerequisite_ids` to
`tasks`. Optional storage fields allow old rows to be edited without a table
rewrite. Missing values read as `false` and `[]`. Apply migrations through the
normal [deployment procedure](DEPLOY.md) before serving with the new binary.

`POST /api/tasks` and conditional `PUT /api/tasks/:id` accept `milestone` and
`prerequisite_ids`, an array of up to 12 distinct task record IDs. Omit a field
to preserve it, or send an empty array to remove all links. The server validates
new links against the current workspace and checks reachability in the task's
existing write transaction, which already serializes workspace mutations.
Existing links may be removed even when targets are unavailable. A graph check
visits at most 2,048 reachable nodes over 32 traversal steps and rejects an
addition when it cannot establish that the graph stays acyclic. Concurrent
inverse links cannot both commit.

`GET /api/tasks/:id/relationships` returns the current task, its ETag and active
same-scope prerequisite details in one read transaction. Missing/trashed links
remain in `task.prerequisite_ids` but have no detail row. Viewers may read and
archived workspaces cannot be modified. The browser retains pending additions,
removals and the milestone marker when reviewing a conflicting version, then
requires an explicit save. Account/workspace changes and detected access loss
clear the panel.

Task reads, search, trash, JSON export and CSV include the new fields. Search
supports `milestones_only: true`, which filters before pagination and returns
`prerequisites_done` for each returned milestone. Progress is computed from
actual direct prerequisite records in the same read transaction, independently
of the page of tasks visible to the client.

## Verification

`RUN_RELATIONSHIPS=1 ./scripts/integration_test.sh` tests the migration, scope,
completion, cycles, concurrent writes, trash, recurrence and account deletion.
Add `RUN_RELATIONSHIPS_UI=1` for the real browser flows covering creation,
dependency selection, planner progress, version review, viewer access and
guest persistence. `RUN_UI=1` includes these checks in the normal browser suite.
