# Production deployment

This page describes the existing VPS service. For a **new client installation**
without its fixed host paths/domain, use [PORTABLE-INSTALL.md](PORTABLE-INSTALL.md).
The two paths are separate; do not point the portable initializer at existing
production storage or replace this service with a test Compose project.

The service uses a dedicated `taskmanager` Unix user, immutable release files
under `/opt/taskmanager/releases`, and a private runtime configuration at
`/etc/taskmanager/runtime.env`. nginx serves the public directory in
`/opt/taskmanager/current`; the app and SurrealDB listen on loopback.

Requirements: Zig 0.15.2, SurrealDB 3.3.5, Node for admin/test tooling, Docker
for the database, and an existing nginx/TLS/Cloudflare configuration. This
guide is specific to the versioned `task.micutu.com` vhost.

Historical P2 verification, 2026-09-08: `/opt/taskmanager/current` pointed to release
`20260908-708f6a6`; the previous `20260907-84d1936` release is retained.
Current protected recovery artifacts are under
`/var/backups/taskmanager/20260908-durable-email`; the initial hardening material
remains under `/var/backups/taskmanager/20260907-hardening`. The first rejected canary was
moved to `/opt/taskmanager/failed-canaries` and must not be used for rollback.
Read `/opt/taskmanager/current` for the actual active release; later batch
guides record their verification and compatibility requirements.

## Verify in a separate checkout

Migration 017 introduces [private saved views](SAVED-VIEWS.md), including export
and transactional account/membership cleanup. Runtime now requires 017. Older
binaries lack those data-lifecycle hooks: after views have been used, prefer
fix-forward or stop serving, not an unconditional binary downgrade.

Migration 016 introduces [workspace archive](WORKSPACE-ARCHIVE.md). A pre-016
binary ignores archived state: it is not a safe unconditional rollback target.
Test migration on a separate restored copy and preserve the current DB on
failure. Runtime startup requires 016; only the migration identity applies it.

Migration 015 adds required conditional task writes. Read the
[version compatibility and rollback warning](TASK-VERSIONS.md#rollback)
before promotion: older binaries ignore If-Match and do not advance counters.
Publish matched assets and tell API clients/old browser tabs to reload or adopt
the documented header. Do not silently fall back to unconditional writes.

Do not edit a checkout directly served by nginx. Use a branch/worktree and
keep production credentials out of it.

```bash
npm ci
./scripts/check.sh
OPTIMIZE=ReleaseSafe RUN_SAVED_VIEWS=1 RUN_ARCHIVE=1 RUN_OWNERSHIP=1 RUN_TEAM=1 RUN_MAIN_VIEW=1 RUN_SECURITY=1 RUN_TRASH=1 RUN_PAGINATION=1 RUN_VERSIONS=1 RUN_SEARCH=1 RUN_QUOTAS=1 RUN_UI=1 RUN_OUTBOX=1 ./scripts/integration_test.sh
zig build -j4 -Doptimize=ReleaseSafe
./scripts/stamp-assets.sh
```

Review and commit the source and stamped URLs before promotion. The integration
harness creates its own DB, migrates with root, then serves using a database
EDITOR. It refuses occupied ports and never kills processes by port.

## First-time identity and credentials

Create a system user named `taskmanager` with its own group, no login shell,
no home directory and no sudo/Docker supplementary groups. Install the
versioned unit from `ops/taskmanager.service`.

Keep administrative DB credentials in the existing private operator config.
Take a backup with the source config path and an explicit NEW destination:

```bash
sudo node scripts/db_admin.mjs backup /home/micu/taskmanager/.env /var/backups/taskmanager/RELEASE/pre-deploy.surql
sudo node scripts/db_admin.mjs provision-runtime /home/micu/taskmanager/.env /etc/taskmanager/runtime.env
sudo chown root:taskmanager /etc/taskmanager/runtime.env
sudo chmod 0640 /etc/taskmanager/runtime.env
```

Create the backup parent directory as root mode 0700 and `/etc/taskmanager`
as root:taskmanager mode 0750 first. Provisioning refuses to replace an existing
runtime config/user and checks that root-level database access is denied.
It stores only the scoped DB credential in runtime configuration and preserves
the app/SMTP settings. Use separate config and a deliberate rotation procedure
to replace an existing credential.

Runtime settings: `SURREAL_AUTH_LEVEL=database`, `DB_AUTO_MIGRATE=0`,
`SERVER_THREADS=4`. A system database EDITOR still trusts the application for
tenant authorization; it is not database-enforced row-level isolation.

From migration 013 onward, provision and retain `MAIL_OUTBOX_KEY` in the runtime
config before canary/promotion. See [durable email](DURABLE-EMAIL.md) for private
key recovery, disabled-worker canaries and rollback implications.

Task quotas require no migration. [TASK-QUOTAS.md](TASK-QUOTAS.md) defines
`WORKSPACE_TASK_LIMIT` (default 10,000), `WORKSPACE_TEXT_BYTES_LIMIT` (52,428,800)
and `OWNED_WORKSPACE_LIMIT` (25). All writers must use identical positive values;
invalid values refuse startup. Take a private config copy/export and inspect
aggregate usage before lowering limits; existing rows are preserved but growth
may be refused. Trash counts and no purge is introduced. Reverting to a
pre-quota binary removes enforcement and the usage API; publish matched assets
and never restore a stale DB snapshot over newer writes as a routine rollback.

## Pending release: schema 020 to 022

The live release is `20261129-193a6a4` (schema 020). `main` adds calendar and
deadline planning, estimates and tracked time (021), dependencies and milestones
(022), the workspace redesign, email tokens in the URL fragment, an account
export limit, a sign-out that is confirmed by the server, and a reconnect after a
dropped database connection. The nginx template and the unit are already live.

Both migrations only add optional fields. They were rehearsed on 2026-12-28 with
synthetic data on SurrealDB 3.3.5: under 3 seconds, no change on a second run,
and the live binary kept serving on schema 022. The new binary never becomes
ready on schema 020, so migrate before the switch.

1. Pick a commit on `main` whose CI is green and build it in a clean checkout.
2. In a new root-only directory under `/var/backups/taskmanager`, run
   `db_admin.mjs backup`, then prove the file with `db_admin.mjs restore-test`
   on a disposable SurrealDB 3.3.5. Keep the runtime config, including
   `MAIL_OUTBOX_KEY`, with it: queued mail cannot be read without that key.
3. Stage the release as described below, with `REVISION.json` at schema `022`.
4. Run the new binary once with `DB_MIGRATE_ONLY=1` and the administrative
   config. `schema_migrations` must then list `021_task_effort` and
   `022_task_relationships`.
5. Start a canary on a spare loopback port with `MAIL_WORKER_ENABLED=0` and
   `TASK_REMINDERS_ENABLED=0`. Check `/api/ready`, then stop it.
6. Switch `current`, restart only `taskmanager`, and check `/api/ready`, sign-in,
   one task read and the asset hashes. Requests fail for a few seconds.

Email: the outbox format does not change. A job interrupted by the restart is
claimed again when its 120-second lease ends, so a message can arrive twice. The
new pages accept both link formats, so links already sent keep working.

Rollback: point `current` back to `20261129-193a6a4` and restart. Do not restore
the export over newer writes. The old release runs on schema 022 and keeps the new
fields, with these limits:

- It does not show or enforce dependencies, so it can complete a blocked task.
- It does not carry milestones or estimates into the next recurring task.
- Its pages ignore `#token=` and `#invite_token=`, so reset and invitation links
  sent by the new release stop working. Ask for new ones.
- It lacks the reconnect fix. Restart `taskmanager` after a database restart.

After people start to use dependencies, prefer a forward fix to a rollback.

## Stage, migrate, promote

For P6c, the [archive-aware recovery rules](WORKSPACE-ARCHIVE.md#schema-upgrade-and-rollback)
take precedence over the older binary-only rollback notes below. No nginx,
Cloudflare or other application's configuration change is required.

The [P6b controlled ownership transfer](WORKSPACE-OWNERSHIP.md) needs no schema
or runtime configuration change. Keep the matched `db29de4` release for
binary-only rollback; existing owner IDs and membership roles remain compatible.
Do not transfer a real workspace as a deployment test, or restore an older DB
to undo deployment: an accepted transfer persists across a binary rollback.

The [P6a team directory/assignment/rename](TEAM-COLLABORATION.md) needs no
migration or runtime configuration change. Publish matching binary/assets and
use the retained `a4c4485` live release for binary-only rollback. Renamed
workspaces and task assignments remain compatible; never revert a DB export
to undo a binary deployment. Client handoff/other-host packaging is deferred.

The [bounded main view](TASK-VIEW.md) needs no migration or runtime-config
change. Publish `app.js`, `task-view.js`, HTML/CSS and the executable together;
stamp all asset URLs before committing. Its binary-only rollback target is
`80853b0`, with matching assets and a browser reload; quotas, versions and trash
remain compatible. No DB restore or unrelated nginx/service change is needed.

Migration 014 changes task DELETE to recoverable trash. Read
[TASK-TRASH.md](TASK-TRASH.md) before promotion/rollback: an older binary cannot
safely serve after tasks have entered trash, even though the schema is additive.

1. Stage the ReleaseSafe executable as `bin/taskmanager`, its matching
   `libfacil.io.so` as `lib/libfacil.io.so`, and the complete `public/`
   directory under a NEW release directory. Use root ownership and read/execute
   permissions only for the service; directories/static files must also be
   readable by nginx. Link release `.env` to the runtime configuration.
2. Back up the old unit and task vhost privately. Keep the preceding release.
   Run the NEW executable once with `DB_MIGRATE_ONLY=1`, the matching library
   path, and the administrative configuration as its working-directory `.env`.
   This migrates and exits without starting a listener. Never expose the
   administrative config to the serving process.
3. Point `/opt/taskmanager/current` atomically to the prepared release. Install
   `ops/taskmanager.service`, reload systemd, and restart only `taskmanager`.
4. Install the versioned task nginx files, run `nginx -t`, then reload nginx.
   The vhost relies on existing `cloudflare-realip.conf` and
   `cloudflare-origin-guard.conf` plus the shared dotfile/robots snippets.
   Do not replace shared configuration for unrelated applications.
5. Check `/api/ready` locally and through the public domain, verify API
   `Cache-Control: no-store`, secure cookies, CSP, and matching asset hashes.
   Check the process UID/groups and inability to open Docker/admin sockets
   inside its service namespace. Browser mutation tests remain confined to
   the disposable environment.

Migration 011 adds a recurrence marker and aligns board/completion state.
Already-completed recurring tasks are marked to avoid recreating their next
occurrence on an edit. These are additive schema changes: preserve user writes
and prefer a binary rollback over restoring the entire database.

## Backups and recovery

Database exports include personal data, hashes and session records. Keep them
mode 0600 in a root-only directory, with an explicit retention policy. An export
on the same VPS is not off-host disaster recovery.

For a restore drill, start an authenticated disposable database on an unused
loopback port with fresh random credentials. Pass `TEST_DB_USER` and
`TEST_DB_PASS` through the environment to:

```bash
node scripts/db_admin.mjs restore-test SOURCE_ENV http://127.0.0.1:TEST_PORT BACKUP_FILE
```

The helper imports into that server and compares account/task/session counts.
Keep the instance alive only for the drill and destroy its temporary data
afterwards. Prefer a synthetic fixture for repeated development tests.

See [INCIDENT-RESPONSE.md](INCIDENT-RESPONSE.md) for containment, recovery and
incident communications. Record actual backup/restore and alert-delivery
evidence; a documented procedure alone is not a tested control.
