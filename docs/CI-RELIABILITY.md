# CI repair — 2026-11-29

Failed source run: [CI #22](https://github.com/Alexandru2984/zig_wasm_taskmanager/actions/runs/46267500607),
commit `87c3dde`. Format/build/unit tests and secret scanning succeeded. Three
other jobs failed for separate reasons; the browser job did not reach tests.

## Causes and fixes

- Browser installation: `ubuntu-latest` resolved to Ubuntu 26.04, unsupported
  by the locked Playwright 1.56.1 installer. The browser job now explicitly uses
  Ubuntu 24.04. Both browser dependency installation and Chromium launch were
  verified there with Node 22.23.5, the same Node patch shown in the failed run.
- Ownership races: an Argon2-based fixture delay completed before a competing
  password change committed. A 12-second function-form database sleep now holds
  the isolated transfer transaction. Exact success/refusal and owner/membership
  invariants are unchanged; application authorization code was not modified.
- Portable restart: Docker had started the container while the database listener
  was not ready. `startApp` now waits using bounded readiness GETs before issuing
  its one-shot authenticated SQL checks. SQL mutations are never retried. A new
  fixture stops only its own database, starts the operation during the outage,
  restores the database and verifies all task rows survive. The original helper
  failed that test; the fixed helper passes it and the existing real-restart test.
- The supported browser then exposed a layout-sensitive test click: clicking the
  body to leave the search field could hit the Today filter. The test explicitly
  blurs the search field, preserving the filter and the deadline assertions.

## Local verification

All tests use disposable loopback fixtures, not production accounts or SMTP.
Node 22.23.5 was downloaded from nodejs.org and checked against its published
SHA256 manifest. Ubuntu 24.04 browser dependencies and the locked Chromium were
installed inside a dedicated temporary container.

Passing checks: 17 ownership API scenarios; 14 template, 14 mention and 17
comment browser scenarios; all 91 general browser checks under Ubuntu 24.04/
Node 22; 15 complete portable installation/upgrade/rollback/restart/restore
scenarios under Node 22; and 15 prior-schema refusal checks. The existing
format/build/unit/secret checks were already successful in the source run.

The complete GitHub Actions result must be checked on the published repair
commit. These local results do not imply that an unpublished change has run
remotely. No check is disabled and no failure is allowed to pass silently.
