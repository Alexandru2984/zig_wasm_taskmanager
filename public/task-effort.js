'use strict';

// Effort is a bounded pair of whole-minute totals. A pending stopwatch is a
// local draft; only a confirmed task write records work.
const MAX_EFFORT_MINUTES = 525600;
let effortContext = null;

function validEffortMinutes(value) {
    return Number.isSafeInteger(value) && value >= 0 && value <= MAX_EFFORT_MINUTES;
}

function effortMinutes(value) { return validEffortMinutes(value) ? value : 0; }

function formatEffort(minutes) {
    const hours = Math.floor(minutes / 60), remainder = minutes % 60;
    return hours ? `${hours}h${remainder ? ` ${remainder}m` : ''}` : `${remainder}m`;
}

function taskEffortSummary(task) {
    const estimate = effortMinutes(task.estimate_minutes), tracked = effortMinutes(task.tracked_minutes);
    if (estimate) return `${formatEffort(tracked)} / ${formatEffort(estimate)} est.`;
    return tracked ? `${formatEffort(tracked)} logged` : '';
}

function taskEffortButton(task) {
    const button = document.createElement('button');
    const summary = taskEffortSummary(task);
    button.type = 'button'; button.className = 'task-effort-chip';
    button.dataset.action = 'open-effort'; button.dataset.id = task.id;
    button.textContent = summary || 'Time';
    button.setAttribute('aria-label', `Task time for ${task.title}${summary ? `: ${summary}` : ''}`);
    return button;
}

function effortCurrent(ctx = effortContext) {
    return !!ctx && ctx === effortContext && state.user === ctx.user && state.currentWorkspaceId === ctx.workspace && !$('taskEffortModal').hidden;
}

function effortWritable(ctx) { return effortCurrent(ctx) && (!ctx.user || !!currentWorkspace()) && canWrite(); }

function effortElapsed(ctx) {
    return ctx.elapsed + (ctx.started === null ? 0 : Math.max(0, performance.now() - ctx.started));
}

function effortTimerPending(ctx) { return ctx.started !== null || ctx.elapsed > 0; }

function effortDraft(ctx) {
    if (!ctx.task) return null;
    const estimate = $('effortEstimate').valueAsNumber, duration = $('effortDuration').valueAsNumber;
    if (!validEffortMinutes(estimate) || !validEffortMinutes(duration)) return null;
    const tracked = $('effortMode').value === 'add' ? ctx.task.tracked_minutes + duration : duration;
    return validEffortMinutes(tracked) ? { estimate_minutes: estimate, tracked_minutes: tracked } : null;
}

function effortDirty() {
    const ctx = effortContext;
    if (!ctx) return false;
    if (ctx.saving || effortTimerPending(ctx)) return true;
    if (!ctx.task) return false;
    const draft = effortDraft(ctx);
    return !draft || draft.estimate_minutes !== ctx.task.estimate_minutes || draft.tracked_minutes !== ctx.task.tracked_minutes;
}

function clearTaskEffort() {
    if (effortContext) {
        effortContext.abort?.abort();
        clearInterval(effortContext.tick);
    }
    effortContext = null;
    $('effortTaskTitle').textContent = ''; $('effortStatus').textContent = '';
    $('effortEstimated').textContent = ''; $('effortLogged').textContent = '';
    $('effortRemaining').textContent = ''; $('effortPreview').textContent = '';
    $('effortProgress').max = 1; $('effortProgress').value = 0; $('effortProgress').classList.remove('effort-over');
    $('effortElapsed').textContent = '00:00:00';
    $('effortForm').reset(); $('effortForm').hidden = true; $('effortSummary').hidden = true;
}

function resetTaskEffort() {
    if (!$('taskEffortModal').hidden) hideModal('taskEffortModal', true);
    else clearTaskEffort();
}

function validEffortTask(task, ctx) {
    return task && String(task.id) === ctx.id && typeof task.title === 'string' &&
        validEffortMinutes(task.estimate_minutes) && validEffortMinutes(task.tracked_minutes) &&
        (!ctx.user || ((task.workspace_id === ctx.workspace || task.workspace_id === null) && Number.isSafeInteger(task.version) && task.version >= 0));
}

function guestEffortTask(ctx) {
    const task = getAnonTasks().find(row => String(row.id) === ctx.id);
    return task && { ...task, estimate_minutes: effortMinutes(task.estimate_minutes), tracked_minutes: effortMinutes(task.tracked_minutes) };
}

function renderEffortSummary(ctx) {
    const task = ctx.task;
    $('effortTaskTitle').textContent = task.title;
    $('effortSummary').hidden = false;
    const estimate = task.estimate_minutes, tracked = task.tracked_minutes;
    $('effortEstimated').textContent = estimate ? formatEffort(estimate) : 'Not set';
    $('effortLogged').textContent = formatEffort(tracked);
    const progress = $('effortProgress'); progress.hidden = !estimate;
    progress.max = estimate || 1; progress.value = Math.min(tracked, estimate);
    progress.classList.toggle('effort-over', tracked > estimate && estimate > 0);
    $('effortRemaining').textContent = !estimate ? 'Set an estimate to compare with logged time.' :
        tracked > estimate ? `${formatEffort(tracked - estimate)} over estimate` : `${formatEffort(estimate - tracked)} remaining`;
}

function renderEffortTimer(ctx) {
    if (!effortCurrent(ctx)) return;
    const seconds = Math.floor(effortElapsed(ctx) / 1000);
    $('effortElapsed').textContent = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
    $('effortTimerToggle').textContent = ctx.started !== null ? 'Pause' : ctx.elapsed ? 'Resume' : 'Start';
}

function pauseEffortTimer(ctx) {
    ctx.elapsed = effortElapsed(ctx); ctx.started = null;
    clearInterval(ctx.tick); ctx.tick = null;
}

function renderEffortControls() {
    const ctx = effortContext;
    if (!effortCurrent(ctx)) return;
    const writable = !!ctx.task && effortWritable(ctx), busy = ctx.loading || ctx.saving;
    if (!writable && ctx.started !== null) pauseEffortTimer(ctx);
    $('effortForm').hidden = !writable;
    $('effortRefresh').disabled = busy || (writable && effortTimerPending(ctx));
    $('effortRefresh').textContent = ctx.review ? 'Review current time' : 'Refresh';
    if (!ctx.task) return;
    const add = $('effortMode').value === 'add', pendingTimer = effortTimerPending(ctx);
    $('effortEstimate').disabled = !writable || busy;
    $('effortMode').disabled = !writable || busy || pendingTimer;
    $('effortDuration').disabled = !writable || busy;
    $('effortDurationLabel').textContent = add ? 'Minutes to add' : 'New total (minutes)';
    const draft = effortDraft(ctx);
    $('effortPreview').textContent = draft ? `After saving: ${formatEffort(draft.tracked_minutes)} logged${draft.estimate_minutes ? ` of ${formatEffort(draft.estimate_minutes)} estimated` : ''}.` : 'Enter whole minutes between 0 and 525,600, including the resulting total.';
    $('effortSave').disabled = !writable || busy || ctx.review || pendingTimer || !draft || !effortDirty();
    $('effortTimerToggle').disabled = !writable || busy || !add || ctx.review;
    $('effortTimerReset').disabled = !writable || busy || !pendingTimer;
    $('effortUseElapsed').disabled = !writable || busy || !add || !pendingTimer;
    renderEffortTimer(ctx);
}

function fillEffortDraft(ctx) {
    $('effortEstimate').value = ctx.task.estimate_minutes;
    $('effortMode').value = 'add'; $('effortDuration').value = 0;
}

async function refreshEffortMain(ctx, parent = null) {
    if (state.user !== ctx.user || state.currentWorkspaceId !== ctx.workspace) return;
    await loadTasks();
    if (parent && state.user === ctx.user && state.currentWorkspaceId === ctx.workspace) await loadMainChildren(parent);
}

function effortUnavailable(ctx) {
    if (!effortCurrent(ctx)) return;
    resetTaskEffort(); toast('Task time is no longer available. Refreshing workspace access.', 'error');
    if (ctx.user) void refreshAll(); else void loadTasks();
}

async function readTaskEffort(ctx) {
    if (!effortCurrent(ctx) || ctx.loading || ctx.saving || (effortWritable(ctx) && effortTimerPending(ctx))) return;
    const previous = ctx.task;
    const estimateChanged = previous && $('effortEstimate').value !== String(previous.estimate_minutes);
    const totalChanged = previous && $('effortMode').value === 'total' && $('effortDuration').value !== String(previous.tracked_minutes);
    ctx.loading = true; $('effortStatus').textContent = 'Loading current task time…'; renderEffortControls();
    let result;
    if (ctx.user) {
        const controller = ctx.abort = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        try { result = await api(`/api/tasks/${encodeURIComponent(ctx.id)}`, { quiet: true, signal: controller.signal }); }
        finally { clearTimeout(timeout); }
    } else {
        const task = guestEffortTask(ctx); result = { ok: !!task, data: task, status: task ? 200 : 404 };
    }
    if (!effortCurrent(ctx)) return;
    ctx.loading = false; ctx.abort = null;
    if ([403, 404].includes(result.status)) { effortUnavailable(ctx); return; }
    if (!result.ok || !validEffortTask(result.data, ctx)) {
        ctx.review = true; $('effortStatus').textContent = result.data?.error || 'Could not load current time. Refresh to retry.';
        renderEffortControls(); return;
    }
    ctx.task = result.data; ctx.review = false;
    if (!previous) fillEffortDraft(ctx);
    else {
        if (!estimateChanged) $('effortEstimate').value = ctx.task.estimate_minutes;
        if ($('effortMode').value === 'total' && !totalChanged) $('effortDuration').value = ctx.task.tracked_minutes;
    }
    renderEffortSummary(ctx);
    $('effortStatus').textContent = !effortWritable(ctx) ? 'Read-only access.' : effortDirty() ? 'Current time loaded. Review the draft before saving.' : '';
    renderEffortControls();
}

function openTaskEffort(id) {
    if (getOpenModal()) return;
    clearTaskEffort();
    const ctx = effortContext = { id: String(id), user: state.user, workspace: state.currentWorkspaceId, task: null,
        abort: null, loading: false, saving: false, review: false, started: null, elapsed: 0, tick: null };
    showModal('taskEffortModal'); void readTaskEffort(ctx);
}

async function saveTaskEffort(e) {
    e.preventDefault();
    const ctx = effortContext;
    if (!effortWritable(ctx) || !ctx.task || ctx.loading || ctx.saving || ctx.review || effortTimerPending(ctx)) return;
    const draft = effortDraft(ctx);
    if (!draft || !effortDirty()) return;
    const patch = Object.fromEntries(Object.entries(draft).filter(([key, value]) => value !== ctx.task[key]));
    ctx.saving = true; $('effortStatus').textContent = 'Saving time…'; renderEffortControls();
    let result, persisted = true;
    if (ctx.user) {
        const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15000);
        try { result = await api(`/api/tasks/${encodeURIComponent(ctx.id)}`, { method: 'PUT', body: patch, version: ctx.task.version, quiet: true, signal: controller.signal }); }
        finally { clearTimeout(timeout); }
    } else {
        const current = guestEffortTask(ctx);
        if (!current) result = { ok: false, status: 404 };
        else if (current.estimate_minutes !== ctx.task.estimate_minutes || current.tracked_minutes !== ctx.task.tracked_minutes) result = { ok: false, status: 409 };
        else {
            const saved = anonSetEffort(ctx.id, draft.estimate_minutes, draft.tracked_minutes);
            persisted = saved.persisted;
            result = { ok: saved.ok, status: saved.ok ? 200 : 500, data: saved.ok ? guestEffortTask(ctx) : null };
        }
    }
    const confirmed = result.ok && validEffortTask(result.data, ctx) && Object.entries(draft).every(([key, value]) => result.data[key] === value) && (!ctx.user || result.data.version === ctx.task.version + 1);
    if (!effortCurrent(ctx)) { if (confirmed) void refreshEffortMain(ctx, result.data.parent_id); return; }
    ctx.saving = false;
    if (confirmed) {
        ctx.task = result.data; fillEffortDraft(ctx); renderEffortSummary(ctx);
        $('effortStatus').textContent = persisted ? 'Time saved.' : 'Time saved for this session. Browser storage is unavailable.';
        renderEffortControls(); await refreshEffortMain(ctx, ctx.task.parent_id);
        if (effortCurrent(ctx) && !$('taskEffortModal').contains(document.activeElement)) $('effortStatus').focus();
        return;
    }
    if ([403, 404].includes(result.status)) { effortUnavailable(ctx); return; }
    const uncertain = result.ok || result.status === 0 || result.status >= 500;
    ctx.review = uncertain || (!result.data?.busy && [409, 412, 428].includes(result.status));
    if (uncertain && Object.hasOwn(patch, 'tracked_minutes')) {
        // A lost response may have recorded the increment. Retain the absolute
        // proposed total so reviewing and retrying cannot double-count it.
        $('effortMode').value = 'total'; $('effortDuration').value = draft.tracked_minutes;
    }
    $('effortStatus').textContent = uncertain ? 'Save could not be confirmed. Review the current total and your proposed values before retrying.' :
        ctx.review ? 'Task changed. Review current time before saving your draft.' : result.data?.error || 'Could not save time.';
    renderEffortControls(); $('effortStatus').focus();
}

function bindTaskEffort() {
    $('effortForm').addEventListener('submit', saveTaskEffort);
    $('effortForm').addEventListener('input', renderEffortControls);
    $('effortMode').addEventListener('change', () => {
        const ctx = effortContext; if (!ctx?.task) return;
        $('effortDuration').value = $('effortMode').value === 'total' ? ctx.task.tracked_minutes : 0;
        renderEffortControls();
    });
    $('effortRefresh').addEventListener('click', () => { if (effortContext) void readTaskEffort(effortContext); });
    $('effortTimerToggle').addEventListener('click', () => {
        const ctx = effortContext; if (!effortWritable(ctx) || ctx.loading || ctx.saving || ctx.review) return;
        if (ctx.started !== null) pauseEffortTimer(ctx);
        else { ctx.started = performance.now(); ctx.tick = setInterval(() => renderEffortTimer(ctx), 250); }
        renderEffortControls();
    });
    $('effortTimerReset').addEventListener('click', () => {
        const ctx = effortContext; if (!ctx) return;
        pauseEffortTimer(ctx); ctx.elapsed = 0; renderEffortControls();
    });
    $('effortUseElapsed').addEventListener('click', () => {
        const ctx = effortContext; if (!effortWritable(ctx) || ctx.loading || ctx.saving || $('effortMode').value !== 'add') return;
        pauseEffortTimer(ctx);
        const duration = $('effortDuration').valueAsNumber, minutes = duration + Math.ceil(ctx.elapsed / 60000);
        if (!validEffortMinutes(duration) || !validEffortMinutes(minutes) || !validEffortMinutes(ctx.task.tracked_minutes + minutes)) {
            $('effortStatus').textContent = 'Elapsed time and draft exceed the allowed total. Adjust the duration first.';
        } else { $('effortDuration').value = minutes; ctx.elapsed = 0; }
        renderEffortControls();
    });
}
