# Planning

Open **Plan** next to List and Board to work with task deadlines. The planner
keeps its own period, status filter and page independently of the main view.

- **Month** shows a Monday-first calendar and a selected-day agenda. Adjacent
  days are included in the displayed calendar range. Open a day to inspect its
  own paginated results.
- **Week** shows the seven days of a Monday-first week. **Day** shows one day.
  Navigate between periods, jump to a date or return to today.
- **Unscheduled** shows tasks without a due date. Use Reschedule to place them
  on the calendar.
- Drag a task onto a date in the calendar or agenda to preserve its local
  hour and minute, or choose Reschedule to enter a date and time using a
  keyboard or touch device. Remove date returns a task to Unscheduled.
- Open task reveals the existing task, including a subtask, in the main view.

Planning uses the selected workspace, includes accessible subtasks, and has
its own all/active/completed status filter. The planner reads **one page of up
to 50 tasks**. The status shows when more pages exist; cells and agendas only
describe the returned page. A blank date on a partial page is not evidence
that the date has no tasks. Previous/Next page continue the same server
search; changes during browsing can move tasks between pages, and Refresh
starts a fresh traversal. The browser caps navigation at 200
pages as in the main view. Use a day or shorter period for large workspaces.

## Data and date semantics

The guest planner uses the existing bounded Zig/WASM task store and its
localStorage mirror. Signed-in reads reuse `POST /api/tasks/search` with the
workspace ID, status, a local-day UTC interval (`due_from` inclusive,
`due_before` exclusive), `due: range` and `sort: due_asc`. Unscheduled uses
`due: none`. The existing finder enforces current membership, excludes trash,
and includes the user's own unattached legacy tasks; cursor bindings, query
limits and authorization are unchanged. Calendar navigation uses calendar
arithmetic in the device's timezone, including 23- and 25-hour days. A
nonexistent local deadline during a DST transition is rejected before saving.

Signed-in deadline changes use the existing conditional task `PUT` with
`If-Match` from the returned record. Server rules for assignment, recurrence,
reminders, task versioning and workspace permissions remain authoritative.
Only the due date is sent. A conflict or uncertain request keeps the proposed
date and requires reviewing the current version before trying again. A
successful write refreshes planning and the main task view. Ordinary read
failures clear the planning page and offer Refresh. Losing workspace access,
switching accounts or workspaces, or closing the planner aborts and fences
pending reads and clears private planning data.

Viewers and archived workspaces can open the planner in read-only mode.
Guest writes preserve the existing task metadata in the WASM store. No new
database schema, runtime dependency or configuration is required.

## Verification

`node scripts/date_presets_test.mjs` covers month/week/day ranges, date shifts,
local deadlines and DST transitions. `RUN_PLANNER_UI=1
./scripts/integration_test.sh` runs the browser tests against the isolated
application and SurrealDB, including signed-in pages, guest rescheduling,
drag-and-drop, stale versions, workspace revocation and mobile layout. The
same suite runs with `RUN_UI=1`.

[Task effort](TASK-EFFORT.md) adds estimates and cumulative logged time, visible
in the agenda. [Dependencies and milestones](TASK-RELATIONSHIPS.md) adds a
milestone view ordered by deadline, with current prerequisite progress and a
link to the relationship editor. Milestones also appear in the calendar and
other agenda views.
