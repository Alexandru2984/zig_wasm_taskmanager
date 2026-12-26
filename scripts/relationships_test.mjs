// Real dependency graph, milestone, migration and browser checks on loopback.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import fs from 'node:fs';

const base = new URL(process.env.BASE_URL), database = new URL(process.env.TEST_DB_URL);
for (const target of [base, database]) {
    assert.equal(target.hostname, '127.0.0.1'); assert.equal(target.protocol, 'http:');
    assert.ok(target.port && !['9000', '8010'].includes(target.port));
}
const suffix = randomBytes(6).toString('hex');
const id = (table, name) => `${table}:relationship_${suffix}_${name}`;
const hash = value => createHash('sha256').update(value).digest('hex');
const credential = (name, record = id('users', name)) => ({ id: record, token: randomBytes(32).toString('hex'), csrf: randomBytes(32).toString('hex') });
const owner = credential('owner'), member = credential('member'), viewer = credential('viewer'), outside = credential('outside'), legacy = credential('legacy', 'users:relationship_legacy');
const workspace = id('workspaces', 'primary'), other = id('workspaces', 'other');

async function sql(body) {
    const response = await fetch(new URL('/sql', database), { method: 'POST', headers: {
        Authorization: `Basic ${Buffer.from('itroot:itpass').toString('base64')}`, Accept: 'application/json', 'surreal-ns': 'taskmanager_it', 'surreal-db': 'main',
    }, body, signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 200);
    const results = await response.json();
    for (const result of results) assert.equal(result.status, 'OK', String(result.result).slice(0, 180));
    return results.at(-1).result;
}
function session(person) { return `CREATE sessions SET user_id=${person.id}, token='${hash(person.token)}', csrf_hash='${hash(person.csrf)}', expires_at=time::now()+1h;`; }
for (const [name, person] of [['owner', owner], ['member', member], ['viewer', viewer], ['outside', outside]]) {
    await sql(`CREATE ${person.id} SET name='Relationship ${name}', email='relationship-${suffix}-${name}@example.invalid', password_hash='reset-required', email_verified=true; ${session(person)}`);
}
await sql(session(legacy));
await sql(`CREATE ${workspace} SET name='Dependency workspace', owner_id=${owner.id}; CREATE ${other} SET name='Other dependency workspace', owner_id=${owner.id}; CREATE workspace_members SET workspace_id=${workspace},user_id=${owner.id},role='owner'; CREATE workspace_members SET workspace_id=${workspace},user_id=${member.id},role='member'; CREATE workspace_members SET workspace_id=${workspace},user_id=${viewer.id},role='viewer'; CREATE workspace_members SET workspace_id=${other},user_id=${owner.id},role='owner';`);
function api(person, path, method = 'GET', body, version, csrf = true) {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
        const req = request(new URL(path, base), { method, localAddress: '127.0.0.19', timeout: 30000, headers: {
            'Content-Type': 'application/json', ...(payload === undefined ? {} : { 'Content-Length': Buffer.byteLength(payload) }),
            ...(version === undefined ? {} : { 'If-Match': `"v${version}"` }), ...(person ? { Cookie: `session_token=${person.token}`, ...(csrf ? { 'X-CSRF-Token': person.csrf } : {}) } : {}),
        } }, res => { const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('error', reject); res.on('end', () => { try { resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()), headers: res.headers }); } catch (error) { reject(error); } }); });
        req.on('error', reject); req.on('timeout', () => req.destroy(new Error('Fixture timeout'))); req.end(payload);
    });
}
let passed = 0;
async function check(name, run) { await run(); console.log(`PASS ${name}`); passed++; }
const create = async (body, person = owner) => { const response = await api(person, '/api/tasks', 'POST', { workspace_id: workspace, ...body }); assert.equal(response.status, 201, JSON.stringify(response.data)); return response.data; };
const read = (taskId, person = owner) => api(person, `/api/tasks/${taskId}`);
const relations = (taskId, person = owner) => api(person, `/api/tasks/${taskId}/relationships`);
const update = (taskId, body, version, person = owner) => api(person, `/api/tasks/${taskId}`, 'PUT', body, version);
async function patch(taskId, body, person = owner) { const before = await read(taskId, person); assert.equal(before.status, 200); return update(taskId, body, before.data.version, person); }
const links = task => task.prerequisite_ids;

await check('pre-migration rows remain readable, writable and exportable without a backfill', async () => {
    assert.ok((await sql('SELECT VALUE version FROM schema_migrations;')).includes('022_task_relationships'));
    const before = await read('tasks:relationship_legacy', legacy); assert.equal(before.status, 200); assert.equal(before.data.milestone, false); assert.deepEqual(links(before.data), []);
    const exported = await api(legacy, '/api/export'); assert.equal(exported.status, 200); assert.deepEqual(links(exported.data.tasks.find(row => row.id === before.data.id)), []);
    const result = await update(before.data.id, { milestone: true }, before.data.version, legacy); assert.equal(result.status, 200); assert.equal(result.data.notes, 'Preserved notes'); assert.equal(result.data.milestone, true);
    assert.deepEqual((await relations(before.data.id, legacy)).data.prerequisites, []);
});
const prerequisite = await create({ title: 'Unfinished prerequisite' });
const completed = await create({ title: 'Finished prerequisite', status: 'done' });
const milestone = await create({ title: 'Release milestone', milestone: true, prerequisite_ids: [prerequisite.id, completed.id] });
const foreign = await create({ title: 'Foreign prerequisite', workspace_id: other });
await check('milestones return true scoped progress, direct prerequisite details and exports', async () => {
    assert.equal(milestone.milestone, true); assert.deepEqual(links(milestone), [prerequisite.id, completed.id]);
    const response = await relations(milestone.id, viewer); assert.equal(response.status, 200); assert.deepEqual(response.data.prerequisites.map(row => row.id).sort(), [prerequisite.id, completed.id].sort());
    const found = await api(owner, '/api/tasks/search', 'POST', { workspace_id: workspace, milestones_only: true, sort: 'due_asc' });
    assert.equal(found.status, 200, JSON.stringify(found.data)); assert.equal(found.data.items.length, 1); assert.equal(found.data.items[0].id, milestone.id); assert.equal(found.data.items[0].prerequisites_done, 1);
    const exported = await api(owner, '/api/export'); assert.equal(exported.status, 200); assert.deepEqual(links(exported.data.tasks.find(row => row.id === milestone.id)), links(milestone));
    assert.equal((await relations(milestone.id, outside)).status, 404); assert.equal((await relations(milestone.id, null)).status, 401);
});
await check('completion obeys prerequisites on create, status, explicit completion and bodyless toggle', async () => {
    for (const body of [{ completed: true }, { status: 'done' }, undefined]) assert.equal((await update(milestone.id, body, milestone.version)).status, 422);
    assert.equal((await api(owner, '/api/tasks', 'POST', { workspace_id: workspace, title: 'Blocked create', status: 'done', prerequisite_ids: [prerequisite.id] })).status, 422);
    assert.equal((await read(milestone.id)).data.version, milestone.version);
    assert.equal((await patch(prerequisite.id, { completed: true })).status, 200);
    const done = await patch(milestone.id, { status: 'done' }); assert.equal(done.status, 200); assert.equal(done.data.completed, true);
    assert.equal((await patch(prerequisite.id, { completed: false })).status, 200);
    assert.equal((await read(milestone.id)).data.completed, true);
    assert.equal((await patch(milestone.id, { completed: false })).status, 200);
    assert.equal((await patch(milestone.id, { completed: true })).status, 422);
});
await check('invalid, foreign, duplicate, self and transitive prerequisites fail without mutation', async () => {
    const before = (await read(prerequisite.id)).data;
    for (const [requested, expected] of [[[prerequisite.id], 422], [[milestone.id], 422], [[foreign.id], 400], [[id('tasks', 'missing')], 400], [[completed.id, completed.id], 400], [['users:invalid'], 400], [Array.from({ length: 13 }, (_, n) => id('tasks', `n${n}`)), 400]]) {
        assert.equal((await update(prerequisite.id, { prerequisite_ids: requested }, before.version)).status, expected, JSON.stringify(requested));
    }
    assert.deepEqual((await read(prerequisite.id)).data, before);
    assert.equal((await update(prerequisite.id, { prerequisite_ids: [completed.id] }, before.version, viewer)).status, 403);
    assert.equal((await api(owner, `/api/tasks/${prerequisite.id}`, 'PUT', { prerequisite_ids: [completed.id] }, before.version, false)).status, 403);
    assert.equal((await update(prerequisite.id, { prerequisite_ids: [completed.id] })).status, 428);
    await sql(`UPDATE ${workspace} SET archived=true;`);
    try { assert.equal((await update(prerequisite.id, { prerequisite_ids: [completed.id] }, before.version)).status, 423); assert.equal((await relations(milestone.id, viewer)).status, 200); }
    finally { await sql(`UPDATE ${workspace} SET archived=false;`); }
});
await check('concurrent inverse edges cannot commit a cycle and stale drafts cannot overwrite links', async () => {
    const a = await create({ title: 'Concurrent A' }), b = await create({ title: 'Concurrent B' });
    const results = await Promise.all([update(a.id, { prerequisite_ids: [b.id] }, a.version), update(b.id, { prerequisite_ids: [a.id] }, b.version, member)]);
    assert.equal(results.filter(result => result.status === 200).length, 1); assert.ok(results.every(result => [200, 409, 422].includes(result.status)));
    const afterA = (await read(a.id)).data, afterB = (await read(b.id)).data;
    assert.equal(links(afterA).length + links(afterB).length, 1);
    const loser = links(afterA).length ? afterB : afterA, winner = links(afterA).length ? afterA : afterB;
    assert.equal((await update(loser.id, { prerequisite_ids: [winner.id] }, loser.version)).status, 422);
    assert.equal((await update(winner.id, { prerequisite_ids: [] }, winner.version - 1)).status, 412);
});
await check('trash retains dependencies, restore makes them available, and cycles through trash fail', async () => {
    const c = await create({ title: 'Restore prerequisite C' }), b = await create({ title: 'Restore prerequisite B', prerequisite_ids: [c.id] }), a = await create({ title: 'Blocked task A', prerequisite_ids: [b.id] });
    const deleted = await api(owner, `/api/tasks/${b.id}`, 'DELETE', undefined, b.version); assert.equal(deleted.status, 200);
    const current = await relations(a.id); assert.deepEqual(links(current.data.task), [b.id]); assert.deepEqual(current.data.prerequisites, []);
    assert.equal((await patch(c.id, { prerequisite_ids: [a.id] })).status, 422);
    assert.equal((await patch(a.id, { completed: true })).status, 422);
    assert.equal((await api(owner, `/api/trash/${b.id}`, 'POST', { delete_batch: deleted.data.delete_batch })).status, 200);
    assert.equal((await relations(a.id)).data.prerequisites[0].id, b.id);
    assert.equal((await patch(a.id, { prerequisite_ids: [] })).status, 200);
    assert.equal((await patch(a.id, { completed: true })).status, 200);
});
await check('milestone pagination and bounded traversal respect workspace scope', async () => {
    const rows = Array.from({ length: 35 }, (_, n) => `CREATE ${id('tasks', `chain${n}`)} SET workspace_id=${other}, user_id=${owner.id}, title='Chain ${n}', milestone=true, prerequisite_ids=${n ? `[${id('tasks', `chain${n-1}`)}]` : '[]'};`);
    await sql(`BEGIN TRANSACTION; ${rows.join('')} COMMIT TRANSACTION;`);
    const page = await api(owner, '/api/tasks/search', 'POST', { workspace_id: other, milestones_only: true, sort: 'title', limit: 3 });
    assert.equal(page.status, 200); assert.equal(page.data.items.length, 3); assert.ok(page.data.next_cursor);
    const next = await api(owner, '/api/tasks/search', 'POST', { workspace_id: other, milestones_only: true, sort: 'title', limit: 3, cursor: page.data.next_cursor, as_of: page.data.as_of });
    assert.equal(next.status, 200); assert.ok(next.data.items.every(row => row.milestone && row.workspace_id === other && !page.data.items.some(old => old.id === row.id)));
    assert.equal((await api(owner, '/api/tasks/search', 'POST', { workspace_id: other, sort: 'title', limit: 3, cursor: page.data.next_cursor, as_of: page.data.as_of })).status, 400);
    assert.equal((await patch(foreign.id, { prerequisite_ids: [id('tasks', 'chain34')] })).status, 422);
    assert.equal((await patch(id('tasks', 'chain34'), { prerequisite_ids: [] })).status, 200);
});
await check('recurring milestones retain their marker but new occurrences start without old links', async () => {
    const response = await create({ title: `Recurring milestone ${suffix}`, milestone: true, prerequisite_ids: [completed.id], recurrence: 'daily', due_date: new Date(Date.now() + 86400000 * 2).toISOString().replace(/\.\d{3}Z$/, 'Z'), estimate_minutes: 20 });
    assert.equal((await patch(response.id, { completed: true })).status, 200);
    const rows = await sql(`SELECT * FROM tasks WHERE workspace_id=${workspace} AND title=${JSON.stringify(response.title)};`);
    assert.equal(rows.length, 2); const successor = rows.find(row => row.id !== response.id);
    assert.equal(successor.milestone, true); assert.deepEqual(links(successor), []); assert.equal(successor.estimate_minutes, 20);
});
await check('permanent account removal clears inbound links and invalidates dependent task versions', async () => {
    const password = `Aa1${randomBytes(24).toString('hex')}`, email = `relationship-seed-${suffix}@example.invalid`;
    assert.equal((await api(null, '/api/auth/signup', 'POST', { email, password, name: 'Temporary relationship fixture' })).status, 201);
    const passwordHash = (await sql(`SELECT password_hash FROM users WHERE email=${JSON.stringify(email)};`))[0].password_hash;
    const departing = credential('departing');
    await sql(`CREATE ${departing.id} SET name='Departing fixture', email='departing-${suffix}@example.invalid', password_hash=${JSON.stringify(passwordHash)}, email_verified=true; ${session(departing)} CREATE workspace_members SET workspace_id=${workspace},user_id=${departing.id},role='member';`);
    const authored = await create({ title: 'Departing prerequisite' }, departing), dependent = await create({ title: 'Retained dependent', prerequisite_ids: [authored.id] });
    assert.equal((await api(departing, '/api/account', 'DELETE', { password })).status, 200);
    const after = (await read(dependent.id)).data; assert.deepEqual(links(after), []); assert.ok(after.version > dependent.version);
    assert.equal((await read(authored.id)).status, 404);
});
console.log(`${passed}/${passed} relationship API checks passed`);

if (process.env.RUN_RELATIONSHIPS_UI === '1') {
    const { chromium } = await import('playwright-core'); let executablePath = process.env.CHROME_PATH;
    for (const root of [`${process.env.HOME}/.cache/ms-playwright`, '/ms-playwright']) if (!executablePath && fs.existsSync(root)) for (const dir of fs.readdirSync(root)) for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome']) { const candidate = `${root}/${dir}/${rel}`; if (fs.existsSync(candidate)) executablePath = candidate; }
    const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
    const errors = [], apiPassed = passed;
    const uiPending = await create({ title: 'UI prerequisite pending' }), uiDone = await create({ title: 'UI prerequisite finished', status: 'done' });
    const uiExtra = await create({ title: 'UI prerequisite extra' });
    async function signed(person, width = 1280) {
        const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 500, hasTouch: width < 500 });
        await context.addCookies([{ name: 'session_token', value: person.token, url: base.origin, httpOnly: true }, { name: 'csrf_token', value: person.csrf, url: base.origin }]);
        const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(ws => localStorage.setItem('workspaceId', ws), workspace);
        await page.goto(base.origin, { waitUntil: 'networkidle' }); await page.waitForFunction(() => state.user && !state.loading && mainView.data);
        return { context, page };
    }
    async function open(page, taskId) {
        await page.locator(`[data-action="open-relationships"][data-id="${taskId}"]`).filter({ visible: true }).click();
        await page.waitForFunction(() => relationshipContext?.task && !relationshipContext.loading);
    }
    async function find(page, query) { await page.fill('#relationshipQuery', query); await page.click('#relationshipSearch'); await page.waitForFunction(() => relationshipContext?.searched && !relationshipContext.searching); }
    async function add(page, taskId) { await page.click(`#relationshipCandidates [data-relationship-action="add"][data-id="${taskId}"]`); }
    async function save(page) { await page.click('#relationshipSave'); await page.waitForFunction(() => relationshipContext && !relationshipContext.saving && !relationshipContext.loading && !state.loading); }
    async function close(page) { await page.locator('#taskRelationshipsModal .modal-close').click(); await page.waitForSelector('#taskRelationshipsModal', { state: 'hidden' }); }
    try {
        const { context, page } = await signed(owner); let uiMilestone;
        await check('composer creates a milestone, picker saves direct links and displays actual progress', async () => {
            await page.click('#composerToggle'); await page.fill('#taskInput', 'UI release milestone'); await page.selectOption('#taskKind', 'milestone'); await page.locator('#taskForm button[type="submit"]').click();
            await page.waitForFunction(() => !state.loading && state.tasks.some(task => task.title === 'UI release milestone' && task.milestone));
            uiMilestone = await page.evaluate(() => state.tasks.find(task => task.title === 'UI release milestone'));
            await open(page, uiMilestone.id); await find(page, 'UI prerequisite'); await add(page, uiPending.id); await add(page, uiDone.id); await save(page);
            assert.deepEqual(links((await read(uiMilestone.id)).data).sort(), [uiPending.id, uiDone.id].sort()); assert.equal(await page.locator('#relationshipProgressCount').textContent(), '1 / 2 done');
            if (process.env.RELATIONSHIP_SCREENSHOT) await page.screenshot({ path: process.env.RELATIONSHIP_SCREENSHOT });
            await close(page);
        });
        await check('planner milestone view reads real progress and opens dependency details directly', async () => {
            await page.click('#openPlanner'); await page.waitForFunction(() => planner.loaded && !planner.loading);
            await page.click('[data-planner-mode="milestones"]'); await page.waitForFunction(() => planner.loaded && !planner.loading && planner.mode === 'milestones');
            const row = page.locator(`[data-planner-task="${uiMilestone.id}"]`);
            assert.match(await row.textContent(), /1\/2 prerequisites done/);
            await row.locator('[data-plan-action="relationships"]').click(); await page.waitForFunction(() => relationshipContext?.task && !relationshipContext.loading);
            assert.equal(await page.locator('#relationshipProgressCount').textContent(), '1 / 2 done'); await close(page);
        });
        await check('a stale draft retains its new link and merges unrelated current links after explicit review', async () => {
            await open(page, uiMilestone.id); await find(page, 'UI prerequisite extra'); await add(page, uiExtra.id);
            const before = (await read(uiMilestone.id)).data; assert.equal((await update(uiMilestone.id, { prerequisite_ids: [uiPending.id] }, before.version, member)).status, 200);
            await save(page); assert.ok(await page.locator('#relationshipSave').isDisabled());
            await page.click('#relationshipRefresh'); await page.waitForFunction(() => relationshipContext && !relationshipContext.review && !relationshipContext.loading);
            assert.deepEqual((await page.evaluate(() => relationshipContext.selected)).sort(), [uiPending.id, uiExtra.id].sort());
            await save(page); assert.deepEqual(links((await read(uiMilestone.id)).data).sort(), [uiPending.id, uiExtra.id].sort()); await close(page);
        });
        await check('a lost response is reviewed as an idempotent link set, with no duplicate additions', async () => {
            await open(page, uiMilestone.id); await find(page, 'UI prerequisite finished'); await add(page, uiDone.id);
            const pattern = `**/api/tasks/${encodeURIComponent(uiMilestone.id)}`;
            await page.route(pattern, async route => {
                if (route.request().method() !== 'PUT') return route.continue();
                assert.equal((await route.fetch()).status(), 200);
                await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Synthetic lost response"}' });
            });
            await save(page); await page.unroute(pattern); assert.ok(await page.locator('#relationshipSave').isDisabled());
            await page.click('#relationshipRefresh'); await page.waitForFunction(() => relationshipContext && !relationshipContext.review && !relationshipContext.loading);
            assert.ok(await page.locator('#relationshipSave').isDisabled());
            const current = (await read(uiMilestone.id)).data;
            assert.deepEqual(links(current).sort(), [uiPending.id, uiExtra.id, uiDone.id].sort());
            assert.equal(await page.evaluate(taskId => state.tasks.find(task => task.id === taskId).version, uiMilestone.id), current.version);
            await close(page);
        });
        await check('blocked completion is refused in the list and succeeds when prerequisites become done', async () => {
            await page.locator(`[data-act="toggle"][data-id="${uiMilestone.id}"]`).click(); await page.waitForFunction(() => $('toastRegion').textContent.includes('prerequisites'));
            assert.equal((await read(uiMilestone.id)).data.completed, false);
            assert.equal((await patch(uiPending.id, { completed: true }, member)).status, 200); assert.equal((await patch(uiExtra.id, { completed: true }, member)).status, 200);
            await page.locator(`[data-act="toggle"][data-id="${uiMilestone.id}"]`).click(); await page.waitForFunction(taskId => state.tasks.some(task => task.id === taskId && task.completed), uiMilestone.id);
            assert.equal((await read(uiMilestone.id)).data.completed, true);
        });
        await check('workspace navigation protects the dependency draft and clears private state', async () => {
            await open(page, uiMilestone.id); await page.uncheck('#relationshipMilestone');
            page.once('dialog', dialog => dialog.dismiss()); await page.evaluate(ws => switchWorkspace(ws), other);
            assert.equal(await page.evaluate(() => state.currentWorkspaceId), workspace); assert.equal(await page.locator('#relationshipMilestone').isChecked(), false);
            page.once('dialog', dialog => dialog.accept()); await page.evaluate(ws => switchWorkspace(ws), other);
            assert.equal(await page.evaluate(() => relationshipContext), null); assert.equal(await page.locator('#relationshipTaskTitle').textContent(), '');
        });
        await check('viewer access is read-only and revocation clears details and progress', async () => {
            const view = await signed(viewer, 390); await open(view.page, uiMilestone.id);
            assert.ok(await view.page.locator('#relationshipForm').isHidden()); assert.equal(await view.page.locator('#relationshipProgressCount').textContent(), '3 / 3 done');
            await sql(`DELETE workspace_members WHERE user_id=${viewer.id} AND workspace_id=${workspace};`);
            await view.page.click('#relationshipRefresh'); await view.page.waitForSelector('#taskRelationshipsModal', { state: 'hidden' });
            assert.equal(await view.page.locator('#relationshipTaskTitle').textContent(), ''); assert.equal(await view.page.evaluate(() => $('relationshipProgress').max), 1); await view.context.close();
        });
        await context.close();
        await check('guest WASM preserves a graph through reload, rejects cycles and cleans up deletion', async () => {
            const guest = await browser.newContext({ viewport: { width: 320, height: 900 }, isMobile: true, hasTouch: true });
            const phone = await guest.newPage(); phone.on('pageerror', error => errors.push(error.message));
            await phone.addInitScript(() => { if (!localStorage.getItem('localTasks')) localStorage.setItem('localTasks', JSON.stringify(['Unrelated', 'Guest prerequisite', 'Guest milestone'].map(title => ({ title, completed: false, due_date: null, priority: 'normal', tags: [], notes: '' })))); });
            await phone.goto(base.origin, { waitUntil: 'networkidle' }); await phone.waitForFunction(() => wasmReady() && state.tasks.length === 3);
            const taskId = title => phone.evaluate(title => state.tasks.find(task => task.title === title).id, title);
            let target = await taskId('Guest milestone'), required = await taskId('Guest prerequisite');
            await open(phone, target); await phone.check('#relationshipMilestone'); await find(phone, 'Guest prerequisite'); await add(phone, required); await save(phone);
            assert.equal(await phone.evaluate(id => wasm.getTaskPrerequisite(id, 0), target), required);
            assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && $('taskRelationshipsModal').querySelector('.modal-content').scrollWidth <= innerWidth + 1));
            await close(phone); await phone.locator(`[data-act="toggle"][data-id="${target}"]`).click(); assert.equal(await phone.evaluate(id => wasm.getTaskCompleted(id), target), 0);
            await open(phone, required); await find(phone, 'Guest milestone'); await add(phone, target); await save(phone);
            assert.match(await phone.locator('#relationshipStatus').textContent(), /cycles|unavailable/); assert.equal(await phone.evaluate(id => wasm.getTaskPrerequisiteCount(id), required), 0);
            phone.once('dialog', dialog => dialog.accept()); await close(phone);
            await phone.locator(`[data-action="open-effort"][data-id="${target}"]`).click(); await phone.waitForFunction(() => effortContext?.task && !effortContext.loading);
            await phone.fill('#effortEstimate', '90'); await phone.fill('#effortDuration', '15'); await phone.click('#effortSave'); await phone.waitForFunction(() => effortContext && !effortContext.saving);
            await phone.locator('#taskEffortModal .modal-close').click();
            await phone.locator(`[data-act="edit"][data-id="${target}"]`).click(); await phone.fill('.task-edit [data-field="notes"]', 'Retain the dependency'); await phone.locator('.task-edit button[type="submit"]').click();
            await phone.locator(`[data-act="delete"][data-id="${await taskId('Unrelated')}"]`).click(); await phone.waitForFunction(() => state.tasks.length === 2);
            await phone.reload({ waitUntil: 'networkidle' }); await phone.waitForFunction(() => wasmReady() && state.tasks.length === 2);
            target = await taskId('Guest milestone'); required = await taskId('Guest prerequisite');
            assert.equal(await phone.evaluate(id => wasm.getTaskPrerequisite(id, 0), target), required);
            const retained = await phone.evaluate(id => state.tasks.find(task => task.id === id), target);
            assert.deepEqual([retained.estimate_minutes, retained.tracked_minutes, retained.notes], [90, 15, 'Retain the dependency']);
            await phone.locator(`[data-act="delete"][data-id="${required}"]`).click(); await phone.waitForFunction(() => state.tasks.length === 1);
            assert.equal(await phone.evaluate(id => wasm.getTaskPrerequisiteCount(id), target), 0);
            await phone.locator(`[data-act="toggle"][data-id="${target}"]`).click(); assert.equal(await phone.evaluate(id => wasm.getTaskCompleted(id), target), 1);
            await guest.close();
        });
        await check('localStorage fallback remaps prerequisite indexes when a task is deleted', async () => {
            const fallback = await browser.newContext(), local = await fallback.newPage(); local.on('pageerror', error => errors.push(error.message));
            await local.route('**/app.wasm*', route => route.abort());
            await local.addInitScript(() => { if (!localStorage.getItem('localTasks')) localStorage.setItem('localTasks', JSON.stringify([{ title: 'Unrelated', completed: false }, { title: 'Required', completed: false }, { title: 'Milestone', completed: false, milestone: true, prerequisite_ids: [1] }].map(task => ({ priority: 'normal', tags: [], notes: '', due_date: null, ...task })))); });
            await local.goto(base.origin, { waitUntil: 'networkidle' }); await local.waitForFunction(() => !wasmReady() && state.tasks.length === 3);
            await local.locator('[data-act="delete"][data-id="0"]').click(); await local.waitForFunction(() => state.tasks.length === 2);
            assert.deepEqual(await local.evaluate(() => state.tasks.find(task => task.milestone).prerequisite_ids), [0]);
            await open(local, 1); assert.equal(await local.locator('#relationshipLinks strong').textContent(), 'Required'); await close(local);
            await local.reload({ waitUntil: 'networkidle' }); await local.waitForFunction(() => state.tasks.length === 2);
            assert.deepEqual(await local.evaluate(() => state.tasks.find(task => task.milestone).prerequisite_ids), [0]); await fallback.close();
        });
        assert.deepEqual(errors, []); console.log(`${passed - apiPassed}/${passed - apiPassed} relationship browser workflows passed`);
    } finally { await browser.close(); }
}
