// Repeating tasks in the time zone of their creator, against a disposable database and app.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import fs from 'node:fs';

const previousSchema = process.argv[2] === '--previous-schema';
const database = new URL(process.env.TEST_DB_URL), base = previousSchema ? database : new URL(process.env.BASE_URL);
for (const target of [base, database]) {
    assert.equal(target.hostname, '127.0.0.1'); assert.equal(target.protocol, 'http:');
    assert.ok(target.port && !['9000', '8010'].includes(target.port));
}
const suffix = randomBytes(6).toString('hex');
const id = (table, name) => `${table}:timezone_${suffix}_${name}`;
const hash = value => createHash('sha256').update(value).digest('hex');
const credential = (name, record = id('users', name)) => ({ id: record, token: randomBytes(32).toString('hex'), csrf: randomBytes(32).toString('hex') });
const owner = credential('owner'), member = credential('member'), legacy = credential('legacy', 'users:timezone_legacy');
const workspace = id('workspaces', 'shared');

async function sql(body) {
    const response = await fetch(new URL('/sql', database), { method: 'POST', headers: {
        Authorization: `Basic ${Buffer.from('itroot:itpass').toString('base64')}`, Accept: 'application/json', 'surreal-ns': 'taskmanager_it', 'surreal-db': 'main',
    }, body, signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 200);
    const results = await response.json();
    for (const result of results) assert.equal(result.status, 'OK', String(result.result).slice(0, 180));
    return results.at(-1).result;
}
// Runs before the application starts: the migration then has an older account to upgrade.
if (previousSchema) {
    await sql(`REMOVE FIELD timezone ON users; REMOVE FIELD recurrence_anchor ON tasks;
        DELETE schema_migrations WHERE version = '023_time_zones';
        CREATE users:timezone_legacy SET name = 'Legacy time zone fixture', email = 'legacy-timezone@example.invalid', password_hash = 'reset-required', email_verified = true;
        CREATE tasks:timezone_legacy SET user_id = users:timezone_legacy, title = 'Existing repeating task', notes = 'Preserved notes', recurrence = 'daily', due_date = time::floor(time::now(), 1m) + 1h;`);
    process.exit(0);
}
const session = person => `CREATE sessions SET user_id=${person.id}, token='${hash(person.token)}', csrf_hash='${hash(person.csrf)}', expires_at=time::now()+1h;`;
for (const [name, person] of [['owner', owner], ['member', member]]) {
    await sql(`CREATE ${person.id} SET name='Zone ${name}', email='timezone-${suffix}-${name}@example.invalid', password_hash='reset-required', email_verified=true; ${session(person)}`);
}
await sql(session(legacy));
await sql(`CREATE ${workspace} SET name='Shared', owner_id=${owner.id}; CREATE workspace_members SET workspace_id=${workspace},user_id=${owner.id},role='owner'; CREATE workspace_members SET workspace_id=${workspace},user_id=${member.id},role='member';`);

function api(person, path, method = 'GET', body, version) {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
        const req = request(new URL(path, base), { method, localAddress: '127.0.0.23', timeout: 30000, headers: {
            'Content-Type': 'application/json', ...(payload === undefined ? {} : { 'Content-Length': Buffer.byteLength(payload) }),
            ...(version === undefined ? {} : { 'If-Match': `"v${version}"` }), ...(person ? { Cookie: `session_token=${person.token}`, 'X-CSRF-Token': person.csrf } : {}),
        } }, res => { const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('error', reject); res.on('end', () => { try { resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()) }); } catch (error) { reject(error); } }); });
        req.on('error', reject); req.on('timeout', () => req.destroy(new Error('Fixture timeout'))); req.end(payload);
    });
}
let passed = 0;
async function check(name, run) { await run(); console.log(`PASS ${name}`); passed++; }
const setZone = async (person, timezone) => { const response = await api(person, '/api/profile', 'PUT', { name: 'Zone fixture', timezone }); assert.equal(response.status, 200, JSON.stringify(response.data)); return response.data; };

// The next change of the clocks in a zone, in either direction, from tomorrow on.
function nextChange(zone, direction) {
    const offset = t => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(t).map(x => [x.type, x.value])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - t; };
    for (let t = Math.ceil(Date.now() / 3600000 + 48) * 3600000; ; t += 3600000) if (Math.sign(offset(t) - offset(t - 3600000)) === direction) return t;
}
const iso = t => new Date(t).toISOString().slice(0, 16);
let count = 0;
/** Completes a task and returns the one that follows it. */
async function follow(person, due, recurrence, actor = person, extra = {}) {
    const title = `Repeat ${++count}`;
    const created = await api(person, '/api/tasks', 'POST', { title, due_date: iso(due), recurrence, ...extra });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    return complete(actor, created.data);
}
async function complete(person, task) {
    const done = await api(person, `/api/tasks/${task.id}`, 'PUT', { completed: true }, task.version ?? 0);
    assert.equal(done.status, 200, JSON.stringify(done.data));
    const rows = await sql(`SELECT * FROM tasks WHERE title='${task.title}' AND completed=false;`);
    assert.equal(rows.length, 1, 'exactly one successor');
    return rows[0];
}
const at = row => Date.parse(row.due_date);
const hour = 3600000, day = 24 * hour;
const spring = nextChange('Europe/Bucharest', 1), autumn = nextChange('Europe/Bucharest', -1);

await check('an account from before the migration has no zone and still repeats in UTC', async () => {
    assert.ok((await sql('SELECT VALUE version FROM schema_migrations;')).includes('023_time_zones'));
    const profile = await api(legacy, '/api/profile'); assert.equal(profile.status, 200); assert.equal(profile.data.timezone ?? null, null);
    const before = await api(legacy, '/api/tasks/tasks:timezone_legacy'); assert.equal(before.status, 200);
    const next = await complete(legacy, before.data);
    assert.equal(at(next) - Date.parse(before.data.due_date), day); assert.equal(next.recurrence_anchor, undefined); assert.equal(next.notes, 'Preserved notes');
    const due = spring - 17 * hour; assert.equal(at(await follow(legacy, due, 'daily')) - due, day);
});
await check('only real zones are accepted, a name change keeps the zone and an empty value removes it', async () => {
    assert.equal((await api(null, '/api/profile')).status, 401);
    for (const timezone of ['Mars/Olympus', 'localtime', '../../etc/passwd', 'Europe/../../../etc/passwd', '/etc/localtime', 'EET', 'x'.repeat(65)]) {
        assert.equal((await api(owner, '/api/profile', 'PUT', { name: 'Zone fixture', timezone })).status, 400, timezone);
    }
    assert.equal((await setZone(owner, 'Asia/Calcutta')).timezone, 'Asia/Kolkata');
    assert.equal((await api(owner, '/api/profile', 'PUT', { name: 'Renamed' })).data.timezone, 'Asia/Kolkata');
    for (const path of ['/api/auth/me', '/api/profile']) assert.equal((await api(owner, path)).data.timezone, 'Asia/Kolkata');
    assert.equal((await api(owner, '/api/export')).data.account.timezone, 'Asia/Kolkata');
    assert.equal((await setZone(owner, '')).timezone ?? null, null);
    const due = spring - 17 * hour; assert.equal(at(await follow(owner, due, 'daily')) - due, day);
});
await check('daily and weekly tasks keep their local time when the clocks change', async () => {
    await setZone(owner, 'Europe/Bucharest');
    for (const [change, length] of [[spring, 23 * hour], [autumn, 25 * hour]]) {
        const due = change - 10 * hour;
        assert.equal(at(await follow(owner, due, 'daily')) - due, length);
        assert.equal(at(await follow(owner, due, 'weekly')) - due, length + 6 * day);
    }
});
await check('a skipped time moves one occurrence only and a repeated time is the first', async () => {
    const skipped = spring - day + hour / 2; // 03:30 on the day before
    const moved = await follow(owner, skipped, 'daily');
    assert.equal(at(moved), spring + hour / 2); assert.match(moved.recurrence_anchor, /T03:30 Europe\/Bucharest$/);
    const back = await complete(owner, moved);
    assert.equal(at(back), spring + day - hour / 2); assert.equal(back.recurrence_anchor, undefined);
    const repeated = autumn - day - hour / 2; // 03:30 on the day before
    const first = await follow(owner, repeated, 'daily');
    assert.equal(at(first), autumn - hour / 2); assert.equal(at(await complete(owner, first)), autumn + day + hour / 2);
});
await check('a monthly task on the 31st returns to the 31st after a short month', async () => {
    const year = new Date().getUTCFullYear() + 1;
    const february = await follow(owner, Date.UTC(year, 0, 31, 7), 'monthly');
    assert.equal(at(february), Date.UTC(year, 1, new Date(Date.UTC(year, 2, 0)).getUTCDate(), 7)); assert.match(february.recurrence_anchor, /^31T09:00 /);
    assert.equal(at(await complete(owner, february)), Date.UTC(year, 2, 31, 6));
});
await check('a new zone applies to the next occurrence and drops the old anchor', async () => {
    const year = new Date().getUTCFullYear() + 1;
    const february = await follow(owner, Date.UTC(year, 0, 31, 7), 'monthly');
    await setZone(owner, 'UTC');
    const march = await complete(owner, february);
    assert.equal(at(march), Date.UTC(year, 2, new Date(at(february)).getUTCDate(), 7)); assert.equal(march.recurrence_anchor, undefined);
    await setZone(owner, 'Europe/Bucharest');
});
await check('in a shared workspace the zone of the creator counts, whoever completes the task', async () => {
    await setZone(member, 'Asia/Tokyo');
    const due = spring - 10 * hour;
    assert.equal(at(await follow(owner, due, 'daily', member, { workspace_id: workspace })) - due, 23 * hour);
    assert.equal(at(await follow(member, due, 'daily', owner, { workspace_id: workspace })) - due, day);
});
await check('simultaneous completions create one successor', async () => {
    const created = (await api(owner, '/api/tasks', 'POST', { title: 'Raced', due_date: iso(spring - 10 * hour), recurrence: 'daily' })).data;
    const results = await Promise.all(Array.from({ length: 6 }, () => api(owner, `/api/tasks/${created.id}`, 'PUT', { completed: true }, created.version ?? 0)));
    assert.equal(results.filter(r => r.status === 200).length, 1, results.map(r => r.status).join());
    assert.equal((await sql(`SELECT id FROM tasks WHERE title='Raced' AND completed=false;`)).length, 1);
});
await check('a stored zone that the server cannot read changes nothing', async () => {
    const created = (await api(owner, '/api/tasks', 'POST', { title: 'Unreadable zone', due_date: iso(spring), recurrence: 'daily' })).data;
    await sql(`UPDATE ${owner.id} SET timezone='Europe/Atlantis';`);
    assert.equal((await api(owner, `/api/tasks/${created.id}`, 'PUT', { completed: true }, created.version ?? 0)).status, 503);
    const after = (await api(owner, `/api/tasks/${created.id}`)).data; assert.equal(after.completed, false); assert.equal(after.version ?? 0, created.version ?? 0);
    assert.equal((await api(owner, `/api/tasks/${created.id}`, 'PUT', { title: 'Unreadable zone, renamed' }, created.version ?? 0)).status, 200);
    await setZone(owner, 'Europe/Bucharest');
});
if (process.env.RUN_TIMEZONES_UI === '1') {
    const { chromium } = await import('playwright-core');
    let executablePath = process.env.CHROME_PATH;
    for (const root of [`${process.env.HOME}/.cache/ms-playwright`, '/ms-playwright']) if (!executablePath && fs.existsSync(root)) {
        for (const dir of fs.readdirSync(root)) for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
            const candidate = `${root}/${dir}/${rel}`; if (fs.existsSync(candidate)) executablePath = candidate;
        }
    }
    const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
    try {
        const context = await browser.newContext({ timezoneId: 'Europe/Bucharest', viewport: { width: 390, height: 800 } });
        await context.addCookies([{ name: 'session_token', value: member.token, url: base.origin, httpOnly: true }, { name: 'csrf_token', value: member.csrf, url: base.origin }]);
        await context.route('**/*', route => new URL(route.request().url()).origin === base.origin ? route.continue() : route.abort());
        const page = await context.newPage();
        await check('the profile offers the zone of the device without choosing it, and saves the choice', async () => {
            await sql(`UPDATE ${member.id} SET timezone=NONE;`);
            await page.goto(base.href); await page.waitForFunction(() => state.user);
            await page.evaluate(() => showModal('profileModal'));
            const select = page.getByLabel('Time zone for repeating tasks');
            assert.equal(await select.inputValue(), ''); assert.equal(await select.locator('option').nth(1).textContent(), 'Europe/Bucharest (this device)');
            assert.ok(await select.locator('option').count() > 300);
            await select.selectOption('Europe/Bucharest');
            const [response] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/profile') && r.request().method() === 'PUT'), page.click('#profileForm button[type=submit]')]);
            assert.equal(response.status(), 200, await response.text());
            await page.reload(); await page.waitForFunction(() => state.user);
            assert.equal(await page.locator('#profileTimezone').inputValue(), 'Europe/Bucharest');
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        });
    } finally { await browser.close(); }
}
console.log(`${passed} time zone checks passed`);
