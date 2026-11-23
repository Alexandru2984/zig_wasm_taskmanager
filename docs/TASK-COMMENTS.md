# Task discussions — P7a

Baseline: `d746946`. Deliver a bounded task discussion with plaintext comments,
safe retries, conditional edits/deletion and an accessible mobile dialog.
Mentions, attachments and notifications remain later batches; this batch sends
no new emails and introduces no external data provider.

## Contract

- Workspace tasks and subtasks support comments. Guest/legacy tasks do not.
  All current members may read; owner/admin/member may create. Only the author
  may edit; author or owner/admin may remove. Archived workspaces are read-only.
  Trashed task discussions are unavailable until the task is restored.
- Comments contain 1–2,000 UTF-8 bytes of nonblank, valid text. No executable
  HTML, Markdown rendering, profile emails or credential fields are returned.
  The author label is captured when posting; later profile changes do not
  disclose a former member's current display name through older comments.
- New comments carry an opaque client-generated ID plus the current membership
  record ID. Retrying the same submission reconciles that ID, never duplicates
  it; changing task/author/body or replaying an old membership is rejected.
- PUT/DELETE require a strong If-Match revision. Stale writes return 412;
  missing preconditions return 428. No write is replayed automatically.
- Read pages contain at most 25 comments, ordered by a per-task sequence.
  Cursors are positions, not credentials; every page checks current membership.
  Pagination is not a cross-request database snapshot.
- Retained limits: 100 comments per task and 5,000 per workspace, including
  removed comments and comments on trashed tasks. Deletion clears body/hash
  and retains an identity tombstone, preventing a delayed POST from resurrecting
  it. No automatic purge is introduced.
- Account export includes comments on accessible tasks, including retained
  trash. Account deletion removes authored comments and comments on permanently
  removed tasks/owned workspaces. Removing a member retains team discussion;
  that former member immediately loses access.

## Security review

Most likely threats: cross-workspace disclosure, stale-authority writes and
resource/notification abuse. Writes must share actor/workspace serialization
fences with membership changes, archive, task trash/restore and account
deletion. Quota checks run in the same transaction as insertion. A unique
task/sequence index and fixed comment IDs enforce identity at storage level.
Read/modify paths accept only typed task/comment record IDs.

Worst-case process compromise still exposes the application database and
runtime-readable secrets. User count, financial loss, alert delivery and real
MTTD are not established. The existing incident runbook applies; rehearse
revocation, ambiguous create, mistaken deletion and rollback before promotion.
No new vendor or compliance claim is introduced. External backup remains
deferred under the existing product plan.

## Acceptance and delivery

1. API/schema/account lifecycle with a disposable DB and negative/concurrency
   tests; separate commit after verification.
2. Dialog on list/board/subtask cards; draft/conflict/reconciliation states,
   keyboard/mobile, no private drafts in persistent browser storage; commit.
3. Full regression suite, protected fresh export and restored-copy migration
   rehearsal; immutable release, restricted canary, production verification.

Migration `018_task_comments` adds one table and a task sequence field. Schema
family 018 must refuse older portable installation families before mutation.
Once comments exist, a pre-018 backend is unsafe: its account deletion/export
does not know these records. Prefer an 018-aware forward fix; never restore an
older database over later writes. Preserve the larger guest WASM fields from
the preceding release in any recovery frontend.

Results and release evidence are appended only after execution.

## API and migration verification

66 unit tests, 37 smoke checks and 23 discussion API scenarios pass on temporary
SurrealDB 3.2.4 with a database EDITOR serving process. Coverage includes role
isolation, exact revisions, identity retries/concurrent duplicates, membership
rejoin, Unicode/injection-shaped text, 25-row keysets, task/workspace quotas,
storage failures and revocation/archive/trash/account-deletion races.

An account-cleanup regression caught a retained foreign-authored comment on a
removed task. Cleanup now selects all affected comment IDs and deletes that
explicit set inside the same transaction. Both rollback and the successful
cleanup path are covered; other authors' surviving child tasks retain their
own discussion. Author labels are snapshots rather than profile dereferences.

Nine portable-family refusal checks confirm that start/upgrade/rollback on
015/016/017 state fail before a lock, state rewrite or deployment change.
The full portable image/fresh-host workflow is not repeated in this VPS batch.

A fresh protected local export is retained at
`/var/backups/taskmanager/20261123-comments-promotion/pre-deploy.surql`
(36,063 bytes, root:root 0600 in a 0700 directory). It was restored into a new
authenticated loopback database. The normal restore helper verified original
account/task/session counts. Running 018 twice preserved all 10 prior data
tables (apart from the expected new task field), added exactly its migration
marker, and left an empty comment table with all three indexes. Only the
temporary database was removed. No live comment/schema write is implied by
this rehearsal; production promotion is recorded separately below.

Transaction reference:
[SurrealDB transactions](https://surrealdb.com/docs/learn/querying/concepts-and-guides/transactions).

## Browser behavior

The discussion button is present for signed-in workspace task cards in list,
Kanban and loaded subtasks, including viewers and archived spaces. The dialog
uses one 25-row page, native text fields, focus trapping/Escape and explicit
Refresh; it does not pretend to provide live push updates. Posting walks at
most four bounded pages to show the newest retained comment.

Pending writes disable controls. A failed/ambiguous write keeps the draft and
locks another mutation until an explicit refresh reads the original identity.
A committed but timed-out POST is acknowledged by GET without another POST.
Conflicting edits show the current text and require a choice, followed by Save;
neither choice saves automatically. A removed comment can only become a new
post after the user explicitly keeps its draft as a new comment and submits it.

Drafts are held in memory, never localStorage/sessionStorage. Closing a dirty
discussion or switching workspace asks before discarding text. Logout/account
changes force private cleanup; delayed reads/writes cannot repopulate another
workspace/account. Denied reads clear the private discussion; transient errors
clear stale rows and keep the draft with a retry state. Author text and labels
are inserted with textContent, including HTML-shaped strings.

All 17 dedicated browser scenarios pass against the real isolated API,
including two-device revisions, committed-but-lost responses, malformed success,
moderation during editing, denied/late reads, workspace switches, archive,
Kanban/subtask access and guest exclusion. Discussion layouts were checked at
320/390/768/1440px in light/dark, with 44px controls. These are Chromium/touch
emulation checks, not physical-device acceptance.

Discussion conflict markup uses dedicated classes rather than the task editor's
selectors. The 17 discussion browser scenarios and all 18 task-version/two-tab
regressions pass with both conflict interfaces present in the same document.
