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

Transaction reference:
[SurrealDB transactions](https://surrealdb.com/docs/learn/querying/concepts-and-guides/transactions).
