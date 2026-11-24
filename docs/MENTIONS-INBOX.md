# Mentions and private inbox — P7b

Baseline: `4e0fdc4`. Add explicit teammate mentions to task discussions, an
in-app inbox and a versioned global mention preference. No emails or new vendors.

## Contract and abuse bounds

- Select current teammates explicitly; plain @text alone does not send alerts.
  At most five distinct recipients over a comment's lifetime, excluding self.
  Mention labels are snapshots. Only first-time recipients can be notified;
  removing/re-adding, editing or retrying a comment never sends another alert.
- Older clients may omit mentions on PUT and retain the current selection.
  A creation retry identifies the original body and canonical recipient set.
- Delivery, recipient preference, membership, workspace state and comment write
  share database transactions/fences. Disabled preferences affect future alerts.
- Inbox stores references/read state, never private message/title snapshots.
  Every read and mutation rechecks recipient and original current membership,
  task visibility and current comment mentions. Revocation/rejoin cannot revive
  alerts. Removed mentions/comments cancel alerts; trash hides them until restore.
- Retain at most 500 alerts per account, including dismissed alerts. Return at
  most 25 per page. No automatic polling or mutation retries. Read-all uses the
  loaded sequence cutoff so later alerts stay unread. Per-item and preference
  writes use exact revisions.
- Account export includes preferences/inbox. Deletion removes notifications for
  removed users/comments/tasks/workspaces and erases mention references from
  surviving comments. Member removal strips current mentions with a revision
  bump. No private payloads/drafts in persistent browser storage.

## Risk review

Top risks: disclosure after revocation, forged recipients and notification spam.
Mitigations above are release gates, tested with isolated accounts/database.
Process compromise still exposes runtime secrets and application data. User
count, financial impact/ALE, alert routing and actual MTTD remain unverified;
this batch makes no compliance claim. Existing incident runbook applies; rehearse
revocation, lost responses and release recovery. No new processor is introduced;
local backups remain as specified in the existing plan, off-host work deferred.

## Delivery

1. Schema/API/lifecycle and negative/concurrency tests; commit after verification.
2. Accessible mobile mention picker/inbox, explicit conflict/retry states and
   private-data cleanup; browser verification, then commit.
3. Regression checks, fresh protected backup, restored-copy double migration,
   restricted immutable canary and production verification; record evidence.

Schema family 019 must refuse older portable families before mutation. After
mentions or inbox rows exist, only a 019-aware backend supports complete cleanup/export.
A recovery frontend may use the preceding UI with the new backend; it is not a
backend downgrade or an API kill switch. Never overwrite later production data
with a pre-migration export during recovery.

Array operations follow the official [SurrealQL array reference](https://surrealdb.com/docs/reference/query-language/functions/database-functions/array).

Execution evidence is appended only after checks have run.

## API verification

67 unit checks, 37 smoke checks, 22 dedicated mention/inbox API scenarios and
all 23 existing discussion API scenarios pass against isolated SurrealDB 3.2.4
with a database-scoped EDITOR serving process. Coverage includes invalid and
foreign recipients, canonical replay, lifetime fanout, read/dismiss revisions,
preference races, cutoff read-all, trash/archive, revocation/rejoin, forged
references, retention/keysets, transaction rollback and account cleanup races.
Export retains personal read/dismiss state and references without dereferencing
private titles/messages after access is lost. Preference GET performs no write.

The existing account-deletion race fixture keeps the competing insert delayed
longer to cover the enlarged cleanup scan while preserving its requirement that
revocation wins and the delayed insertion fails. Portable start/upgrade/rollback
refuse all four prior families before mutation (12 checks).

## Browser verification

All 14 dedicated mention/inbox scenarios and all 17 existing discussion browser
scenarios pass against the real isolated API. Explicit member selection, literal
labels, read/unread/dismiss, lost responses, stale preferences, read-all cutoff,
remote-workspace opening, archive scoping, revocation/rejoin, malformed success,
logout and delayed responses are covered. Drafts remain in memory only.

At 320/390/768/1440px in both themes, checks compare actual document and dialog
scroll widths to their client widths, including an unread header badge. The
header badge no longer expands navigation; the wordmark yields on narrow
screens. The comment form and dialog shrink correctly, and inbox controls wrap.
These are Chromium/touch emulation results, not physical-device acceptance.

Opening an alert performs a fresh authorized task read and opens that workspace's
discussion without altering the main workspace. It does not mark the alert read
implicitly; read state has explicit controls. A remote archive response cannot
mark the current main workspace archived. New updates require Refresh; no polling
or external delivery service is introduced.

## Regression and migration rehearsal — 2026-11-24

The broad isolated ReleaseSafe run passed main view 16, team 21, ownership 25,
saved views 31, archive 23, security 38, capacity/static boundary 11, trash 15,
pagination 16, task versions 18, search 19, general browser 91, quotas 17 and
email outbox 20. New mention/inbox and discussion browser suites were rerun after
the mobile layout fixes. CI now enables the dedicated API and browser suites;
its YAML parses locally. No remote run or push is claimed.

A fresh 38,036-byte export is retained at
`/var/backups/taskmanager/20261124-mentions-promotion/pre-deploy.surql`
(root:root 0600, parent 0700). It was restored into an authenticated temporary
loopback database. The restore helper matched account/task/session counts.
Running migration 019 twice preserved all 11 existing data tables, added exactly
one migration marker and created an empty inbox table with three indexes.
The temporary database was stopped and removed; production was unchanged by
this rehearsal. An earlier 2026-11-23 rehearsal also passed.

Rehearsed ReleaseSafe executable SHA256:
`86208c9d8f6d83b5a3983d51efae66ef1584cadd6ef0b3a6704e2198b6f61b35`.
Guest WASM remains `415841ca46f4384c9254fc5fc9ea7c1ee54ac87e6d9cbde3feeeb9d790a12de9`.

## Production promotion — 2026-11-24

At 11:03:44 UTC, `/opt/taskmanager/current` was atomically switched to
`/opt/taskmanager/releases/20261124-6587191` and the service restarted.
The exact rehearsed ReleaseSafe executable is active. Files are root-owned and
immutable to the service account; `.env` remains a symlink to the private runtime
configuration. Administrative credentials are absent from release files/arguments.

A second fresh 38,036-byte export (`pre-migration.surql`) and private migration
log are retained beside the rehearsal export (root:root 0600). Migration 019
completed before promotion. The database-scoped runtime authenticated successfully
and was denied root administration.

Restricted candidate/recovery canaries passed readiness, unauthenticated API
refusal/no-store, security headers and exact asset checks. Within each service
mount namespace, the runtime identity could read its runtime config but could
not read the administrator config/Docker socket or write the executable.
Read-only guest Chromium checks passed for both; no production account mutation
or SMTP test was performed. Both canaries are stopped and all batch test ports
are free.

Local production and public HTTPS checks passed: readiness, four private routes
returning 401/no-store, CSP/HSTS/nosniff/frame-denial headers, seven exact stamped
JS/CSS assets and the retained guest WASM. `taskmanager.service` runs as
`taskmanager`, is active, and reports zero automatic restarts. Public edge checks
used curl/browser user agents; Cloudflare configuration was not changed.

The retained recovery path is
`/opt/taskmanager/releases/20261124-6587191-recovery`: the same 019-aware backend
with the previous public frontend. This is UI recovery only; cached clients can
still call the new API. Use a 019-aware fix-forward backend after mention/inbox
data exists. Never restore a pre-migration export over later production writes.
