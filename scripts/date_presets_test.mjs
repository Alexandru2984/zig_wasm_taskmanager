import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/task-dates.js', import.meta.url), 'utf8');
const context = vm.createContext({ Date });
vm.runInContext(source, context);
const preset = context.taskDatePreset;
const originalTZ = process.env.TZ;
let checks = 0;
const equal = (actual, expected) => { assert.equal(actual, expected); checks++; };
try {
    for (const zone of ['UTC', 'Europe/Bucharest', 'America/New_York', 'Pacific/Auckland']) {
        process.env.TZ = zone;
        equal(preset('today', new Date(2026, 10, 23, 12)), '2026-11-23T23:59');
        equal(preset('tomorrow', new Date(2026, 11, 31, 23, 58)), '2027-01-01T09:00');
        equal(preset('monday', new Date(2026, 10, 23, 12)), '2026-11-30T09:00');
        equal(preset('monday', new Date(2026, 10, 29, 12)), '2026-11-30T09:00');
        equal(preset('today', new Date(2026, 10, 23, 23, 59, 1)), null);
        equal(preset('clear'), '');
        equal(preset('untrusted'), null);
        equal(preset('tomorrow', new Date(NaN)), null);
    }
    for (const [zone, month, day, hours] of [
        ['Europe/Bucharest', 2, 28, 23], ['Europe/Bucharest', 9, 24, 25],
        ['America/New_York', 2, 7, 23], ['America/New_York', 9, 31, 25],
    ]) {
        process.env.TZ = zone;
        const now = new Date(2026, month, day, 9);
        equal((+new Date(preset('tomorrow', now)) - +now) / 3600000, hours);
    }
} finally {
    if (originalTZ === undefined) delete process.env.TZ; else process.env.TZ = originalTZ;
}
console.log(`${checks}/${checks} calendar/timezone assertions passed`);
