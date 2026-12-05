// Real recovery credentials and browser failures, only on the disposable harness.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const base = new URL(process.env.BASE_URL);
const database = new URL(process.env.TEST_DB_URL);
for (const url of [base, database]) {
    assert.equal(url.protocol, 'http:');
    assert.equal(url.hostname, '127.0.0.1');
    assert.ok(url.port && !['9000', '8010'].includes(url.port), 'isolated test ports required');
}
const hex = () => randomBytes(32).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const run = randomBytes(6).toString('hex');
const password = 'Aa1' + randomBytes(16).toString('base64url');
async function sql(query) {
    const response = await fetch(new URL('/sql', database), {
        method: 'POST', headers: {
            Authorization: `Basic ${Buffer.from('itroot:itpass').toString('base64')}`,
            Accept: 'application/json', 'surreal-ns': 'taskmanager_it', 'surreal-db': 'main',
        }, body: query,
    });
    assert.equal(response.status, 200);
    const rows = await response.json();
    rows.forEach(row => assert.equal(row.status, 'OK', row.result));
    return rows.at(-1).result;
}
const people = [];
for (let i = 0; i < 2; i++) {
    const person = { id: `users:recovery_${run}_${i}`, token: hex(), session: hex(), csrf: hex(), email: `recovery-${run}-${i}@example.invalid` };
    await sql(`CREATE ${person.id} SET name = 'Recovery fixture', email = '${person.email}', password_hash = 'reset-required', email_verified = true,
        reset_token = '${hash(person.token)}', reset_expires = time::unix() + 3600;
        CREATE sessions SET user_id = ${person.id}, token = '${hash(person.session)}', csrf_hash = '${hash(person.csrf)}', expires_at = time::now() + 1h;`);
    people.push(person);
}
const roots = [`${process.env.HOME}/.cache/ms-playwright`, '/ms-playwright'];
let executablePath = process.env.CHROME_PATH;
for (const root of roots) {
    if (executablePath || !fs.existsSync(root)) continue;
    for (const dir of fs.readdirSync(root)) for (const rel of ['chrome-linux/chrome', 'chrome-linux64/chrome']) {
        const path = `${root}/${dir}/${rel}`;
        if (fs.existsSync(path)) executablePath ||= path;
    }
}
const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
let passed = 0;
async function check(name, action) { await action(); passed++; console.log(`PASS ${name}`); }
const errors = [];
try {
    for (const [index, person] of people.entries()) {
        const context = await browser.newContext({ viewport: { width: 320, height: 900 }, colorScheme: 'dark' });
        const page = await context.newPage();
        page.on('pageerror', error => errors.push(error.message));
        const requests = [];
        page.on('request', request => requests.push(request.url()));
        await page.goto(`${base.origin}/reset-password.html${index ? '?token=' : '#token='}${person.token}&keep=value`, { waitUntil: 'networkidle' });
        await check(`${index ? 'legacy query' : 'fragment'} recovery strips only the credential and fits mobile`, async () => {
            assert.ok(!page.url().includes(person.token));
            assert.ok(page.url().includes('keep=value'));
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            if (!index) assert.ok(requests.every(url => !url.includes(person.token)), 'fragment credential never enters an HTTP URL');
            else assert.ok(requests.slice(1).every(url => !url.includes(person.token)), 'legacy credential never enters an asset URL');
        });
        await page.fill('#newPassword', password);
        await page.fill('#confirmPassword', password + 'different');
        await page.click('#resetForm button[type=submit]');
        await check('mismatched confirmation stays local', async () => {
            await page.waitForFunction(() => document.getElementById('resetError').textContent.includes('do not match'));
            assert.ok(requests.every(url => !url.endsWith('/api/auth/reset-password')));
        });
        await page.fill('#confirmPassword', password);
        let count = 0, release;
        const hold = new Promise(resolve => { release = resolve; });
        await page.route('**/api/auth/reset-password', async route => {
            count++;
            await hold;
            await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Please retry"}' });
        });
        await page.click('#resetForm button[type=submit]');
        await page.waitForFunction(() => document.getElementById('resetForm').getAttribute('aria-busy') === 'true');
        await page.press('#confirmPassword', 'Enter');
        await check('pending reset cannot send twice; failure keeps the password draft for retry', async () => {
            assert.equal(count, 1);
            release();
            await page.waitForFunction(() => !document.getElementById('resetForm').hasAttribute('aria-busy'));
            assert.equal(await page.inputValue('#newPassword'), password);
            assert.equal(await page.locator('#resetForm button[type=submit]').isDisabled(), false);
        });
        await page.unroute('**/api/auth/reset-password');
        await page.click('#resetForm button[type=submit]');
        await page.waitForSelector('#resetSuccess:not(.hidden)');
        await check('real reset consumes the token, revokes sessions and clears browser password fields', async () => {
            const [user] = await sql(`SELECT * FROM ${person.id};`);
            assert.ok(user.password_hash.startsWith('$argon2id$'));
            assert.ok(!user.reset_token);
            assert.equal((await sql(`SELECT * FROM sessions WHERE user_id = ${person.id};`)).length, 0);
            assert.equal(await page.inputValue('#newPassword'), '');
            const replay = await context.request.post(`${base.origin}/api/auth/reset-password`, { data: { token: person.token, new_password: password } });
            assert.equal(replay.status(), 400);
        });
        await context.close();
    }
    const context = await browser.newContext();
    await context.addCookies([
        { name: 'session_token', value: people[0].session, url: base.origin, httpOnly: true },
        { name: 'csrf_token', value: people[0].csrf, url: base.origin },
    ]);
    // New session after reset: the original was demonstrably revoked above.
    await sql(`CREATE sessions SET user_id = ${people[0].id}, token = '${hash(people[0].session)}', csrf_hash = '${hash(people[0].csrf)}', expires_at = time::now() + 1h;`);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base.origin, { waitUntil: 'networkidle' });
    const event = `recovery_logout_${run}`;
    await sql(`DEFINE EVENT ${event} ON TABLE sessions WHEN $event = 'DELETE' AND $before.user_id = ${people[0].id} THEN { THROW 'Synthetic revocation failure'; };`);
    try {
        await page.click('#userBtn');
        const response = page.waitForResponse('**/api/auth/logout');
        await page.click('[data-action=logout]');
        await check('failed server revocation keeps its cookie and stays retryable without claiming logout', async () => {
            const result = await response;
            assert.equal(result.status(), 503);
            assert.ok(!result.headers()['set-cookie']);
            await page.waitForFunction(() => document.getElementById('toastRegion').textContent.includes('could not be confirmed'));
            assert.ok(await page.locator('#userMenu').isVisible());
            assert.ok(!(await page.locator('#toastRegion').textContent()).includes('Signed out'));
            assert.equal((await sql(`SELECT * FROM sessions WHERE user_id = ${people[0].id};`)).length, 1);
        });
    } finally { await sql(`REMOVE EVENT ${event} ON TABLE sessions;`); }
    await page.click('#userBtn');
    await page.click('[data-action=logout]');
    await page.waitForSelector('#authButtons:not(.hidden)');
    await check('successful logout revokes the server session', async () => {
        assert.equal((await sql(`SELECT * FROM sessions WHERE user_id = ${people[0].id};`)).length, 0);
    });
    await context.close();

    await sql(`CREATE sessions SET user_id = ${people[1].id}, token = '${hash(people[1].session)}', csrf_hash = '${hash(people[1].csrf)}', expires_at = time::now() + 1h;`);
    await check('repeated whole-account exports receive a per-account 429 with Retry-After', async () => {
        for (let i = 0; i < 3; i++) {
            const response = await fetch(`${base.origin}/api/export`, { headers: { Cookie: `session_token=${people[1].session}` } });
            assert.equal(response.status, 200);
            await response.arrayBuffer();
        }
        const response = await fetch(`${base.origin}/api/export`, { headers: { Cookie: `session_token=${people[1].session}` } });
        assert.equal(response.status, 429);
        assert.equal(response.headers.get('retry-after'), '60');
    });

    for (const mode of ['#invite_token=', '?invite_token=']) {
        const ctx = await browser.newContext();
        const p = await ctx.newPage();
        p.on('pageerror', error => errors.push(error.message));
        await p.goto(`${base.origin}/${mode}${hex()}&keep=value`, { waitUntil: 'networkidle' });
        await check('invitation survives login handoff with its token removed from the URL', async () => {
            assert.ok(!p.url().includes('invite_token'));
            assert.ok(p.url().includes('keep=value'));
            assert.equal(await p.evaluate(() => sessionStorage.getItem('inviteToken')?.length), 64);
            assert.ok(await p.locator('#loginModal').isVisible());
        });
        await ctx.close();
    }
    await check('recovery and invitation flows have no JavaScript exceptions', async () => assert.deepEqual(errors, []));
} finally { await browser.close(); }
console.log(`${passed} recovery browser checks passed`);
