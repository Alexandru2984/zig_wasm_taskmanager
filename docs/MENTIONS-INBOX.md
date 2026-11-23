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
  loaded sequence cutoff so later alerts stay unread. Writes use exact revisions.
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
notifications exist, only a 019-aware backend supports complete cleanup/export.
A recovery frontend may use the preceding UI with the new backend; it is not a
backend downgrade or an API kill switch. Never overwrite later production data
with a pre-migration export during recovery.

Array operations follow the official [SurrealQL array reference](https://surrealdb.com/docs/reference/query-language/functions/database-functions/array).

Execution evidence is appended only after checks have run.
