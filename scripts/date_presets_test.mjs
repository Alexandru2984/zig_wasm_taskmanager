import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/task-dates.js', import.meta.url), 'utf8');
const context = vm.createContext({ Date });
vm.runInContext(source, context);
const preset = context.taskDatePreset;
const { plannerDayKey, plannerRange, plannerShift, plannerMoveValue, plannerParseDue } = context;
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
        const month = plannerRange('month', '2026-12-26');
        equal(plannerDayKey(month.start), '2026-11-30');
        equal(plannerDayKey(month.end), '2027-01-04');
        equal(month.days.length, 35);
        const week = plannerRange('week', '2026-12-26');
        equal(plannerDayKey(week.start), '2026-12-21');
        equal(plannerDayKey(week.end), '2026-12-28');
        equal(week.days.length, 7);
        equal(plannerShift('month', '2026-01-31', 1), '2026-02-28');
        equal(plannerShift('month', '2028-01-31', 1), '2028-02-29');
        equal(plannerShift('week', '2026-12-28', 1), '2027-01-04');
        equal(plannerShift('day', '2026-12-31', 1), '2027-01-01');
        equal(plannerRange('day', '2026-02-30'), null);
        equal(plannerMoveValue(new Date(2026, 11, 26, 14, 45).toISOString(), '2027-01-02'), '2027-01-02T14:45');
        equal(plannerMoveValue(null, '2027-01-02'), '2027-01-02T09:00');
        equal(plannerParseDue('2026-02-30T09:00'), null);
        equal(+plannerParseDue('2026-12-26T14:45'), +new Date(2026, 11, 26, 14, 45));
    }
    for (const [zone, month, day, hours] of [
        ['Europe/Bucharest', 2, 28, 23], ['Europe/Bucharest', 9, 24, 25],
        ['America/New_York', 2, 7, 23], ['America/New_York', 9, 31, 25],
    ]) {
        process.env.TZ = zone;
        const now = new Date(2026, month, day, 9);
        equal((+new Date(preset('tomorrow', now)) - +now) / 3600000, hours);
        const boundary = plannerRange('day', plannerDayKey(new Date(2026, month, day + 1)));
        equal((+boundary.end - +boundary.start) / 3600000, hours);
    }
    process.env.TZ = 'Europe/Bucharest';
    equal(plannerParseDue('2026-03-29T03:30'), null);
    equal(Number.isFinite(+plannerParseDue('2026-10-25T03:30')), true);
    process.env.TZ = 'America/New_York';
    equal(plannerParseDue('2026-03-08T02:30'), null);
} finally {
    if (originalTZ === undefined) delete process.env.TZ; else process.env.TZ = originalTZ;
}
console.log(`${checks}/${checks} calendar/timezone assertions passed`);
