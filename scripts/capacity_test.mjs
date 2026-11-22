// Isolated availability regressions: no production accounts, SMTP or load.
import assert from 'node:assert/strict';
import { request } from 'node:http';
const base = new URL(process.env.BASE_URL || 'http://127.0.0.1:9200');
assert.equal(base.protocol, 'http:');
assert.equal(base.hostname, '127.0.0.1');
assert.ok(base.port && !['9000', '8010'].includes(base.port));

function call(path, body) {
    return new Promise((resolve, reject) => {
        const req = request(new URL(path, base), {
            method: body === undefined ? 'GET' : 'POST', localAddress: '127.0.0.8', agent: false,
            headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
            timeout: 30000,
        }, res => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('error', reject);
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
        });
        req.on('error', reject);
        req.on('timeout', () => req.destroy(new Error('Capacity fixture timed out')));
        req.end(body);
    });
}

// Invalid email still exercises the real decoy Argon2 workflow, without DB
// fixtures or timing dependence on whether an account exists.
const payload = JSON.stringify({ email: 'invalid', password: 'capacity-fixture' });
const pending = Array.from({ length: 8 }, () => call('/api/auth/login', payload));
const responses = await Promise.all(pending);
const busy = responses.filter(r => r.status === 503);
assert.ok(busy.length >= 1, 'global saturation rejects excess work');
assert.ok(responses.some(r => r.status === 401), 'admitted requests execute password work');
assert.ok(responses.every(r => [401, 503].includes(r.status)), 'overload never becomes a 500');
for (const response of busy) {
    assert.equal(response.headers['retry-after'], '2');
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.match(JSON.parse(response.body).error, /busy/);
}
assert.equal((await call('/api/auth/login', payload)).status, 401, 'permits return after completed/failed requests');
assert.equal((await call('/api/health')).status, 200);

assert.equal((await call('/api/auth/reset-password', ' '.repeat(65536))).status, 400, '64 KiB reaches normal validation');
assert.equal((await call('/api/auth/reset-password', ' '.repeat(65537))).status, 413, 'larger body rejected before handler');
assert.equal((await call('/api/health')).status, 200, 'oversize rejection leaves server healthy');
const boundary = await call('/boundary-canary.txt');
assert.equal(boundary.status, 403, 'canonical sibling-prefix symlink cannot escape public');
assert.ok(!boundary.body.includes('INTEGRATION_ONLY_STATIC_CANARY'));
assert.equal((await call('/style.css')).status, 200, 'legitimate static assets remain available');
console.log('11/11 availability/static-boundary checks passed; simultaneous password requests:', responses.map(r => r.status).join(', '));
