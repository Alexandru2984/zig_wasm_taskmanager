# Repeating tasks and time zones

A due date is a moment in UTC. Browsers show it in the zone of the device, and
reminders compare moments, so neither depends on this setting.

The next date of a repeating task needs a calendar, and so a time zone:

- A user can choose an IANA zone in the profile. The form offers the zone of the
  device but never saves it without the user.
- Without a zone the calculation is in UTC, as it always was. A daily task at 09:00
  in Bucharest then moves by an hour when the clocks change.
- The zone of the person who **created** the task counts, whoever completes it. In a
  shared workspace everyone gets the same date. The next task has the same creator.
- A new zone applies from the next completion. Existing due dates do not move.

With a zone, the next task has the same local time and the same day of the month:

| Case | Result |
| --- | --- |
| The time does not exist that day (03:30 when the clocks go from 03:00 to 04:00) | One hour later on that day, the usual time again after it |
| The time occurs twice (03:30 when the clocks go back) | The first one |
| The month is too short (the 31st, or 29 February) | The last day of the month, the usual day again after it |
| The task is completed late | The first occurrence that is still ahead; missed ones are not created |
| The due date was changed by hand | The new date is the start of the calculation |

`tasks.recurrence_anchor` (for example `31T09:00 Europe/Bucharest`) keeps the usual day
and time while one occurrence is somewhere else. It is ignored as soon as it does not lead
to the current due date or the user has another zone. Without a zone nothing is stored, and
a task that moved from the 31st to the 28th stays on the 28th, as before.

A task creates its successor once: `recurrence_spawned` and the version of the task are
checked in the same transaction.

The zone data comes from `/usr/share/zoneinfo` (package `tzdata`). If the file of a stored
zone cannot be read, completing the task returns 503 and changes nothing.

Migration `023_time_zones` adds two optional fields, `users.timezone` and
`tasks.recurrence_anchor`, and rewrites no rows. The previous release runs on this schema:
it ignores both fields and repeats in UTC.
