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
