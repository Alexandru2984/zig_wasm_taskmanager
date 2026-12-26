// Exercise the real effort fields, task authorization/versioning, and guest WASM.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';

const base = new URL(process.env.BASE_URL), database = new URL(process.env.TEST_DB_URL);
for (const target of [base, database]) {
    assert.equal(target.hostname, '127.0.0.1'); assert.equal(target.protocol, 'http:');
    assert.ok(target.port && !['9000', '8010'].includes(target.port));
}
const suffix = randomBytes(6).toString('hex');
const id = (table, name) => `${table}:effort_${suffix}_${name}`;
const hash = value => createHash('sha256').update(value).digest('hex');
const credential = (name, record = id('users', name)) => ({ id: record, token: randomBytes(32).toString('hex'), csrf: randomBytes(32).toString('hex') });
const owner = credential('owner'), member = credential('member'), viewer = credential('viewer'), outside = credential('outside'), legacy = credential('legacy', 'users:effort_legacy');
const workspace = id('workspaces', 'primary'), other = id('workspaces', 'other');

async function sql(body) {
    const response = await fetch(new URL('/sql', database), { method: 'POST', headers: {
        Authorization: `Basic ${Buffer.from('itroot:itpass').toString('base64')}`, Accept: 'application/json',
        'surreal-ns': 'taskmanager_it', 'surreal-db': 'main',
    }, body, signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 200);
    const results = await response.json();
    for (const result of results) assert.equal(result.status, 'OK', String(result.result).slice(0, 180));
    return results.at(-1).result;
}
function session(person) {
    return `CREATE sessions SET user_id=${person.id}, token='${hash(person.token)}', csrf_hash='${hash(person.csrf)}', expires_at=time::now()+1h;`;
}
for (const [name, person] of [['owner', owner], ['member', member], ['viewer', viewer], ['outside', outside]]) {
    await sql(`CREATE ${person.id} SET name='Effort ${name}', email='effort-${suffix}-${name}@example.invalid', password_hash='reset-required', email_verified=true; ${session(person)}`);
}
await sql(session(legacy));
await sql(`CREATE ${workspace} SET name='Effort workspace', owner_id=${owner.id}; CREATE ${other} SET name='Other effort workspace', owner_id=${owner.id}; CREATE workspace_members SET workspace_id=${workspace},user_id=${owner.id},role='owner'; CREATE workspace_members SET workspace_id=${workspace},user_id=${member.id},role='member'; CREATE workspace_members SET workspace_id=${workspace},user_id=${viewer.id},role='viewer'; CREATE workspace_members SET workspace_id=${other},user_id=${owner.id},role='owner';`);

function api(person, path, method = 'GET', body, version, csrf = true) {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
        const req = request(new URL(path, base), { method, localAddress: '127.0.0.18', timeout: 15000, headers: {
            'Content-Type': 'application/json', ...(payload === undefined ? {} : { 'Content-Length': Buffer.byteLength(payload) }),
            ...(version === undefined ? {} : { 'If-Match': `"v${version}"` }),
            ...(person ? { Cookie: `session_token=${person.token}`, ...(csrf ? { 'X-CSRF-Token': person.csrf } : {}) } : {}),
        } }, res => {
            const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('error', reject);
            res.on('end', () => { try { resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()), headers: res.headers }); } catch (error) { reject(error); } });
        });
        req.on('error', reject); req.on('timeout', () => req.destroy(new Error('Fixture timeout'))); req.end(payload);
    });
}
let passed = 0;
async function check(name, run) { await run(); console.log(`PASS ${name}`); passed++; }
const create = body => api(owner, '/api/tasks', 'POST', { workspace_id: workspace, ...body });
const read = (taskId, person = owner) => api(person, `/api/tasks/${taskId}`);
const update = (taskId, body, version, person = owner) => api(person, `/api/tasks/${taskId}`, 'PUT', body, version);
const effort = task => [task.estimate_minutes, task.tracked_minutes];

await check('upgrade reads a preexisting task as zero effort and preserves its data on edit', async () => {
    assert.ok((await sql('SELECT VALUE version FROM schema_migrations;')).includes('021_task_effort'));
    const before = await read('tasks:effort_legacy', legacy); assert.equal(before.status, 200);
    assert.deepEqual(effort(before.data), [0, 0]); assert.equal(before.data.title, 'Existing task');
    const exported = await api(legacy, '/api/export'); assert.equal(exported.status, 200);
    assert.deepEqual(effort(exported.data.tasks.find(row => row.id === before.data.id)), [0, 0]);
    const ordinary = await update(before.data.id, { title: 'Edited old task' }, before.data.version, legacy);
    assert.equal(ordinary.status, 200); assert.deepEqual(effort(ordinary.data), [0, 0]);
    const updated = await update(before.data.id, { estimate_minutes: 45 }, ordinary.data.version, legacy);
    assert.equal(updated.status, 200); assert.deepEqual(effort(updated.data), [45, 0]); assert.equal(updated.data.notes, 'Preserved notes');
});
const taskResponse = await create({ title: 'Estimated work', notes: 'Keep notes', tags: ['effort'], estimate_minutes: 120, tracked_minutes: 30 });
assert.equal(taskResponse.status, 201); const task = taskResponse.data, path = `/api/tasks/${task.id}`;
await check('create, scoped reads, finder and export return the actual effort fields', async () => {
    assert.deepEqual(effort(task), [120, 30]);
    assert.deepEqual(effort((await read(task.id)).data), [120, 30]);
    const page = await api(owner, `/api/tasks?page=1&workspace_id=${workspace}`);
    assert.deepEqual(effort(page.data.items.find(row => row.id === task.id)), [120, 30]);
    const results = await api(owner, '/api/tasks/search', 'POST', { workspace_id: workspace, q: 'Estimated work' });
    assert.equal(results.status, 200); assert.deepEqual(effort(results.data.items.find(row => row.id === task.id)), [120, 30]);
    const exported = await api(owner, '/api/export'); assert.equal(exported.status, 200);
    assert.deepEqual(effort(exported.data.tasks.find(row => row.id === task.id)), [120, 30]);
});
await check('partial edits retain effort, zero clears estimate, and a correction is conditional', async () => {
    const title = await update(task.id, { title: 'Renamed work' }, task.version); assert.equal(title.status, 200); assert.deepEqual(effort(title.data), [120, 30]);
    const estimate = await update(task.id, { estimate_minutes: 0 }, title.data.version); assert.equal(estimate.status, 200); assert.deepEqual(effort(estimate.data), [0, 30]);
    const corrected = await update(task.id, { tracked_minutes: 10 }, estimate.data.version); assert.equal(corrected.status, 200); assert.deepEqual(effort(corrected.data), [0, 10]);
    assert.equal(corrected.headers.etag, `"v${estimate.data.version + 1}"`); assert.equal(corrected.data.notes, 'Keep notes');
    assert.equal((await update(task.id, { tracked_minutes: 99 }, estimate.data.version)).status, 412);
});
await check('negative, fractional, oversized and malformed durations cannot mutate the task', async () => {
    const before = (await read(task.id)).data;
    for (const value of [-1, 525601, 1.25, 1e30, {}, true]) {
        assert.equal((await update(task.id, { tracked_minutes: value }, before.version)).status, 400, JSON.stringify(value));
        assert.equal((await create({ title: 'Invalid estimate', estimate_minutes: value })).status, 400, JSON.stringify(value));
    }
    assert.deepEqual((await read(task.id)).data, before);
    const bounded = await update(task.id, { estimate_minutes: 525600, tracked_minutes: 525600 }, before.version);
    assert.equal(bounded.status, 200); assert.deepEqual(effort(bounded.data), [525600, 525600]);
});
await check('effort changes share task RBAC, CSRF, version checks and the concurrency fence', async () => {
    const before = (await read(task.id)).data;
    assert.equal((await update(task.id, { tracked_minutes: 30 }, before.version, viewer)).status, 403);
    assert.equal((await read(task.id, outside)).status, 404);
    assert.equal((await update(task.id, { tracked_minutes: 30 }, before.version, outside)).status, 403);
    assert.equal((await api(owner, path, 'PUT', { tracked_minutes: 30 }, before.version, false)).status, 403);
    assert.equal((await update(task.id, { tracked_minutes: 30 })).status, 428);
    const results = await Promise.all([update(task.id, { tracked_minutes: 30 }, before.version), update(task.id, { tracked_minutes: 60 }, before.version, member)]);
    assert.equal(results.filter(result => result.status === 200).length, 1);
    assert.ok(results.every(result => [200, 409, 412].includes(result.status)));
    const after = (await read(task.id)).data; assert.equal(after.version, before.version + 1); assert.ok([30, 60].includes(after.tracked_minutes));
});
await check('recurrence carries the estimate into the new occurrence and resets logged time', async () => {
    const response = await create({ title: `Recurring effort ${suffix}`, recurrence: 'daily', due_date: new Date(Date.now() + 86400000 * 2).toISOString().replace(/\.\d{3}Z$/, 'Z'), estimate_minutes: 75, tracked_minutes: 40 });
    assert.equal(response.status, 201); const recurring = response.data;
    assert.equal((await update(recurring.id, { completed: true }, recurring.version)).status, 200);
    const rows = await sql(`SELECT * FROM tasks WHERE workspace_id=${workspace} AND title=${JSON.stringify(recurring.title)};`);
    assert.equal(rows.length, 2);
    assert.deepEqual(effort(rows.find(row => row.id === recurring.id)), [75, 40]);
    assert.deepEqual(effort(rows.find(row => row.id !== recurring.id)), [75, 0]);
});
await check('trash and restore retain tracked time, archive blocks changes', async () => {
    const before = (await read(task.id)).data;
    const deleted = await api(owner, path, 'DELETE', undefined, before.version); assert.equal(deleted.status, 200);
    const restored = await api(owner, `/api/trash/${task.id}`, 'POST', { delete_batch: deleted.data.delete_batch }); assert.equal(restored.status, 200);
    const after = (await read(task.id)).data; assert.deepEqual(effort(after), effort(before));
    await sql(`UPDATE ${workspace} SET archived=true;`);
    try { assert.equal((await update(task.id, { tracked_minutes: 10 }, after.version)).status, 423); assert.deepEqual(effort((await read(task.id, viewer)).data), effort(before)); }
    finally { await sql(`UPDATE ${workspace} SET archived=false;`); }
});
console.log(`${passed}/${passed} effort API checks passed`);

if (process.env.RUN_EFFORT_UI === '1') {
    const { chromium } = await import('playwright-core');
    let executablePath = process.env.CHROME_PATH;
    for (const root of [`${process.env.HOME}/.cache/ms-playwright`, '/ms-playwright']) if (!executablePath && fs.existsSync(root)) {
        for (const dir of fs.readdirSync(root)) for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
            const candidate = `${root}/${dir}/${rel}`; if (fs.existsSync(candidate)) executablePath = candidate;
        }
    }
    const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
    const errors = [], apiPassed = passed;
    const uiTask = (await create({ title: 'Browser effort', estimate_minutes: 120, tracked_minutes: 20 })).data;
    const child = (await create({ title: 'Time subtask', parent_id: uiTask.id })).data;
    async function signed(person, width = 1280) {
        const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 500, hasTouch: width < 500 });
        await context.addCookies([{ name: 'session_token', value: person.token, url: base.origin, httpOnly: true }, { name: 'csrf_token', value: person.csrf, url: base.origin }]);
        const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(ws => localStorage.setItem('workspaceId', ws), workspace);
        await page.goto(base.origin, { waitUntil: 'networkidle' });
        await page.waitForFunction(() => state.user && !state.loading && mainView.data);
        return { context, page };
    }
    async function open(page, taskId) {
        await page.locator(`[data-action="open-effort"][data-id="${taskId}"]`).filter({ visible: true }).click();
        await page.waitForFunction(() => effortContext?.task && !effortContext.loading);
    }
    async function save(page) {
        await page.click('#effortSave'); await page.waitForFunction(() => effortContext && !effortContext.saving && !state.loading);
    }
    async function close(page) { await page.locator('#taskEffortModal .modal-close').click(); await page.waitForSelector('#taskEffortModal', { state: 'hidden' }); }
    try {
        const { context, page } = await signed(owner);
        await check('composer estimate, manual logging, correction and board labels use persisted values', async () => {
            await page.click('#composerToggle'); await page.fill('#taskInput', 'Estimated from composer'); await page.fill('#taskEstimate', '90');
            await page.locator('#taskForm button[type="submit"]').click();
            await page.waitForFunction(() => !state.loading && state.tasks.some(row => row.title === 'Estimated from composer' && row.estimate_minutes === 90));
            await open(page, uiTask.id);
            await page.fill('#effortEstimate', '150'); await page.fill('#effortDuration', '25'); await save(page);
            assert.deepEqual(effort((await read(uiTask.id)).data), [150, 45]);
            await page.selectOption('#effortMode', 'total'); await page.fill('#effortDuration', '35'); await save(page);
            assert.deepEqual(effort((await read(uiTask.id)).data), [150, 35]);
            if (process.env.EFFORT_SCREENSHOT) await page.screenshot({ path: process.env.EFFORT_SCREENSHOT });
            await close(page); await page.evaluate(() => setView('board')); await page.waitForSelector('#board:not(.hidden)');
            assert.match(await page.locator(`#board [data-action="open-effort"][data-id="${uiTask.id}"]`).textContent(), /35m \/ 2h 30m/);
            await open(page, uiTask.id); await close(page); await page.evaluate(() => setView('list'));
        });
        await check('a stale addition rebases only after reviewing the current total', async () => {
            await open(page, uiTask.id); await page.fill('#effortDuration', '10');
            const before = (await read(uiTask.id)).data;
            assert.equal((await update(uiTask.id, { tracked_minutes: 55, estimate_minutes: 180 }, before.version, member)).status, 200);
            await save(page); assert.ok(await page.locator('#effortSave').isDisabled()); assert.equal(await page.inputValue('#effortDuration'), '10');
            await page.click('#effortRefresh'); await page.waitForFunction(() => effortContext && !effortContext.loading && !effortContext.review);
            assert.equal(await page.inputValue('#effortEstimate'), '180'); await save(page);
            assert.deepEqual(effort((await read(uiTask.id)).data), [180, 65]); await close(page);
        });
        await check('lost write response retains the absolute proposed total and cannot replay an addition', async () => {
            await open(page, uiTask.id); await page.fill('#effortDuration', '5');
            const routePattern = `**/api/tasks/${encodeURIComponent(uiTask.id)}`;
            await page.route(routePattern, async route => {
                if (route.request().method() !== 'PUT') return route.continue();
                const response = await route.fetch(); assert.equal(response.status(), 200);
                await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Synthetic lost response"}' });
            });
            await save(page); await page.unroute(routePattern);
            assert.equal(await page.inputValue('#effortMode'), 'total'); assert.equal(await page.inputValue('#effortDuration'), '70');
            await page.click('#effortRefresh'); await page.waitForFunction(() => effortContext && !effortContext.loading && !effortContext.review);
            assert.ok(await page.locator('#effortSave').isDisabled()); assert.equal((await read(uiTask.id)).data.tracked_minutes, 70); await close(page);
        });
        await check('subtask stopwatch produces a pending minute and retains the parent total', async () => {
            await page.locator(`[data-act="show-subtasks"][data-id="${uiTask.id}"]`).click(); await open(page, child.id);
            await page.click('#effortTimerToggle'); await page.waitForFunction(() => effortElapsed(effortContext) > 50);
            await page.click('#effortTimerToggle'); assert.ok(await page.locator('#effortSave').isDisabled());
            await page.click('#effortUseElapsed'); assert.equal(await page.inputValue('#effortDuration'), '1'); await save(page);
            assert.deepEqual(effort((await read(child.id)).data), [0, 1]); assert.equal((await read(uiTask.id)).data.tracked_minutes, 70);
            await page.waitForFunction(() => $('taskEffortModal').contains(document.activeElement)); await close(page);
        });
        await check('workspace navigation confirms a draft and clears private effort state', async () => {
            await open(page, uiTask.id); await page.fill('#effortDuration', '9');
            page.once('dialog', dialog => dialog.dismiss()); await page.evaluate(ws => switchWorkspace(ws), other);
            assert.equal(await page.evaluate(() => state.currentWorkspaceId), workspace); assert.equal(await page.inputValue('#effortDuration'), '9');
            page.once('dialog', dialog => dialog.accept()); await page.evaluate(ws => switchWorkspace(ws), other);
            assert.equal(await page.evaluate(() => effortContext), null); assert.equal(await page.locator('#effortTaskTitle').textContent(), '');
            await context.close();
        });
        await check('viewers can read time and revoked membership clears the open panel', async () => {
            const view = await signed(viewer, 390); await open(view.page, uiTask.id);
            assert.equal(await view.page.locator('#effortLogged').textContent(), '1h 10m'); assert.ok(await view.page.locator('#effortForm').isHidden());
            await sql(`DELETE workspace_members WHERE user_id=${viewer.id} AND workspace_id=${workspace};`);
            await view.page.click('#effortRefresh'); await view.page.waitForSelector('#taskEffortModal', { state: 'hidden' });
            assert.equal(await view.page.locator('#effortTaskTitle').textContent(), ''); assert.equal(await view.page.locator('#effortLogged').textContent(), '');
            assert.equal(await view.page.evaluate(() => $('effortProgress').max), 1);
            await view.context.close();
        });
        await check('guest accounting survives reload and ordinary task edits in the WASM store on a phone', async () => {
            const guest = await browser.newContext({ viewport: { width: 320, height: 900 }, isMobile: true, hasTouch: true });
            const phone = await guest.newPage(); phone.on('pageerror', error => errors.push(error.message));
            await phone.addInitScript(() => { if (!localStorage.getItem('localTasks')) localStorage.setItem('localTasks', JSON.stringify([{ title: 'Old guest task', completed: false, due_date: null, priority: 'normal', tags: ['old'], notes: 'Guest notes' }])); });
            await phone.goto(base.origin, { waitUntil: 'networkidle' }); await phone.waitForFunction(() => wasmReady() && state.tasks.length === 1);
            const guestId = await phone.evaluate(() => state.tasks[0].id); await open(phone, guestId);
            await phone.fill('#effortEstimate', '60'); await phone.fill('#effortDuration', '25'); await save(phone);
            assert.equal(await phone.evaluate(id => wasm.getTaskTracked(id), guestId), 25);
            assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && $('taskEffortModal').querySelector('.modal-content').scrollWidth <= innerWidth + 1));
            if (process.env.EFFORT_MOBILE_SCREENSHOT) await phone.screenshot({ path: process.env.EFFORT_MOBILE_SCREENSHOT });
            await close(phone); await phone.locator(`[data-act="edit"][data-id="${guestId}"]`).click(); await phone.fill('.task-edit [data-field="title"]', 'Guest renamed'); await phone.locator('.task-edit button[type="submit"]').click();
            await phone.reload({ waitUntil: 'networkidle' }); await phone.waitForFunction(() => wasmReady() && state.tasks.some(task => task.title === 'Guest renamed'));
            const after = await phone.evaluate(() => state.tasks[0]); assert.deepEqual(effort(after), [60, 25]); assert.equal(after.notes, 'Guest notes');
            assert.ok((await phone.evaluate(() => tasksAsCsv())).includes('estimate_minutes,tracked_minutes'));
            assert.equal(await phone.evaluate(id => wasm.setTaskEffort(id, 525601, 0), after.id), 0);
            await open(phone, after.id);
            await phone.evaluate(() => {
                const setItem = Storage.prototype.setItem;
                Storage.prototype.setItem = function(key, value) { if (key === 'localTasks') throw new DOMException('Synthetic quota failure', 'QuotaExceededError'); return setItem.call(this, key, value); };
            });
            await phone.fill('#effortDuration', '5'); await save(phone);
            assert.match(await phone.locator('#effortStatus').textContent(), /this session.*storage is unavailable/);
            assert.equal(await phone.evaluate(id => wasm.getTaskTracked(id), after.id), 30);
            await guest.close();
        });
        await check('guest storage fallback persists effort without WASM', async () => {
            const fallback = await browser.newContext();
            const local = await fallback.newPage(); local.on('pageerror', error => errors.push(error.message));
            await local.route('**/app.wasm*', route => route.abort());
            await local.addInitScript(() => { if (!localStorage.getItem('localTasks')) localStorage.setItem('localTasks', JSON.stringify([{ title: 'Fallback task', completed: false, due_date: null, priority: 'normal', tags: [], notes: '' }])); });
            await local.goto(base.origin, { waitUntil: 'networkidle' }); await local.waitForFunction(() => !wasmReady() && state.tasks.length === 1);
            await open(local, 0); await local.fill('#effortEstimate', '100'); await local.fill('#effortDuration', '15'); await save(local); await close(local);
            await local.reload({ waitUntil: 'networkidle' }); await local.waitForFunction(() => state.tasks.length === 1);
            assert.deepEqual(effort(await local.evaluate(() => state.tasks[0])), [100, 15]);
            await fallback.close();
        });
        assert.deepEqual(errors, []);
        console.log(`${passed - apiPassed}/${passed - apiPassed} effort browser workflows passed`);
    } finally { await browser.close(); }
}
