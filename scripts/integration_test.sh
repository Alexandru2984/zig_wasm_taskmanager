#!/usr/bin/env bash
#
# End-to-end test against a real SurrealDB: start a throwaway database, build
# and run the application against it, exercise the API with the smoke suite,
# then tear everything down.
#
# Lives in a script rather than in workflow YAML so it can be run locally,
# which is the only way the sequencing gets debugged without pushing commits.
#
# Ports default away from the production pair (9000/8010) so this is safe to
# run on the deployment host.
#
#   scripts/integration_test.sh
#   APP_PORT=9300 DB_PORT=8030 scripts/integration_test.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

APP_PORT="${APP_PORT:-9200}"
DB_PORT="${DB_PORT:-8020}"
DB_IMAGE="${DB_IMAGE:-surrealdb/surrealdb:v3.3.5}"
CONTAINER="taskmanager-it-$$"
WORKDIR="$(mktemp -d)"
APP_PID=""
CONTAINER_STARTED=0
MAIL_TEST_KEY="$(openssl rand -hex 32)"

say() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }

cleanup() {
    local status=$?
    say "Cleaning up"
    [ -n "$APP_PID" ] && kill "$APP_PID" 2>/dev/null || true
    [ -n "$APP_PID" ] && wait "$APP_PID" 2>/dev/null || true
    if [ "$status" != "0" ] && [ -f "$WORKDIR/app.log" ]; then
        echo "--- application log ---"
        tail -40 "$WORKDIR/app.log"
    fi
    if [ "$CONTAINER_STARTED" = 1 ]; then docker rm -fv "$CONTAINER" >/dev/null 2>&1 || true; fi
    rm -rf "$WORKDIR"
    exit "$status"
}
trap cleanup EXIT

# Never signal another service by port, including when a caller chooses the
# production port accidentally. Validate before starting any test resource.
for port in "$APP_PORT" "$DB_PORT"; do
    if [[ ! "$port" =~ ^[0-9]+$ ]] || (( port < 1024 || port > 65535 )); then
        echo "invalid test port: $port"; exit 1
    fi
    if ss -H -ltn "sport = :$port" | rg -q .; then
        echo "port $port is already in use; existing process left untouched"; exit 1
    fi
done
if [ "$APP_PORT" = "$DB_PORT" ]; then echo "test ports must differ"; exit 1; fi

say "Starting $DB_IMAGE on port $DB_PORT"
# --user root: the 3.x image's default user cannot create the RocksDB directory
# in a fresh volume. In-memory would be faster, but the point of this test is to
# exercise the same storage engine production uses.
docker run -d --name "$CONTAINER" --user root \
    -p "127.0.0.1:$DB_PORT:8000" "$DB_IMAGE" \
    start --log warn --user itroot --pass itpass rocksdb:/data/it.db >/dev/null
CONTAINER_STARTED=1

for _ in $(seq 1 60); do
    curl -fsS "http://127.0.0.1:$DB_PORT/version" >/dev/null 2>&1 && break
    sleep 1
done
curl -fsS "http://127.0.0.1:$DB_PORT/version" || { echo "database did not start"; exit 1; }
echo

say "Building"
if command -v zig >/dev/null 2>&1; then ZIG=zig; else ZIG="$HOME/.local/zig/zig"; fi
# Build artifacts and static files stay outside the checkout nginx serves.
cp -a "$ROOT/public" "$WORKDIR/public"
# Synthetic sibling-prefix symlink, owned solely by this temporary harness.
mkdir "$WORKDIR/public-secrets"
printf '%s' 'INTEGRATION_ONLY_STATIC_CANARY' > "$WORKDIR/public-secrets/canary.txt"
ln -s ../public-secrets/canary.txt "$WORKDIR/public/boundary-canary.txt"
cp "$ROOT/scripts/fixtures/startup.env" "$WORKDIR/.env"
"$ZIG" build -j4 -Doptimize="${OPTIMIZE:-Debug}" --prefix "$WORKDIR/build"

say "Starting the application on port $APP_PORT"
# A dedicated working directory: the binary reads ./.env and serves ./public,
# and the real .env must not be picked up.
FACIL_LIBRARY="$(ldd "$WORKDIR/build/bin/taskmanager" | awk '/libfacil.io.so =>/ {print $3}')"
test -f "$FACIL_LIBRARY"
FACIL_DIR="$(dirname "$(realpath "$FACIL_LIBRARY")")"

# Exercise the same separation as production: root applies migrations once;
# the serving process has only a database-scoped EDITOR credential.
apply_migrations() {
    ( cd "$WORKDIR" && env -i PATH="$PATH" LD_LIBRARY_PATH="$FACIL_DIR" \
        SURREAL_URL="http://127.0.0.1:$DB_PORT" SURREAL_NS=taskmanager_it SURREAL_DB=main \
        SURREAL_USER=itroot SURREAL_PASS=itpass DB_MIGRATE_ONLY=1 \
        "$WORKDIR/build/bin/taskmanager" > "$WORKDIR/app.log" 2>&1 )
}
apply_migrations
if [ "${RUN_EFFORT:-0}" = 1 ] || [ "${RUN_EFFORT_UI:-0}" = 1 ] || [ "${RUN_UI:-0}" = 1 ]; then
    # Recreate the pre-effort schema in this disposable database, insert an
    # existing task, then exercise the real upgrade before starting the app.
    curl -fsS -u itroot:itpass -H 'surreal-ns: taskmanager_it' -H 'surreal-db: main' \
        -H 'Accept: application/json' --data-binary '
        REMOVE FIELD estimate_minutes ON tasks;
        REMOVE FIELD tracked_minutes ON tasks;
        DELETE schema_migrations WHERE version = "021_task_effort";
        CREATE users:effort_legacy SET name = "Legacy effort fixture", email = "legacy-effort@example.invalid", password_hash = "reset-required", email_verified = true;
        CREATE workspaces:effort_legacy SET name = "Legacy effort fixture", owner_id = users:effort_legacy;
        CREATE workspace_members SET user_id = users:effort_legacy, workspace_id = workspaces:effort_legacy, role = "owner";
        CREATE tasks:effort_legacy SET user_id = users:effort_legacy, workspace_id = workspaces:effort_legacy, title = "Existing task", notes = "Preserved notes";' \
        "http://127.0.0.1:$DB_PORT/sql" | node -e '
        let s=""; process.stdin.on("data", x => s+=x); process.stdin.on("end", () => {
            if (JSON.parse(s).some(r => r.status !== "OK")) process.exit(1);
        });'
    apply_migrations
fi
if [ "${RUN_TIMEZONES:-0}" = 1 ] || [ "${RUN_TIMEZONES_UI:-0}" = 1 ] || [ "${RUN_UI:-0}" = 1 ]; then
    # The schema of the previous release, with a task that repeats.
    curl -fsS -u itroot:itpass -H 'surreal-ns: taskmanager_it' -H 'surreal-db: main' \
        -H 'Accept: application/json' --data-binary '
        REMOVE FIELD timezone ON users;
        REMOVE FIELD recurrence_anchor ON tasks;
        DELETE schema_migrations WHERE version = "023_time_zones";
        CREATE users:timezone_legacy SET name = "Legacy time zone fixture", email = "legacy-timezone@example.invalid", password_hash = "reset-required", email_verified = true;
        CREATE tasks:timezone_legacy SET user_id = users:timezone_legacy, title = "Existing repeating task", notes = "Preserved notes", recurrence = "daily", due_date = time::floor(time::now(), 1m) + 1h;' \
        "http://127.0.0.1:$DB_PORT/sql" | node -e '
        let s=""; process.stdin.on("data", x => s+=x); process.stdin.on("end", () => {
            if (JSON.parse(s).some(r => r.status !== "OK")) process.exit(1);
        });'
    apply_migrations
fi
if [ "${RUN_RELATIONSHIPS:-0}" = 1 ] || [ "${RUN_RELATIONSHIPS_UI:-0}" = 1 ] || [ "${RUN_UI:-0}" = 1 ]; then
    # Simulate the previous schema before applying the relationship migration.
    curl -fsS -u itroot:itpass -H 'surreal-ns: taskmanager_it' -H 'surreal-db: main' \
        -H 'Accept: application/json' --data-binary '
        REMOVE FIELD milestone ON tasks;
        REMOVE FIELD prerequisite_ids ON tasks;
        DELETE schema_migrations WHERE version = "022_task_relationships";
        CREATE users:relationship_legacy SET name = "Legacy relationship fixture", email = "legacy-relationship@example.invalid", password_hash = "reset-required", email_verified = true;
        CREATE workspaces:relationship_legacy SET name = "Legacy relationship fixture", owner_id = users:relationship_legacy;
        CREATE workspace_members SET user_id = users:relationship_legacy, workspace_id = workspaces:relationship_legacy, role = "owner";
        CREATE tasks:relationship_legacy SET user_id = users:relationship_legacy, workspace_id = workspaces:relationship_legacy, title = "Existing task", notes = "Preserved notes";' \
        "http://127.0.0.1:$DB_PORT/sql" | node -e '
        let s=""; process.stdin.on("data", x => s+=x); process.stdin.on("end", () => {
            if (JSON.parse(s).some(r => r.status !== "OK")) process.exit(1);
        });'
    apply_migrations
fi
curl -fsS -u itroot:itpass -H 'surreal-ns: taskmanager_it' -H 'surreal-db: main' \
    -H 'Accept: application/json' --data-binary \
    'DEFINE USER itapp ON DATABASE PASSWORD "integration-only-app" ROLES EDITOR;' \
    "http://127.0.0.1:$DB_PORT/sql" | node -e '
        let s=""; process.stdin.on("data", x => s+=x); process.stdin.on("end", () => {
            if (JSON.parse(s).some(r => r.status !== "OK")) process.exit(1);
        });'

# Refuse to start on a port something else already owns, rather than failing
# with ListenError and then testing whatever was already there.
if ss -H -ltn "sport = :$APP_PORT" | rg -q .; then
    echo "port $APP_PORT is already in use"
    exit 1
fi
start_app() {
    ( cd "$WORKDIR" && exec env -i PATH="$PATH" \
        LD_LIBRARY_PATH="$FACIL_DIR" SURREAL_URL="http://127.0.0.1:$DB_PORT" \
        SURREAL_NS=taskmanager_it SURREAL_DB=main SURREAL_USER=itapp SURREAL_PASS=integration-only-app \
        SURREAL_AUTH_LEVEL=database DB_AUTO_MIGRATE=0 \
        MAIL_OUTBOX_KEY="$MAIL_TEST_KEY" MAIL_WORKER_ENABLED="$1" \
        METRICS_TOKEN=integration-only-metrics \
        PORT="$APP_PORT" CORS_ORIGIN="http://127.0.0.1:$APP_PORT" \
        APP_BASE_URL="http://127.0.0.1:$APP_PORT" COOKIE_INSECURE=1 LOG_LEVEL=info \
        SERVER_THREADS=4 "$WORKDIR/build/bin/taskmanager" > "$WORKDIR/app.log" 2>&1 ) &
    APP_PID=$!
    for _ in $(seq 1 45); do
        curl -fsS "http://127.0.0.1:$APP_PORT/api/health" >/dev/null 2>&1 && break
        sleep 1
    done
}
start_app "${MAIL_WORKER_ENABLED:-0}"
curl -fsS "http://127.0.0.1:$APP_PORT/api/health" >/dev/null || { echo "application did not start"; exit 1; }

# A clean boot must not have retried the schema. Catching this here is the
# point: a schema statement the database version rejects still leaves a
# serving process, so health alone would call a broken deploy healthy.
if grep -q "DB not ready" "$WORKDIR/app.log"; then
    echo "schema initialisation retried — the schema is not valid for $DB_IMAGE"
    grep -m5 "SurrealDB query error" "$WORKDIR/app.log" || true
    exit 1
fi
echo "application is up and the schema initialised cleanly"

say "Readiness"
curl -fsS "http://127.0.0.1:$APP_PORT/api/ready" | tee /dev/stderr | grep -q '"status":"ready"'
echo

say "Smoke suite"
RUN_SMOKE=1 ./scripts/smoke_test.sh "http://127.0.0.1:$APP_PORT"

if [ "${RUN_TEMPLATES:-0}" = 1 ]; then
    say "Private templates and getting-started preferences"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" node scripts/templates_test.mjs
fi

if [ "${RUN_MENTIONS:-0}" = 1 ]; then
    say "Mentions and private inbox"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" node scripts/mentions_test.mjs
fi

if [ "${RUN_COMMENTS:-0}" = 1 ]; then
    say "Task discussions, retries, roles and lifecycle"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" node scripts/comments_test.mjs
fi
if [ "${RUN_TEMPLATES_UI:-0}" = 1 ]; then
    say "Template library, getting started, conflict and privacy browser regressions"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" node scripts/templates_ui_test.mjs
fi
if [ "${RUN_MENTIONS_UI:-0}" = 1 ]; then
    say "Mention picker and private inbox browser regressions"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" node scripts/mentions_ui_test.mjs
fi
if [ "${RUN_COMMENTS_UI:-0}" = 1 ]; then
    say "Discussion browser, conflict and privacy regressions"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" node scripts/comments_ui_test.mjs
fi

if [ "${RUN_MAIN_VIEW:-0}" = 1 ]; then
    say "Bounded main view and server totals"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" node scripts/main_view_test.mjs
fi
if [ "${RUN_TEAM:-0}" = 1 ]; then
    say "Workspace directory, assignment and rename regressions"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" node scripts/team_test.mjs
fi
if [ "${RUN_OWNERSHIP:-0}" = 1 ]; then
    say "Workspace ownership and account-boundary regressions"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" node scripts/ownership_test.mjs
fi
if [ "${RUN_SAVED_VIEWS:-0}" = 1 ]; then
    say "Private saved views, concurrency and device sync"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" node scripts/saved_views_test.mjs
fi
if [ "${RUN_ARCHIVE:-0}" = 1 ]; then
    say "Workspace archive lifecycle and read-only enforcement"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" node scripts/archive_test.mjs
fi
if [ "${RUN_SECURITY:-0}" = 1 ]; then
    say "Security regressions"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" \
        node scripts/security_test.mjs
fi
if [ "${RUN_RECOVERY_UI:-0}" = 1 ]; then
    say "Password recovery, private invitation links and confirmed logout"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" \
        node scripts/recovery_ui_test.mjs
fi
if [ "${RUN_CAPACITY:-0}" = 1 ]; then
    say "Bounded password work and request bodies"
    BASE_URL="http://127.0.0.1:$APP_PORT" node scripts/capacity_test.mjs
fi
if [ "${RUN_TRASH:-0}" = 1 ]; then
    say "Task trash regressions"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" \
        node scripts/trash_test.mjs
fi
if [ "${RUN_PAGINATION:-0}" = 1 ]; then
    say "Task pagination and capacity measurements"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" \
        node scripts/pagination_test.mjs
fi
if [ "${RUN_VERSIONS:-0}" = 1 ]; then
    say "Task version and two-tab conflict regressions"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" \
        node scripts/version_test.mjs
fi
if [ "${RUN_SEARCH:-0}" = 1 ]; then
    say "Server search and global finder regressions"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" \
        node scripts/search_test.mjs
fi
if [ "${RUN_UI:-0}" = 1 ]; then
    say "Browser suite"
    BASE_URL="http://127.0.0.1:$APP_PORT" node scripts/ui_test.mjs
fi
if [ "${RUN_UI:-0}" = 1 ] || [ "${RUN_PLANNER_UI:-0}" = 1 ]; then
    say "Calendar, agenda and deadline rescheduling"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" node scripts/planner_ui_test.mjs
fi
if [ "${RUN_EFFORT:-0}" = 1 ] || [ "${RUN_EFFORT_UI:-0}" = 1 ] || [ "${RUN_UI:-0}" = 1 ]; then
    say "Task estimates and time tracking"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" \
        RUN_EFFORT_UI="${RUN_EFFORT_UI:-${RUN_UI:-0}}" node scripts/effort_test.mjs
fi
if [ "${RUN_RELATIONSHIPS:-0}" = 1 ] || [ "${RUN_RELATIONSHIPS_UI:-0}" = 1 ] || [ "${RUN_UI:-0}" = 1 ]; then
    say "Task dependencies and milestones"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" \
        RUN_RELATIONSHIPS_UI="${RUN_RELATIONSHIPS_UI:-${RUN_UI:-0}}" node scripts/relationships_test.mjs
fi
if [ "${RUN_TIMEZONES:-0}" = 1 ] || [ "${RUN_TIMEZONES_UI:-0}" = 1 ] || [ "${RUN_UI:-0}" = 1 ]; then
    say "Repeating tasks and time zones"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" \
        RUN_TIMEZONES_UI="${RUN_TIMEZONES_UI:-${RUN_UI:-0}}" node scripts/timezone_test.mjs
fi
if [ "${RUN_QUOTAS:-0}" = 1 ]; then
    say "Transactional task quotas, usage and synthetic mixed load"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" \
        TEST_WORKDIR="$WORKDIR" TEST_APP_BINARY="$WORKDIR/build/bin/taskmanager" \
        TEST_LIBRARY_DIR="$FACIL_DIR" TEST_MAIL_KEY="$MAIL_TEST_KEY" node scripts/quota_test.mjs
fi
if [ "${RUN_OUTBOX:-0}" = 1 ]; then
    say "Durable email regressions (local TLS SMTP fixture only)"
    BASE_URL="http://127.0.0.1:$APP_PORT" TEST_DB_URL="http://127.0.0.1:$DB_PORT" \
        TEST_WORKDIR="$WORKDIR" TEST_APP_BINARY="$WORKDIR/build/bin/taskmanager" \
        TEST_LIBRARY_DIR="$FACIL_DIR" TEST_MAIL_KEY="$MAIL_TEST_KEY" node scripts/outbox_test.mjs
fi

say "Mail worker recovery after a database restart"
kill "$APP_PID"; wait "$APP_PID" 2>/dev/null || true
start_app 1
sleep 5 # let the worker open its connection
docker restart -t 10 "$CONTAINER" >/dev/null
for _ in $(seq 1 60); do
    curl -fsS "http://127.0.0.1:$DB_PORT/version" >/dev/null 2>&1 && break
    sleep 1
done
sleep 6 # the worker polls every two seconds and may lose one query
seen="$(wc -l < "$WORKDIR/app.log")"
sleep 6
if tail -n "+$((seen + 1))" "$WORKDIR/app.log" | grep 'Mail worker failed'; then
    echo "the mail worker did not reconnect"; exit 1
fi
echo "the mail worker reconnected"
