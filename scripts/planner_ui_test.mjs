// Real browser workflows against a disposable loopback app and database.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';

const base = new URL(process.env.BASE_URL);
const database = new URL(process.env.TEST_DB_URL);
for (const target of [base, database]) {
    assert.equal(target.hostname, '127.0.0.1'); assert.equal(target.protocol, 'http:');
    assert.ok(target.port && !['9000', '8010'].includes(target.port));
}
const suffix = randomBytes(6).toString('hex');
const id = (table, name) => `${table}:planner_${suffix}_${name}`;
const hash = value => createHash('sha256').update(value).digest('hex');
const credential = name => ({ id: id('users', name), token: randomBytes(32).toString('hex'), csrf: randomBytes(32).toString('hex') });
const owner = credential('owner'), viewer = credential('viewer');
const workspace = id('workspaces', 'primary'), foreign = id('workspaces', 'foreign');

async function sql(body) {
    const response = await fetch(new URL('/sql', database), { method: 'POST', headers: {
        Authorization: `Basic ${Buffer.from('itroot:itpass').toString('base64')}`, Accept: 'application/json',
        'surreal-ns': 'taskmanager_it', 'surreal-db': 'main',
    }, body, signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 200);
    for (const result of await response.json()) assert.equal(result.status, 'OK', String(result.result).slice(0, 180));
}

for (const [name, person] of [['owner', owner], ['viewer', viewer]]) {
    await sql(`CREATE ${person.id} SET name='Planner ${name}', email='planner-${suffix}-${name}@example.invalid', password_hash='reset-required', email_verified=true; CREATE sessions SET user_id=${person.id}, token='${hash(person.token)}', csrf_hash='${hash(person.csrf)}', expires_at=time::now()+1h;`);
}
await sql(`CREATE ${workspace} SET name='Planner workspace', owner_id=${owner.id}; CREATE ${foreign} SET name='Other planner workspace', owner_id=${owner.id}; CREATE workspace_members SET workspace_id=${workspace}, user_id=${owner.id}, role='owner'; CREATE workspace_members SET workspace_id=${workspace}, user_id=${viewer.id}, role='viewer'; CREATE workspace_members SET workspace_id=${foreign}, user_id=${owner.id}, role='owner';`);

// Pick next month, well away from month/year boundaries and the current time.
const now = new Date();
const future = day => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, day, 11));
const key = date => date.toISOString().slice(0, 10);
const first = key(future(10)), late = key(future(20)), moved = key(future(22)), conflictDay = key(future(24));
const create = (name, title, scope, due, parent = null) => `CREATE ${id('tasks', name)} SET user_id=${owner.id}, workspace_id=${scope}, title=${JSON.stringify(title)}, due_date=${due ? `d'${due.toISOString()}'` : 'NONE'}, parent_id=${parent || 'NONE'};`;
const rows = Array.from({ length: 51 }, (_, n) => create(`row${String(n).padStart(2, '0')}`, `Planning task ${n}`, workspace, future(10)));
rows.push(create('parent', 'Project milestone', workspace, future(14)), create('child', 'Plan a subtask', workspace, future(15), id('tasks', 'parent')),
    create('late', 'Move this deadline', workspace, future(20)), create('undated', 'Unscheduled signed-in task', workspace, null),
    create('completed', 'Completed planning task', workspace, future(18)), create('foreign', 'Foreign calendar marker', foreign, future(10)),
    `UPDATE ${id('tasks', 'completed')} SET completed=true, status='done';`);
await sql(`BEGIN TRANSACTION; ${rows.join('')} COMMIT TRANSACTION;`);

function findChrome() {
    if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
    for (const root of [`${process.env.HOME}/.cache/ms-playwright`, '/ms-playwright']) {
        if (!fs.existsSync(root)) continue;
        for (const dir of fs.readdirSync(root)) for (const rel of ['chrome-linux/chrome', 'chrome-linux64/chrome']) {
            const path = `${root}/${dir}/${rel}`; if (fs.existsSync(path)) return path;
        }
    }
}

const chromiumBrowser = await chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'] });
let passed = 0;
async function check(name, run) { await run(); console.log(`PASS ${name}`); passed++; }
async function waitPlan(page) { await page.waitForFunction(() => planner.loaded && !planner.loading && !planner.saving, null, { timeout: 15000 }); }
async function jump(page, value) { await page.fill('#plannerJumpDate', value); await page.waitForFunction(day => planner.anchor === day, value); await waitPlan(page); }
async function signedContext(person, width = 1280) {
    const ctx = await chromiumBrowser.newContext({ viewport: { width, height: 900 }, timezoneId: 'Europe/Bucharest', isMobile: width < 500, hasTouch: width < 500 });
    await ctx.addCookies([{ name: 'session_token', value: person.token, url: base.origin, httpOnly: true }, { name: 'csrf_token', value: person.csrf, url: base.origin }]);
    const page = await ctx.newPage();
    await page.addInitScript(ws => localStorage.setItem('workspaceId', ws), workspace);
    await page.goto(base.origin, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => state.user && !state.loading && mainView.data);
    return { ctx, page };
}

try {
    const { ctx, page } = await signedContext(owner);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await check('month planner queries the selected period independently of the main page', async () => {
        await page.click('#openPlanner'); await waitPlan(page); await jump(page, first);
        assert.equal(await page.evaluate(() => planner.mode), 'month');
        assert.ok([28, 35, 42].includes(await page.locator('.planner-day-cell').count()));
        assert.equal(await page.evaluate(() => planner.rows.length), 50);
        assert.ok((await page.locator('#plannerStatus').textContent()).includes('More tasks available'));
        assert.ok(await page.evaluate(() => state.tasks.length <= 50));
        assert.equal(await page.locator('#plannerNextPage').isEnabled(), true);
        assert.ok(!(await page.locator('#plannerModal').textContent()).includes('Foreign calendar marker'));
        // A date beyond the loaded page can be queried directly, without
        // pretending that its empty month cell is an empty day.
        await page.click(`[data-planner-day-select="${late}"]`);
        assert.ok((await page.locator('#plannerAgendaItems').textContent()).includes('No tasks on this page'));
        await page.click('#plannerOpenDay'); await waitPlan(page);
        assert.equal(await page.evaluate(() => planner.mode), 'day');
        assert.ok((await page.locator('#plannerAgendaItems').textContent()).includes('Move this deadline'));
        await page.click('[data-planner-mode="month"]'); await waitPlan(page);
        await page.click('#plannerNextPage'); await waitPlan(page);
        assert.equal(await page.evaluate(() => planner.page), 1);
        assert.ok((await page.locator('#plannerModal').textContent()).includes('Move this deadline'));
        assert.ok(await page.evaluate(() => planner.rows.some(task => task.parent_id && task.title === 'Plan a subtask')));
    });

    await check('dragging a scheduled task changes its real deadline and preserves local time', async () => {
        const taskId = id('tasks', 'late');
        const before = await page.evaluate(id => planner.rows.find(task => task.id === id), taskId);
        const source = page.locator(`.planner-event[data-planner-task="${taskId}"]`);
        const target = page.locator(`.planner-day-cell[data-drop-day="${moved}"]`);
        await source.dragTo(target); await waitPlan(page);
        assert.ok((await page.locator('#plannerNotice').textContent()).includes('Deadline updated'));
        const after = await page.evaluate(async id => (await api(`/api/tasks/${encodeURIComponent(id)}`)).data, taskId);
        assert.equal(key(new Date(after.due_date)), moved);
        assert.equal(after.due_date.slice(11, 16), before.due_date.slice(11, 16));
        assert.ok(after.version > before.version);
    });

    await check('rescheduling a stale task retains the proposed date and requires explicit review', async () => {
        const taskId = id('tasks', 'row00');
        await page.click(`[data-planner-day-select="${first}"]`);
        await page.click(`[data-plan-action="reschedule"][data-task="${taskId}"]`);
        const value = `${conflictDay}T09:30`;
        await page.fill('#plannerDueInput', value);
        await sql(`UPDATE ${taskId} SET title='Other tab renamed this task', version=(version ?? 0)+1;`);
        await page.click('#plannerSaveDate');
        await page.waitForFunction(() => planner.edit?.conflict && !planner.saving);
        assert.equal(await page.inputValue('#plannerDueInput'), value);
        assert.ok(await page.locator('#plannerSaveDate').isDisabled());
        await page.click('#plannerReviewDate');
        await page.waitForFunction(() => planner.edit && !planner.edit.conflict && !planner.reviewing);
        assert.ok((await page.locator('#plannerEditTitle').textContent()).includes('Other tab renamed'));
        assert.equal(await page.inputValue('#plannerDueInput'), value);
        await page.click('#plannerSaveDate'); await waitPlan(page);
        const after = await page.evaluate(async id => (await api(`/api/tasks/${encodeURIComponent(id)}`)).data, taskId);
        assert.equal(after.title, 'Other tab renamed this task');
        assert.equal(key(new Date(after.due_date)), conflictDay);
        assert.equal(await page.locator('#plannerEditTitle').textContent(), '');
        assert.equal(await page.inputValue('#plannerDueInput'), '');
    });

    await check('week and unscheduled views use their own server filters', async () => {
        await page.click('[data-planner-mode="week"]'); await waitPlan(page);
        assert.equal(await page.locator('.planner-agenda-day').count(), 7);
        await page.click('[data-planner-mode="month"]'); await waitPlan(page);
        await page.selectOption('#plannerFilter', 'done'); await waitPlan(page);
        assert.equal(await page.evaluate(() => planner.rows.length), 1);
        assert.equal(await page.evaluate(() => planner.rows[0].title), 'Completed planning task');
        await page.selectOption('#plannerFilter', 'all'); await waitPlan(page);
        await page.click('[data-planner-mode="unscheduled"]'); await waitPlan(page);
        assert.equal(await page.evaluate(() => planner.rows.length), 1);
        assert.ok((await page.locator('#plannerAgendaItems').textContent()).includes('Unscheduled signed-in task'));
        await page.click('[data-plan-action="reschedule"]');
        await page.fill('#plannerDueInput', `${late}T12:15`); await page.click('#plannerSaveDate'); await waitPlan(page);
        assert.equal(await page.evaluate(() => planner.rows.length), 0);
    });
    if (process.env.PLANNER_SCREENSHOT) {
        await page.click('[data-planner-mode="month"]'); await waitPlan(page); await jump(page, first);
        await page.screenshot({ path: process.env.PLANNER_SCREENSHOT });
    }
    await check('workspace navigation protects a date draft and clears the previous planner', async () => {
        await page.click('[data-planner-mode="month"]'); await waitPlan(page); await jump(page, first);
        await page.click(`[data-planner-day-select="${first}"]`);
        await page.click(`[data-plan-action="reschedule"][data-task="${id('tasks', 'row01')}"]`);
        await page.fill('#plannerDueInput', `${late}T10:00`);
        page.once('dialog', dialog => dialog.dismiss());
        await page.evaluate(ws => switchWorkspace(ws), foreign);
        assert.equal(await page.evaluate(() => state.currentWorkspaceId), workspace);
        assert.equal(await page.inputValue('#plannerDueInput'), `${late}T10:00`);
        page.once('dialog', dialog => dialog.accept());
        await page.evaluate(ws => switchWorkspace(ws), foreign);
        assert.ok(await page.locator('#plannerModal').isHidden());
        assert.equal(await page.evaluate(() => planner.rows.length), 0);
        assert.equal(await page.locator('#plannerEditTitle').textContent(), '');
        await page.click('#openPlanner'); await waitPlan(page); await jump(page, first);
        assert.equal(await page.evaluate(() => planner.rows.length), 1);
        assert.equal(await page.evaluate(() => planner.rows[0].title), 'Foreign calendar marker');
    });
    assert.deepEqual(errors, []); await ctx.close();

    const viewed = await signedContext(viewer);
    await check('viewers see only their workspace and cannot offer a date mutation', async () => {
        await viewed.page.click('#openPlanner'); await waitPlan(viewed.page); await jump(viewed.page, first);
        assert.equal(await viewed.page.locator('[data-plan-action="reschedule"]').count(), 0);
        assert.equal(await viewed.page.locator('[data-planner-task][draggable="true"]').count(), 0);
        assert.ok(!(await viewed.page.locator('#plannerModal').textContent()).includes('Foreign calendar marker'));
        await sql(`DELETE workspace_members WHERE workspace_id=${workspace} AND user_id=${viewer.id};`);
        await viewed.page.click('#plannerRefresh');
        await viewed.page.waitForFunction(() => !planner.loading && !!planner.error);
        assert.equal(await viewed.page.evaluate(() => planner.rows.length), 0);
        assert.equal(await viewed.page.locator('[data-planner-task]').count(), 0);
    });
    await viewed.ctx.close();

    const phone = await chromiumBrowser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: 'Europe/Bucharest' });
    const mobile = await phone.newPage();
    await mobile.goto(base.origin, { waitUntil: 'networkidle' });
    await mobile.waitForFunction(() => wasmReady());
    await check('guest scheduling uses WebAssembly and works on a phone', async () => {
        await mobile.click('#composerToggle'); await mobile.fill('#taskInput', 'Guest planning task');
        await mobile.selectOption('#taskPriority', 'high'); await mobile.fill('#taskNotes', 'Keep these notes');
        await mobile.fill('#taskTags', 'offline, plan'); await mobile.fill('#taskEstimate', '90'); await mobile.click('#taskForm button[type=submit]');
        await mobile.waitForSelector('.task-item');
        await mobile.click('#openPlanner'); await waitPlan(mobile);
        assert.equal(await mobile.evaluate(() => planner.mode), 'week');
        await mobile.click('[data-planner-mode="unscheduled"]'); await waitPlan(mobile);
        await mobile.click('[data-plan-action="reschedule"]');
        await mobile.fill('#plannerDueInput', `${late}T12:15`); await mobile.click('#plannerSaveDate'); await waitPlan(mobile);
        assert.equal(await mobile.evaluate(() => planner.rows.length), 0);
        await mobile.click('[data-planner-mode="month"]'); await waitPlan(mobile); await jump(mobile, late);
        assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        assert.ok(await mobile.locator('.planner-modal-content').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        await mobile.click(`[data-planner-day-select="${late}"]`);
        assert.ok((await mobile.locator('#plannerAgendaItems').textContent()).includes('Guest planning task'));
        await mobile.reload({ waitUntil: 'networkidle' }); await mobile.waitForFunction(() => wasmReady());
        assert.ok(await mobile.evaluate(day => getAnonTasks().some(task => task.title === 'Guest planning task' && plannerLocalDateTime(task.due_date) === `${day}T12:15` && task.priority === 'high' && task.notes === 'Keep these notes' && task.tags.includes('plan') && task.estimate_minutes === 90), late));
        await mobile.click('#openPlanner'); await waitPlan(mobile); await jump(mobile, late);
        await mobile.click('[data-planner-mode="day"]'); await waitPlan(mobile);
        await mobile.click('[data-plan-action="reschedule"]'); await mobile.click('#plannerClearDate'); await waitPlan(mobile);
        await mobile.click('[data-planner-mode="unscheduled"]'); await waitPlan(mobile);
        assert.ok((await mobile.locator('#plannerAgendaItems').textContent()).includes('Guest planning task'));
    });
    await phone.close();
} finally { await chromiumBrowser.close(); }
console.log(`${passed}/${passed} planner browser workflows passed`);
