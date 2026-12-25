'use strict';

// Calendar arithmetic in the device timezone: never add 24 hours to mean
// "tomorrow", because a DST day can contain 23 or 25 hours.
function taskDatePreset(preset, now = new Date()) {
    if (preset === 'clear') return '';
    if (!['today', 'tomorrow', 'monday'].includes(preset) || !Number.isFinite(+now)) return null;
    const days = preset === 'tomorrow' ? 1 : preset === 'monday' ? ((8 - now.getDay()) % 7 || 7) : 0;
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days,
        preset === 'today' ? 23 : 9, preset === 'today' ? 59 : 0);
    if (+date <= +now) return null;
    const two = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

// Planning ranges use local calendar days. Adding milliseconds would shift
// tasks across a day boundary when the device crosses a DST transition.
function plannerDayKey(date) {
    const two = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function plannerDay(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const [year, month, day] = value.split('-').map(Number);
    if (year < 1970 || year > 9998) return null;
    const date = new Date(year, month - 1, day);
    return plannerDayKey(date) === value ? date : null;
}

function plannerAddDays(date, count) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count);
}

function plannerRange(mode, anchor) {
    const date = plannerDay(anchor);
    if (!date) return null;
    const monday = value => (value.getDay() + 6) % 7;
    let start = date, end = plannerAddDays(date, 1);
    if (mode === 'week') {
        start = plannerAddDays(date, -monday(date));
        end = plannerAddDays(start, 7);
    } else if (mode === 'month') {
        const first = new Date(date.getFullYear(), date.getMonth(), 1);
        const next = new Date(date.getFullYear(), date.getMonth() + 1, 1);
        start = plannerAddDays(first, -monday(first));
        end = plannerAddDays(next, (7 - monday(next)) % 7);
    }
    const days = [];
    for (let cursor = start; +cursor < +end; cursor = plannerAddDays(cursor, 1)) days.push(cursor);
    return { start, end, days };
}

function plannerShift(mode, anchor, direction) {
    const date = plannerDay(anchor);
    if (!date || ![-1, 1].includes(direction)) return null;
    let result;
    if (mode === 'month') {
        const first = new Date(date.getFullYear(), date.getMonth() + direction, 1);
        const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
        result = new Date(first.getFullYear(), first.getMonth(), Math.min(date.getDate(), last));
    } else result = plannerAddDays(date, direction * (mode === 'week' ? 7 : 1));
    const key = plannerDayKey(result);
    return plannerDay(key) ? key : null;
}

function plannerLocalDateTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (!Number.isFinite(+date)) return '';
    return `${plannerDayKey(date)}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

// A drag keeps the original wall-clock hour/minute. A nonexistent local time
// at the destination (the DST spring gap) is refused instead of shifted.
function plannerMoveValue(due, day) {
    if (!plannerDay(day)) return null;
    return `${day}T${plannerLocalDateTime(due).slice(11) || '09:00'}`;
}

function plannerParseDue(value) {
    if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
    if (!plannerDay(value.slice(0, 10))) return null;
    const date = new Date(value);
    return Number.isFinite(+date) && plannerLocalDateTime(date) === value ? date : null;
}
