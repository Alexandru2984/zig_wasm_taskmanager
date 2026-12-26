# Task effort

Enter an optional estimate when creating a task, or open **Time** on an existing
task in the list, board or subtask list. The time panel shows the estimate,
logged time and the remaining or exceeded estimate for that task. The agenda
also shows the effort summary when one is available.

- **Log more time** adds whole minutes to the current total. **Correct total**
  replaces the total, including setting it to zero. Set the estimate to zero
  to remove it. The preview shows the total before saving.
- Start and pause the stopwatch to measure work in the open panel. **Use
  elapsed** rounds the elapsed duration up to a whole minute and adds it to
  the draft. Save time to persist the draft. Reset discards the stopwatch
  duration. The stopwatch is local to the open panel. Closing or reloading it
  discards unsaved duration after the existing draft confirmation.
- Each task, including each subtask, keeps independent totals. An estimate is
  copied to the next recurring occurrence. The new occurrence starts with zero
  logged time. Completed tasks can still be corrected by writable members.
- Viewers and archived workspaces can read the stored totals. Sign-in, logout,
  workspace changes and loss of access clear the panel and stop its stopwatch.

The tracking model stores a cumulative task total shared by workspace members.
Individual session history, per-member timesheets and reporting by work date
are separate product features.

## Persistence and API

Migration `021_task_effort` adds `estimate_minutes` and `tracked_minutes` to
`tasks`. Each is an integer from 0 to 525,600 minutes, defaulting to zero.
Existing records with absent fields read as zero and remain writable without a
table-wide backfill. The database permits absent fields for that compatibility
case. Follow the established
[deployment migration procedure](DEPLOY.md) before starting a serving binary
with `DB_AUTO_MIGRATE=0`.

Both fields are returned by task reads, scoped pages, search, trash and account
export, and included in workspace CSV exports. They can be supplied on task
creation or on the existing conditional `PUT /api/tasks/:id`. Omitted fields
leave the stored value unchanged. The caller uses the task's current `If-Match`
version when adding time by writing the calculated absolute total. Server-side
membership, archived-workspace enforcement and the existing transactional task
version fence apply to effort changes as they do to other task fields.

In the browser, a stale version keeps the unsaved duration and requires an
explicit review of the current task before recalculating the total. If a save
response is missing or uncertain, the draft retains the proposed absolute total
for review, so retrying the same addition cannot silently count it twice.
Unauthorised reads and writes clear the panel.

Guest tasks store both fields in the existing Zig/WASM task store and its
localStorage snapshot. Old snapshots default to zero. The normal guest task
edit and calendar reschedule paths preserve effort. The panel reports if its
WASM update succeeded only for the current browser session because localStorage
could not be written. The existing browser-local guest storage model applies.

## Verification

`RUN_EFFORT=1 ./scripts/integration_test.sh` tests the real schema upgrade on
an existing task, validation, reads, exports, conditional writes, concurrent
changes, authorization, recurrence and trash. Add `RUN_EFFORT_UI=1` to exercise
manual logging and correction, conflict review, a lost response, subtask
stopwatch, board labels, workspace access and mobile guest persistence in a real
browser. `RUN_UI=1` also runs these checks in the normal browser suite.
