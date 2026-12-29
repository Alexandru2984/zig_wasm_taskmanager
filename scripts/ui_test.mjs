/**
 * Browser checks for the task manager.
 *
 * These cover what an HTTP-level suite cannot: that the WebAssembly module
 * loads and owns the signed-out task list, that a task title is rendered as
 * text rather than markup, that the layout does not scroll sideways on a
 * phone, and that controls are large enough to tap.
 *
 *   node scripts/ui_test.mjs                      # against http://127.0.0.1:9200
 *   RUN_UI=1 scripts/integration_test.sh
 *
 * Needs playwright-core and a Chromium build. In CI, `npx playwright install
 * --with-deps chromium` provides both; locally, set CHROME_PATH.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:9200';
const target = new URL(BASE);
if (target.hostname !== '127.0.0.1' || target.protocol !== 'http:' || target.port === '9000') {
    throw new Error('Browser mutation tests require an isolated loopback test server');
}

// Generated per run. A literal test password reads as a leaked credential to a
// secret scanner, and a fresh one cannot drift into the common-password
// blocklist as that list grows. The Aa1 prefix guarantees the letter and digit
// the strength rules require.
const PASSWORD = 'Aa1' + randomBytes(12).toString('base64url');

// Print each result at once: when a step hangs, the log has to show which one.
const results = [];
const record = (name, ok, detail = '') => {
    results.push({ name, ok, detail });
    console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
};
// page.evaluate has no timeout of its own. The suite takes about 25 seconds.
setTimeout(() => {
    console.error(`❌ no progress after "${results.at(-1)?.name}"; stopped after 5 minutes`);
    process.exit(1);
}, 5 * 60_000).unref();

function findChrome() {
    if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
    // playwright install puts Chromium under this cache directory.
    const roots = [
        `${process.env.HOME}/.cache/ms-playwright`,
        '/ms-playwright',
    ];
    for (const root of roots) {
        if (!fs.existsSync(root)) continue;
        for (const dir of fs.readdirSync(root)) {
            for (const rel of ['chrome-linux/chrome', 'chrome-linux64/chrome']) {
                const p = `${root}/${dir}/${rel}`;
                if (fs.existsSync(p)) return p;
            }
        }
    }
    return undefined;
}

const browser = await chromium.launch({
    executablePath: findChrome(),
    args: ['--no-sandbox'],
});

try {
    // ---------- Signed out, on a phone ----------
    const phone = await browser.newContext({
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
        timezoneId: 'Europe/Bucharest',
    });
    const m = await phone.newPage();
    const pageErrors = [];
    m.on('pageerror', e => pageErrors.push(e.message));

    await m.goto(BASE, { waitUntil: 'networkidle' });
    record('page loads', (await m.title()).length > 0);

    record('no horizontal overflow at 390px',
        await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

    // The signed-out store is the Zig/WASM module; if it failed to load the app
    // falls back to localStorage, so this also proves the module instantiated.
    await m.fill('#taskInput', 'Task held by WebAssembly');
    await m.press('#taskInput', 'Enter');
    await m.waitForSelector('.task-item', { timeout: 10000 });
    record('anonymous task renders', (await m.locator('.task-item').count()) >= 1);
    record('WebAssembly module instantiated',
        await m.evaluate(() => wasmReady() && wasmMemory instanceof WebAssembly.Memory));

    // The signed-out store has to hold the whole task, not part of it. Tags
    // used to be collected by the composer and silently dropped on this path,
    // and editing sent the change to an API that answered 401 for a user who
    // had never signed in.
    await m.click('#composerToggle');
    await m.fill('#taskInput', 'Offline task with metadata');
    await m.selectOption('#taskPriority', 'high');
    await m.fill('#taskTags', 'work, urgent');
    await m.fill('#taskNotes', 'Context kept while signed out');
    await m.click('#taskForm button[type=submit]');
    await m.waitForFunction(
        () => document.querySelectorAll('.task-item').length === 2, null, { timeout: 10000 });
    record('signed-out tags are kept', (await m.locator('.task-tag').count()) === 2);
    record('signed-out priority is kept', (await m.locator('.task-badge-high').count()) === 1);
    record('signed-out composer notes are kept', (await m.locator('.task-notes').allTextContents()).includes('Context kept while signed out'));

    await m.click('.task-item >> nth=0 >> [data-act="edit"]');
    await m.waitForSelector('.task-edit', { timeout: 10000 });
    await m.fill('.task-edit [data-field="title"]', 'Edited while signed out');
    await m.click('.task-edit button[type=submit]');
    await m.waitForSelector('.task-edit', { state: 'detached', timeout: 10000 });
    record('signed-out edit saves',
        (await m.locator('.task-title').allTextContents()).includes('Edited while signed out'));

    // The WASM store is mirrored to localStorage, so all of it must survive.
    await m.reload({ waitUntil: 'networkidle' });
    await m.waitForSelector('.task-item', { timeout: 10000 });
    record('signed-out tasks survive a reload',
        (await m.locator('.task-item').count()) === 2 &&
        (await m.locator('.task-tag').count()) === 2);
    record('the edit survives a reload',
        (await m.locator('.task-title').allTextContents()).includes('Edited while signed out'));

    record('guest notes and Unicode text survive the full supported byte limits', await m.evaluate(async () => {
        const title = 't'.repeat(500), notes = 'ă'.repeat(2500);
        const saved = await addTask(title, null, 'normal', [], notes);
        const task = getAnonTasks().find(t => t.title === title);
        const valid = saved && task?.notes === notes;
        if (task) { anonDelete(task.id); await loadTasks(); }
        return valid;
    }));
    record('oversized Unicode guest notes are refused without truncation or creation', await m.evaluate(async () => {
        const before = getAnonTasks().length;
        const result = await addTask('Oversized notes', null, 'normal', [], 'ă'.repeat(2501));
        return result === false && getAnonTasks().length === before;
    }));

    await m.click('[data-filter="high"]');
    await m.click('.saved-view-panel summary');
    await m.fill('#savedViewName', 'Focus <work>');
    await m.click('#saveViewForm button');
    const savedId = await m.inputValue('#savedViews');
    record('named view saves safely as text',
        await m.locator('#savedViews option:checked').textContent() === 'Focus <work>');
    await m.click('[data-filter="all"]');
    await m.reload({ waitUntil: 'networkidle' });
    await m.click('.saved-view-panel summary');
    await m.selectOption('#savedViews', savedId);
    record('saved filter survives reload and restores its selection',
        await m.locator('[data-filter="high"]').getAttribute('aria-pressed') === 'true' &&
        await m.locator('.task-item').count() === 1);
    await m.click('#deleteViewBtn');
    record('saved view can be deleted', await m.locator('#savedViews option').count() === 1);

    // Start the signed-in half from a clean slate.
    await m.evaluate(() => localStorage.removeItem('localTasks'));
    await m.reload({ waitUntil: 'networkidle' });

    // ---------- Signed in ----------
    const email = `uitest${Date.now()}@example.com`;
    await m.click('#authButtons [data-target="signupModal"]');
    await m.waitForSelector('#signupModal:not([hidden])');
    await m.fill('#signupName', "Siobhán O'Brien");
    await m.fill('#signupEmail', email);
    await m.fill('#signupPassword', PASSWORD);
    await m.click('#signupForm button[type=submit]');
    // Argon2id makes signup take a couple of seconds; wait for the outcome.
    await m.waitForSelector('#verifyModal:not([hidden])', { timeout: 30000 });
    record('signup signs the user in', (await m.locator('#userMenu:not(.hidden)').count()) === 1);
    record('guest views are not shown in an account', await m.locator('#savedViews option').count() === 1);
    record('an apostrophe in a name is accepted',
        (await m.locator('#userName').textContent() || '').includes("O'Brien"));
    await m.click('#verifyModal .modal-close');

    await m.click('#userBtn');
    await m.click('[data-target="profileModal"][role="menuitem"]');
    await m.click('[data-scope="profile"][data-tab="mail"]');
    await m.waitForSelector('#mailDeliveryList li');
    record('profile shows queued confirmation delivery without a secret',
        (await m.locator('#mailDeliveryList').textContent()).includes('confirmation · pending') &&
        !/token|secret|encrypted_payload/.test(await m.locator('#mailDeliveryList').textContent()));
    await m.setViewportSize({ width: 320, height: 900 });
    record('email delivery panel fits a 320px phone',
        await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await m.route('**/api/email-deliveries', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Fixture"}' }));
    await m.click('[data-action="refresh-mail"]');
    await m.waitForFunction(() => document.getElementById('mailDeliveryStatus').textContent.includes('Please retry'));
    record('delivery failure provides an explicit retry state', await m.locator('#mailDeliveryList li').count() === 0);
    await m.unroute('**/api/email-deliveries');
    await m.click('[data-action="refresh-mail"]');
    await m.waitForSelector('#mailDeliveryList li');
    await m.keyboard.press('Escape');
    await m.setViewportSize({ width: 390, height: 844 });

    async function addTask(title, priority, tags) {
        if (await m.locator('#composerDetails').isHidden()) await m.click('#composerToggle');
        await m.fill('#taskInput', title);
        await m.selectOption('#taskPriority', priority);
        await m.fill('#taskTags', tags);
        await m.click('#taskForm button[type=submit]');
    }
    const xss = 'Ship the <script>alert(1)</script> report';
    await addTask(xss, 'high', 'work, urgent');
    await addTask('Buy oat milk', 'low', 'home');
    await m.waitForFunction(
        () => document.querySelectorAll('#taskList .task-item').length === 2,
        null, { timeout: 20000 });
    record('tasks are created', true);

    // A rejected write must retain every field. A pending write must not
    // submit twice, and only a confirmed write may clear the composer.
    await m.fill('#taskInput', 'A recoverable planning draft');
    await m.fill('#taskNotes', 'Notes <script>stay text</script>');
    await m.fill('#taskTags', 'planning');
    await m.locator('#composerDatePresets [data-date-preset="tomorrow"]').click();
    const plannedDate = await m.inputValue('#taskDueDate');
    record('quick scheduling sets tomorrow at local 09:00', plannedDate.endsWith('T09:00'));
    await m.route('**/api/tasks', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Planning fixture unavailable"}' }));
    await m.click('#taskForm button[type=submit]');
    await m.waitForFunction(() => !document.getElementById('taskForm').hasAttribute('aria-busy'));
    record('failed creation keeps title, notes, tags and due date',
        await m.inputValue('#taskInput') === 'A recoverable planning draft' &&
        await m.inputValue('#taskNotes') === 'Notes <script>stay text</script>' &&
        await m.inputValue('#taskTags') === 'planning' && await m.inputValue('#taskDueDate') === plannedDate);
    await m.unroute('**/api/tasks');
    let releaseCreation;
    const holdCreation = new Promise(resolve => { releaseCreation = resolve; });
    let creationCount = 0;
    await m.route('**/api/tasks', async route => { creationCount++; await holdCreation; await route.continue(); });
    await m.click('#taskForm button[type=submit]');
    await m.waitForFunction(() => document.getElementById('taskForm').getAttribute('aria-busy') === 'true');
    await m.evaluate(() => {
        document.getElementById('taskForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        document.getElementById('taskForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    record('pending creation disables controls and refuses duplicate submits', creationCount === 1 && await m.locator('#taskInput').isDisabled());
    releaseCreation();
    await m.waitForFunction(() => !document.getElementById('taskForm').hasAttribute('aria-busy'));
    await m.unroute('**/api/tasks');
    record('confirmed creation clears the draft', await m.inputValue('#taskInput') === '' && await m.inputValue('#taskNotes') === '');
    const planned = await m.evaluate(() => state.tasks.find(t => t.title === 'A recoverable planning draft'));
    record('notes and a local due date persist through the real API', planned?.notes === 'Notes <script>stay text</script>' && +new Date(planned.due_date) === await m.evaluate(value => +new Date(value), plannedDate));
    for (const width of [320, 390, 768, 1440]) {
        await m.setViewportSize({ width, height: 900 });
        for (const theme of ['light', 'dark']) {
            await m.evaluate(theme => document.documentElement.setAttribute('data-theme', theme), theme);
            record(`planning composer fits ${width}px in ${theme}`, await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        }
    }
    await m.setViewportSize({ width: 320, height: 900 });
    await m.locator(`[data-act="edit"][data-id="${planned.id}"]`).first().click();
    // On Sundays tomorrow and next Monday are the same date. Choose a preset
    // that actually changes the current value; a no-op correctly stays clean.
    const editorPreset = await m.evaluate(current => ['monday', 'today', 'clear'].find(preset => {
        const value = taskDatePreset(preset); return value !== null && value !== current;
    }), plannedDate);
    await m.locator(`.task-edit [data-date-preset="${editorPreset}"]`).click();
    record('editor quick scheduling captures an unsaved draft', await m.evaluate(id => taskDrafts.get(id)?.dirty === true, planned.id));
    record('date controls fit a 320px editor', await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    record('date presets have touch-sized targets', await m.locator('.task-edit [data-date-preset="monday"]').evaluate(el => el.getBoundingClientRect().height >= 44));
    await m.locator('.task-edit [data-act="cancel-edit"]').click();
    await m.evaluate(async id => {
        const task = state.tasks.find(t => t.id === id);
        await api(`/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE', version: task.version });
        await loadTasks();
    }, planned.id);
    await m.setViewportSize({ width: 390, height: 844 });

    const titles = await m.locator('.task-title').allTextContents();
    record('a script tag in a title renders as text', titles.some(t => t === xss));
    record('no script element is created from task input',
        await m.evaluate(() => ![...document.querySelectorAll('script')]
            .some(s => (s.textContent || '').includes('alert(1)'))));

    record('tag chips are listed', (await m.locator('#tagChips .chip').count()) >= 3);

    await m.fill('#searchInput', 'oat');
    await m.waitForFunction(
        () => document.querySelectorAll('#taskList .task-item').length === 1,
        null, { timeout: 5000 });
    record('search narrows the list', true);
    await m.fill('#searchInput', '');

    // Editing in place, which is the path most likely to break silently.
    await m.click('#taskList .task-item >> nth=0 >> [data-act="edit"]');
    await m.waitForSelector('.task-edit');
    await m.fill('.task-edit [data-field="title"]', 'Renamed inline');
    await m.click('.task-edit button[type=submit]');
    await m.waitForSelector('.task-edit', { state: 'detached', timeout: 20000 });
    record('inline edit saves',
        (await m.locator('.task-title').allTextContents()).includes('Renamed inline'));

    // Completion drives the progress bar, which is painted through a
    // constructed stylesheet because the CSP forbids inline styles.
    await m.click('#taskList .task-checkbox >> nth=0');
    await m.waitForSelector('#completedSection:not(.hidden)', { timeout: 10000 });
    record('completed section appears', true);

    // Waited for, not sampled. The bar carries `transition: width 300ms`, so a
    // single measurement taken right after the render races the animation and
    // reads back roughly zero — reliably on a fast machine, intermittently on a
    // loaded CI runner, which is the worst of both.
    const barGrew = await m.waitForFunction(
        () => document.getElementById('progressBar').getBoundingClientRect().width > 0,
        null, { timeout: 10000 },
    ).then(() => true).catch(() => false);
    record('progress bar has width', barGrew);

    // Tap targets. The checkbox is deliberately 22px of paint over a 44px hit
    // area, so it is measured by tapping outside the visible box instead.
    const small = await m.evaluate(() => {
        const bad = [];
        for (const el of document.querySelectorAll('button, a, select, input:not([type=checkbox])')) {
            if (el.offsetParent === null) continue;
            const r = el.getBoundingClientRect();
            if (r.width && r.height && r.height < 40) bad.push(`${el.tagName}.${el.className}`);
        }
        return bad;
    });
    record('tappable controls are at least 40px tall', small.length === 0, small.slice(0, 4).join(', '));

    const box = await m.locator('.task-checkbox').first().boundingBox();
    const before = await m.locator('.task-item.completed').count();
    await m.mouse.click(box.x + box.width / 2 - 16, box.y + box.height / 2);
    // Also waited for rather than slept on: the toggle is a round trip to the
    // API, whose latency is not something a fixed delay should be guessing at.
    const toggled = await m.waitForFunction(
        (n) => document.querySelectorAll('.task-item.completed').length !== n,
        before, { timeout: 15000 },
    ).then(() => true).catch(() => false);
    record('checkbox hit area extends past its 22px face', toggled);

    // ---------- Board, subtasks, selection, shortcuts ----------

    // The checks above finish by completing every task, which moves them to the
    // completed section — so start this part with one that is definitely open.
    await m.fill('#taskInput', 'Parent task');
    await m.click('#taskForm button[type=submit]');
    await m.waitForFunction(
        () => document.querySelectorAll('#taskList > .task-item').length >= 1,
        null, { timeout: 20000 });

    // A subtask is a task with a parent, so it must appear under its parent
    // and nowhere else. Showing it twice, or as a peer, is the failure mode
    // this guards.
    const topLevelBefore = await m.locator('#taskList > .task-item').count();
    await m.click('#taskList .task-item >> nth=0 >> [data-act="add-subtask"]');
    await m.waitForSelector('.subtask-add input', { timeout: 10000 });
    await m.fill('.subtask-add input', 'A subtask');
    await m.click('.subtask-add button[type=submit]');
    await m.waitForSelector('.subtask', { timeout: 20000 });
    record('a subtask renders under its parent', (await m.locator('.subtask').count()) === 1);
    record('a subtask is not also a top-level row',
        (await m.locator('#taskList > .task-item').count()) === topLevelBefore);
    record('the parent shows subtask progress',
        (await m.locator('.task-badge', { hasText: '0/1' }).count()) >= 1);

    await m.click('[data-view="board"]');
    await m.waitForFunction(() => !state.loading && !mainView.timer);
    await m.waitForSelector('#board:not(.hidden)', { timeout: 10000 });
    record('the board has three columns', (await m.locator('.board-column').count()) === 3);

    // Moving a card to Done must also complete the task. If the column and
    // the completed flag disagree, the counters and the list stop matching
    // the board.
    const firstTodo = m.locator('.board-column[data-status="todo"] .board-card').first();
    if (await firstTodo.count()) {
        await firstTodo.locator('.board-move button').nth(1).click();
        await m.waitForFunction(
            () => document.querySelectorAll('.board-column[data-status="doing"] .board-card').length >= 1,
            null, { timeout: 20000 });
        record('a card moves between columns', true);
    } else {
        record('a card moves between columns', false, 'no card in To do');
    }
    await m.click('[data-view="list"]');
    await m.waitForSelector('#taskList:not(.hidden)', { timeout: 10000 });

    await m.click('#selectModeBtn');
    await m.waitForSelector('.task-select', { timeout: 10000 });
    record('selection mode shows its own checkboxes',
        (await m.locator('.task-select').count()) >= 1);
    await m.click('.task-select >> nth=0');
    await m.waitForSelector('#bulkBar:not(.hidden)', { timeout: 10000 });
    record('selecting a task reveals the bulk bar', true);
    await m.click('[data-bulk="clear"]');
    await m.click('#selectModeBtn');

    // Shortcuts must not fire while the caret is in a field, or they become
    // characters nobody can type.
    await m.click('#searchInput');
    await m.keyboard.press('b');
    record('shortcuts are ignored while typing',
        (await m.locator('#board.hidden').count()) === 1 &&
        (await m.inputValue('#searchInput')) === 'b');
    await m.fill('#searchInput', '');
    // Blurring must not click an unrelated filter at the body's center.
    await m.locator('#searchInput').blur();
    await m.keyboard.press('b');
    await m.waitForTimeout(300);

    record('"b" switches to the board', (await m.locator('#board:not(.hidden)').count()) === 1);
    await m.click('[data-view="list"]');

    // Local wall-clock dates must travel to the API as UTC, not silently shift
    // by the visitor's timezone offset.
    const dates = await m.evaluate(() => {
        const date = new Date(); date.setDate(date.getDate() + 2); date.setHours(12, 0, 0, 0);
        return { local: new Date(date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16),
            utc: date.toISOString().replace(/\.\d{3}Z$/, 'Z') };
    });
    if (await m.locator('#composerDetails').isHidden()) await m.click('#composerToggle');
    await m.fill('#taskInput', 'A timezone-aware deadline');
    await m.fill('#taskDueDate', dates.local);
    await m.click('#taskForm button[type=submit]');
    await m.waitForFunction(() => state.tasks.some(t => t.title === 'A timezone-aware deadline'));
    record('due date reaches the API in UTC', await m.evaluate(utc =>
        state.tasks.find(t => t.title === 'A timezone-aware deadline').due_date === utc, dates.utc));
    await m.click('[data-filter="upcoming"]');
    await m.waitForFunction(() => !state.loading && !mainView.timer);
    record('Next 7 days shows the future deadline', await m.locator('#taskList > .task-item').count() === 1);
    await m.click('[data-filter="today"]');
    await m.waitForFunction(() => !state.loading && !mainView.timer);
    record('Today excludes a later deadline', await m.locator('#taskList > .task-item').count() === 0);
    await m.click('[data-filter="all"]');
    await m.waitForFunction(() => !state.loading && !mainView.timer);

    const countBeforeError = await m.evaluate(() => state.tasks.length);
    await m.route('**/api/tasks/view', route => route.request().method() === 'POST'
        ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Temporarily unavailable"}' })
        : route.continue());
    await m.evaluate(() => loadTasks());
    record('a refresh error preserves visible tasks and offers retry',
        await m.evaluate(n => state.tasks.length === n, countBeforeError) && await m.locator('#taskLoadError').isVisible());
    await m.unroute('**/api/tasks/view');
    await m.click('#retryTasksBtn');
    await m.waitForSelector('#taskLoadError', { state: 'hidden' });

    for (const width of [320, 390, 768, 1440]) {
        await m.setViewportSize({ width, height: 900 });
        for (const theme of ['light', 'dark']) {
            await m.evaluate(theme => applyTheme(theme), theme);
            for (const view of ['list', 'board']) {
                await m.click(`[data-view="${view}"]`);
                await m.waitForFunction(() => !state.loading && !mainView.timer);
                record(`no page overflow: ${width}px ${theme} ${view}`,
                    await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            }
        }
    }
    await m.setViewportSize({ width: 320, height: 900 });
    await m.click('[data-view="list"]');
    await m.locator('#taskList [data-act="edit"]').first().click();
    await m.waitForSelector('.task-edit');
    record('inline editor fits a 320px phone',
        await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    record('inline editor fields stay readable on a phone',
        await m.locator('.task-edit [data-field="title"]').evaluate(el => el.getBoundingClientRect().width >= 200));
    await m.click('[data-act="cancel-edit"]');
    if (process.env.UI_ARTIFACT_DIR) {
        fs.mkdirSync(process.env.UI_ARTIFACT_DIR, { recursive: true });
        await m.evaluate(() => window.scrollTo(0, 0));
        await m.screenshot({ path: `${process.env.UI_ARTIFACT_DIR}/mobile.png`, fullPage: true });
        await m.setViewportSize({ width: 1440, height: 1000 });
        await m.click('[data-view="board"]');
        await m.waitForFunction(() => !state.loading && !mainView.timer);
        await m.evaluate(() => window.scrollTo(0, 0));
        await m.screenshot({ path: `${process.env.UI_ARTIFACT_DIR}/board.png`, fullPage: true });
    }

    // Restore must use the original records, including the child, not POST
    // a lossy replacement task. Exercise both toast Undo and the durable panel.
    await m.click('[data-view="list"]');
    await m.click('[data-filter="all"]');
    await m.waitForFunction(() => !state.loading && !mainView.timer);
    await m.locator('[data-act="show-subtasks"]').first().click();
    await m.waitForFunction(() => mainView.child && !mainView.child.busy);
    const family = await m.evaluate(() => {
        const child = state.tasks.find(task => task.parent_id);
        return { parent: state.tasks.find(task => task.id === child.parent_id), child };
    });
    await m.locator(`[data-act="delete"][data-id="${family.parent.id}"]`).first().click();
    await m.waitForFunction(id => !state.tasks.some(task => task.id === id), family.parent.id);
    record('parent deletion removes its children from the active UI', await m.evaluate(id => !state.tasks.some(task => task.id === id), family.child.id));
    await m.locator('.toast-action').filter({ hasText: 'Undo' }).last().click();
    await m.waitForFunction(id => state.tasks.some(task => task.id === id), family.parent.id);
    await m.locator(`[data-act="show-subtasks"][data-id="${family.parent.id}"]`).click();
    await m.waitForFunction(() => mainView.child && !mainView.child.busy);
    record('Undo restores original parent and child IDs and metadata', await m.evaluate(family => {
        const p = state.tasks.find(task => task.id === family.parent.id), c = state.tasks.find(task => task.id === family.child.id);
        return p.notes === family.parent.notes && p.created_at === family.parent.created_at && c.parent_id === p.id && c.notes === family.child.notes;
    }, family));
    await m.locator(`[data-act="delete"][data-id="${family.parent.id}"]`).first().click();
    await m.waitForFunction(id => !state.tasks.some(task => task.id === id), family.parent.id);
    await m.reload({ waitUntil: 'networkidle' });
    await m.click('#userBtn'); await m.click('[data-action="open-trash"]');
    await m.waitForSelector('#trashList li');
    record('trash survives a page reload', await m.locator(`#trashList li[data-id="${family.parent.id}"]`).count() === 1);
    await m.setViewportSize({ width: 320, height: 900 });
    record('trash panel fits a 320px phone', await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await m.route('**/api/trash/*', route => route.fulfill({ status: 409, contentType: 'application/json', body: '{"error":"Fixture conflict"}' }));
    await m.locator(`[data-action="restore-task"][data-id="${family.parent.id}"]`).click();
    await m.waitForFunction(() => document.getElementById('toastRegion').textContent.includes('Fixture conflict'));
    record('failed restore keeps the trash row available for an explicit retry', await m.locator(`#trashList li[data-id="${family.parent.id}"]`).count() === 1);
    await m.unroute('**/api/trash/*');
    await m.locator(`[data-action="restore-task"][data-id="${family.parent.id}"]`).click();
    await m.waitForFunction(id => state.tasks.some(task => task.id === id), family.parent.id);
    await m.waitForFunction(() => document.activeElement.id === 'trashStatus');
    record('panel restoration returns keyboard focus to the status', true);
    await m.keyboard.press('Escape');
    record('trash closes with Escape', await m.locator('#trashModal').isHidden());

    record('logout discards a late private task response', await m.evaluate(async () => {
        const privateTasks = [...state.tasks];
        const originalFetch = window.fetch;
        let finish, finishCreation;
        window.fetch = (path, options) => path === '/api/tasks/view'
            ? new Promise(resolve => { finish = resolve; }) : path === '/api/tasks' && options.method === 'POST'
            ? new Promise(resolve => { finishCreation = resolve; }) : originalFetch(path, options);
        try {
            document.getElementById('taskInput').value = 'Private pending creation';
            document.getElementById('taskNotes').value = 'Private pending notes';
            document.getElementById('taskForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            const pending = loadTasks();
            showLoggedOut();
            document.getElementById('taskInput').value = 'New guest draft';
            finishCreation(new Response(JSON.stringify({ id: 'tasks:late', title: 'Private pending creation', version: 0 }), { headers: { 'Content-Type': 'application/json' } }));
            finish(new Response(JSON.stringify({ items: privateTasks, next_cursor: null, as_of: Date.now() }), { headers: { 'Content-Type': 'application/json' } }));
            await pending;
            return state.user === null && state.tasks.length === 0 &&
                document.querySelectorAll('.task-item').length === 0;
        } finally { window.fetch = originalFetch; }
    }));

    record('logout clears private composer notes and late creation preserves a new guest draft',
        await m.inputValue('#taskNotes') === '' && await m.inputValue('#taskInput') === 'New guest draft' &&
        await m.locator('#taskInput').isEnabled());

    record('logout clears private delivery metadata', await m.locator('#mailDeliveryList li').count() === 0);
    record('logout clears private trash metadata', await m.locator('#trashList li').count() === 0);

    record('no uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));

    // ---------- Desktop layout ----------
    const desktop = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const d = await desktop.newPage();
    await d.goto(BASE, { waitUntil: 'networkidle' });
    record('no horizontal overflow at 1280px',
        await d.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
} finally {
    await browser.close();
}

const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed === 0 ? 0 : 1);
