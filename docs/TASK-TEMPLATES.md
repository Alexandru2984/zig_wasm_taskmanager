# Personal task templates and getting started — P7c

Baseline: `9db8cdf`. Ship six built-in starters, a private reusable template
library and dismissible getting-started actions. Choosing a template only fills
the current composer; review and Add remain explicit. No synthetic tasks,
workspaces, invitations or emails are created automatically.

## Contract

- Starters are available to guests and signed-in users. Personal templates sync
  only to their owning account, across workspaces, including read-only spaces.
  Only writable workspaces/guest mode can apply them to the task composer.
- Store at most 20 templates in one versioned collection, at most 48 KiB when
  encoded as JSON. Fields: opaque ID, name, title, notes, tags, priority and a
  relative due preset (none/today/tomorrow/next Monday). No task IDs, assignments,
  comments, membership IDs, absolute dates or workspace references are copied.
- Existing task text limits also apply to templates. Names/IDs/tags/enums are
  bounded; all values use escaped database binds and plaintext DOM rendering.
- Collection PUT uses exact If-Match; concurrent edits and ambiguous outcomes
  require Refresh/review. No automatic write replay. Deletes remove entries
  from the collection and free capacity without retaining private tombstones.
- Getting-started visibility is a separate account preference with its own
  revision. Guest dismissal lasts for the visit. It never rewrites templates.
- Closing a dirty editor/replacing a composer/switching workspace asks before
  discarding drafts. Logout/account changes clear private payloads and fence
  late reads/writes. No template drafts or account template cache in browser
  persistent storage. Account export includes library and preference; account
  deletion removes them transactionally under the actor fence.

## Security and delivery

Main risks: cross-account disclosure, stale replacements and resource/draft
abuse. Exercise owner isolation, actor deletion races, transaction rollback,
byte/JSON budgets, stale ETags, lost responses, mobile/keyboard and late logout
responses using disposable fixtures. The existing incident runbook applies.
No vendors are added; financial blast radius and detection/MTTD remain unknown.
The existing local-backup/off-host deferral and production isolation rules hold.

Commit verified stages with the existing Git identity, no extra attribution:
API/schema/lifecycle, library/onboarding UI, CI/regression/recovery evidence.
Take a fresh protected export, rehearse migration 020 twice on a restored copy,
then use a restricted immutable canary before production promotion.

Schema family 020 is required after templates exist: older backends lack their
export/deletion hooks. Prefer a 020-aware forward fix; a previous frontend with
the new backend is UI recovery only. Never restore an old export over new writes.

Execution evidence is appended only after verification.

## API verification

70 unit tests, 37 smoke checks and 14 dedicated template/preference scenarios
pass with an isolated SurrealDB 3.2.4 and database EDITOR serving identity.
Coverage includes owner isolation/forged metadata, exact ETags, parallel first
writes, literal Unicode/query-shaped text, unique IDs/tags, encoded JSON budget,
capacity reuse after deletion, independent onboarding revisions, read-only roles,
membership removal, storage rollback, export and account-deletion races.

Personal template tags are trimmed, unique and comma-free so the composer can
round-trip them without changing labels. Relative presets are calculated when
used; no stale absolute date or assignment is copied from a task draft.

## Browser verification

All 14 dedicated browser scenarios pass against the real isolated API: six
starters with no automatic task creation, explicit composer review/Add, private
plaintext/Unicode storage, capture without absolute dates, dirty-draft prompts,
stale revisions, deleted-template recovery, committed lost responses, malformed
success, viewer permissions, independent tips visibility, workspace changes,
late logout responses and guest-only behavior without uploads.

A refreshed library that changed while a template was being edited requires an
explicit review choice even if no save was attempted. Keeping a removed entry's
draft creates a new entry only after Save. The current library remains the base
for the next conditional replacement. No automatic merge or retry is performed.

Document/dialog client-vs-scroll widths pass at 320/390/768/1440 px in light and
dark, with 44px actions. These are Chromium/touch-emulation checks; physical-device
acceptance is not claimed. Tips can be shown for the current visit or explicitly
kept visible across devices. Their revision does not replace the task library.
