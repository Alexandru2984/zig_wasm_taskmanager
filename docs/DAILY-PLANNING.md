# Quick scheduling and reliable task drafts

The composer now accepts notes alongside title, priority, tags and due date.
It keeps the draft after a failed creation and disables its controls while a
submission is pending. A confirmed POST clears the submitted fields. A failed
list refresh does not undo a confirmed creation; the list keeps its retry UI.
Writes are never retried automatically. After a network failure, refresh and
check whether the task was created before explicitly submitting again.

Switching workspace asks before discarding a new task draft or edited task.
Logout/account changes clear private composer text. A late response from the
previous account/workspace cannot clear a newer draft. Drafts live in memory;
they are not an offline synchronization queue or a persisted draft archive.

## Date presets

The composer and inline editor both offer:

| Button | Device-local date and time |
| --- | --- |
| Today | Today at 23:59; refused if that minute has already passed |
| Tomorrow | The following calendar day at 09:00 |
| Next Monday | The next Monday at 09:00, including next week if today is Monday |
| No date | Clear the date field; the editor sends the existing empty-string clear contract |

Presets only change the form; they do not save until Add/Save is submitted.
Dates use calendar arithmetic in the device timezone, then the existing UTC
API conversion. They do not add a fixed 24-hour interval across DST changes.
The account time zone and the recurrence rules came later: see [TIME-ZONES.md](TIME-ZONES.md).

The controls wrap on narrow screens, retain keyboard/native input access and
have 44px minimum touch heights. Composer labels are at least 14px.

## Guest data limits

Guest WASM fields now fit the API's text limits: 500 UTF-8 bytes for title,
5,000 for notes and space for all 12 supported tags. Client-side validation
rejects oversized text before insertion or editing, including Unicode input.
The task scan reads the WASM array through pointers, avoiding a full array
copy onto its stack. A full 200-task WASM store refuses creation instead of
reporting success and clearing the draft.

The existing localStorage snapshot format is unchanged. Snapshot persistence
errors and synchronization remain follow-up work; guest data is not a backup.

## Verification and recovery

`node scripts/date_presets_test.mjs` passes 36 assertions covering UTC,
Europe/Bucharest, America/New_York and Pacific/Auckland, year/week boundaries,
23/25-hour days, invalid inputs and late-night Today behavior. The expanded
browser suite exercises real guest WASM and authenticated API writes, rejected
and delayed POSTs, duplicate submission, logout races, inline editing and
320/390/768/1440px in light/dark themes. Results are recorded in the audit.

There is no database migration or API contract change. Publish the executable,
JS/CSS/HTML and rebuilt WASM as one matched release with stamped URLs.

**Do not roll back guest clients to the older, smaller WASM fields:** a guest
may have created a longer note/title after this release. An older module can
truncate it when loading/saving. Prefer a forward fix. Backend-only recovery
can retain these public assets with the preceding backend and its matching
library, since the task API contract is unchanged. Keep that recovery release
separate from immutable originals; do not restore a stale production database.
