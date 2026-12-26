'use strict';

const MAX_PREREQUISITES = 12;
const RELATIONSHIP_PAGE_SIZE = 20;
let relationshipContext = null;

function taskPrerequisiteIds(task) { return Array.isArray(task?.prerequisite_ids) ? task.prerequisite_ids : []; }
function guestPrerequisiteIds(task) {
    return [...new Set(taskPrerequisiteIds(task).filter(id => Number.isSafeInteger(id) && id >= 0 && id <= 0xffffffff))].slice(0, MAX_PREREQUISITES);
}
function relationshipIds(task) { return taskPrerequisiteIds(task).map(String); }
function sameRelationships(a, b) { return a.length === b.length && a.every(id => b.includes(id)); }

function wasmSetRelationships(id, milestone, ids) {
    if (ids.length > MAX_PREREQUISITES || ids.some(required => !Number.isSafeInteger(required) || required <= 0 || required > 0xffffffff)) return false;
    new Uint32Array(wasmMemory.buffer, wasm.getPrerequisiteBuffer(), ids.length).set(ids);
    return Boolean(wasm.setTaskRelationships(Number(id), milestone, ids.length));
}

// The localStorage fallback uses the same bounded direct links and cycle
// rules. The WASM path validates and owns its graph inside Zig.
function anonSetRelationships(id, milestone, ids) {
    const required = ids.map(Number), taskId = Number(id);
    if (required.length > MAX_PREREQUISITES || new Set(required).size !== required.length || required.some(value => !Number.isSafeInteger(value) || value < 0)) return { ok: false };
    if (wasmReady()) {
        suppressRender = true;
        try {
            if (!wasmSetRelationships(taskId, milestone, required)) return { ok: false };
            return { ok: true, persisted: persistAnon() };
        } finally { suppressRender = false; }
    }
    const snapshot = readSnapshot(), task = snapshot[taskId];
    if (!task || required.some(value => !snapshot[value])) return { ok: false };
    const visited = new Set(), frontier = [...required];
    while (frontier.length) {
        const candidate = frontier.pop();
        if (candidate === taskId) return { ok: false };
        if (visited.has(candidate)) continue;
        visited.add(candidate);
        if (visited.size > 2048) return { ok: false };
        frontier.push(...guestPrerequisiteIds(snapshot[candidate]));
    }
    Object.assign(task, { milestone, prerequisite_ids: required });
    const persisted = writeSnapshot(snapshot);
    return { ok: persisted, persisted };
}

function taskRelationshipButton(task) {
    const button = document.createElement('button');
    const count = taskPrerequisiteIds(task).length;
    button.type = 'button'; button.className = 'task-effort-chip relationship-chip';
    button.dataset.action = 'open-relationships'; button.dataset.id = task.id;
    button.textContent = task.milestone ? `◆ Milestone${count ? ` · ${count}` : ''}` : count ? `${count} prerequisite${count === 1 ? '' : 's'}` : 'Links';
    button.setAttribute('aria-label', `Dependencies for ${task.title}`);
    return button;
}

function relationshipCurrent(ctx = relationshipContext) {
    return !!ctx && ctx === relationshipContext && state.user === ctx.user && state.currentWorkspaceId === ctx.workspace && !$('taskRelationshipsModal').hidden;
}
function relationshipWritable(ctx) { return relationshipCurrent(ctx) && (!ctx.user || !!currentWorkspace()) && canWrite(); }
function relationshipsDirty() {
    const ctx = relationshipContext;
    return !!ctx && (ctx.saving || !!ctx.task && (ctx.milestone !== !!ctx.task.milestone || !sameRelationships(ctx.selected, relationshipIds(ctx.task))));
}
function clearRelationshipSearch(ctx) {
    ctx.searchAbort?.abort(); ctx.searchAbort = null; ctx.searchGeneration++;
    ctx.searching = false; ctx.candidates = []; ctx.query = ''; ctx.page = 0;
    ctx.cursors = [null]; ctx.next = null; ctx.asOf = null; ctx.searched = false;
    $('relationshipCandidates').replaceChildren(); $('relationshipSearchStatus').textContent = '';
}
function clearTaskRelationships() {
    if (relationshipContext) { relationshipContext.abort?.abort(); clearRelationshipSearch(relationshipContext); }
    relationshipContext = null;
    $('relationshipTaskTitle').textContent = ''; $('relationshipStatus').textContent = '';
    $('relationshipProgressCount').textContent = ''; $('relationshipReadiness').textContent = '';
    $('relationshipProgress').max = 1; $('relationshipProgress').value = 0;
    $('relationshipLinks').replaceChildren(); $('relationshipCandidates').replaceChildren(); $('relationshipSearchStatus').textContent = '';
    $('relationshipSummary').hidden = true; $('relationshipForm').hidden = true; $('relationshipPicker').hidden = true;
    $('relationshipSave').hidden = true;
    $('relationshipForm').reset(); $('relationshipSearchForm').reset();
}
function resetTaskRelationships() {
    if (!$('taskRelationshipsModal').hidden) hideModal('taskRelationshipsModal', true);
    else clearTaskRelationships();
}

function relationshipTaskValid(task, ctx) {
    return task && String(task.id) === ctx.id && typeof task.title === 'string' && typeof task.milestone === 'boolean' &&
        Array.isArray(task.prerequisite_ids) && task.prerequisite_ids.length <= MAX_PREREQUISITES &&
        new Set(relationshipIds(task)).size === task.prerequisite_ids.length &&
        (!ctx.user || ((task.workspace_id === ctx.workspace || task.workspace_id === null) && Number.isSafeInteger(task.version) && task.version >= 0 && task.prerequisite_ids.every(id => typeof id === 'string' && id.startsWith('tasks:'))));
}
function guestRelationshipData(ctx) {
    const tasks = getAnonTasks(), task = tasks.find(row => String(row.id) === ctx.id);
    return task && { task, prerequisites: tasks.filter(row => relationshipIds(task).includes(String(row.id))) };
}
function relationshipDataValid(data, ctx) {
    return relationshipTaskValid(data?.task, ctx) && Array.isArray(data.prerequisites) && data.prerequisites.length <= MAX_PREREQUISITES &&
        data.prerequisites.every(row => row && typeof row.title === 'string' && relationshipIds(data.task).includes(String(row.id))) &&
        new Set(data.prerequisites.map(row => String(row.id))).size === data.prerequisites.length;
}
function relationshipUnavailable(ctx) {
    if (!relationshipCurrent(ctx)) return;
    resetTaskRelationships(); toast('Task relationships are no longer available.', 'error');
    if (ctx.user) void refreshAll(); else void loadTasks();
}

function relationshipRow(row, id, action, disabled = false, selected = false) {
    const li = document.createElement('li'); li.dataset.relationshipId = id;
    const body = document.createElement('div'); body.className = 'relationship-row-body';
    const title = document.createElement('strong'); title.textContent = row ? row.title : 'Unavailable prerequisite';
    const detail = document.createElement('span'); detail.textContent = row ? `${row.milestone ? 'Milestone · ' : ''}${row.completed ? 'Done' : 'Not completed'}` : 'Deleted or unavailable';
    body.append(title, detail); li.append(body);
    if (action) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'btn btn-ghost btn-sm';
        button.dataset.relationshipAction = action; button.dataset.id = id;
        button.textContent = action === 'remove' ? 'Remove' : selected ? 'Added' : 'Add';
        button.disabled = disabled; button.setAttribute('aria-label', `${action === 'remove' ? 'Remove' : 'Add'} ${title.textContent}`); li.append(button);
    }
    return li;
}
function renderRelationshipLists(ctx) {
    if (!ctx.task) return;
    const writable = relationshipWritable(ctx), busy = ctx.loading || ctx.saving;
    const selected = writable ? ctx.selected : relationshipIds(ctx.task);
    const done = selected.filter(id => !!ctx.details.get(id)?.completed).length, total = selected.length;
    $('relationshipProgressTitle').textContent = (writable ? ctx.milestone : ctx.task.milestone) ? 'Milestone progress' : 'Prerequisites';
    $('relationshipProgressCount').textContent = `${done} / ${total} done`;
    const progress = $('relationshipProgress'); progress.hidden = total === 0; progress.max = total || 1; progress.value = done;
    $('relationshipReadiness').textContent = total === 0 ? 'No prerequisites.' : done === total ? 'All prerequisites completed.' : `${total - done} prerequisite${total - done === 1 ? '' : 's'} still pending.${ctx.task.completed ? ' This task was completed earlier.' : ''}`;
    $('relationshipSummary').hidden = false;
    const links = $('relationshipLinks'); links.replaceChildren();
    for (const id of selected) links.append(relationshipRow(ctx.details.get(id), id, writable ? 'remove' : null, busy));
    const candidates = $('relationshipCandidates'); candidates.replaceChildren();
    for (const row of ctx.candidates) {
        const id = String(row.id);
        const selected = ctx.selected.includes(id);
        const item = relationshipRow(row, id, 'add', busy || selected, selected);
        if (ctx.selected.length >= MAX_PREREQUISITES) item.querySelector('button').disabled = true;
        candidates.append(item);
    }
    if (ctx.searched && !ctx.searching && !ctx.candidates.length) $('relationshipSearchStatus').textContent = 'No eligible tasks on this page.';
}
function renderRelationshipControls() {
    const ctx = relationshipContext;
    if (!relationshipCurrent(ctx)) return;
    const writable = !!ctx.task && relationshipWritable(ctx), busy = ctx.loading || ctx.saving;
    $('relationshipForm').hidden = !writable; $('relationshipPicker').hidden = !writable;
    $('relationshipSave').hidden = !writable;
    $('relationshipRefresh').disabled = busy;
    $('relationshipRefresh').textContent = ctx.review ? 'Review current task' : 'Refresh';
    $('relationshipMilestone').checked = ctx.milestone; $('relationshipMilestone').disabled = busy || !writable;
    $('relationshipSave').disabled = busy || !writable || ctx.review || !relationshipsDirty() || ctx.selected.length > MAX_PREREQUISITES;
    $('relationshipQuery').disabled = busy || !writable;
    $('relationshipSearch').disabled = busy || !writable || ctx.searching || ctx.selected.length >= MAX_PREREQUISITES;
    $('relationshipPrevious').disabled = busy || ctx.searching || !ctx.page;
    $('relationshipNext').disabled = busy || ctx.searching || !ctx.next || ctx.page >= 199;
    $('relationshipPagination').hidden = !ctx.searched || (!ctx.page && !ctx.next);
    renderRelationshipLists(ctx);
}

async function readTaskRelationships(ctx, refreshMain = false) {
    if (!relationshipCurrent(ctx) || ctx.loading || ctx.saving) return;
    const previous = ctx.task;
    const additions = previous ? ctx.selected.filter(id => !relationshipIds(previous).includes(id)) : [];
    const removals = previous ? relationshipIds(previous).filter(id => !ctx.selected.includes(id)) : [];
    const changedMilestone = previous && ctx.milestone !== !!previous.milestone;
    ctx.loading = true; $('relationshipStatus').textContent = 'Loading current dependencies…'; renderRelationshipControls();
    let result;
    if (ctx.user) {
        const controller = ctx.abort = new AbortController(), timeout = setTimeout(() => controller.abort(), 15000);
        try { result = await api(`/api/tasks/${encodeURIComponent(ctx.id)}/relationships`, { quiet: true, signal: controller.signal }); }
        finally { clearTimeout(timeout); }
    } else {
        const data = guestRelationshipData(ctx); result = { ok: !!data, data, status: data ? 200 : 404 };
    }
    if (!relationshipCurrent(ctx)) return;
    ctx.abort = null;
    if ([403, 404].includes(result.status)) { relationshipUnavailable(ctx); return; }
    if (!result.ok || !relationshipDataValid(result.data, ctx)) {
        ctx.review = true; $('relationshipStatus').textContent = result.data?.error || 'Could not load dependencies. Refresh to retry.';
        if (refreshMain) await refreshRelationshipMain(ctx, ctx.task?.parent_id);
        if (relationshipCurrent(ctx)) { ctx.loading = false; renderRelationshipControls(); }
        return;
    }
    ctx.task = result.data.task; ctx.review = false;
    ctx.selected = [...new Set([...relationshipIds(ctx.task).filter(id => !removals.includes(id)), ...additions])];
    if (!changedMilestone) ctx.milestone = ctx.task.milestone;
    const detailMap = new Map(result.data.prerequisites.map(row => [String(row.id), row]));
    for (const id of additions) if (!detailMap.has(id) && ctx.details.has(id)) detailMap.set(id, ctx.details.get(id));
    ctx.details = detailMap;
    $('relationshipTaskTitle').textContent = ctx.task.title;
    // Review can discover a committed write whose response was lost, or an
    // edit from another client. Refresh visible rows before enabling the next
    // action so the list and the detail panel use the same current version.
    const staleVisible = ctx.user && state.tasks.some(task => task.id === ctx.task.id && task.version < ctx.task.version);
    if (refreshMain || staleVisible) {
        renderRelationshipControls();
        await refreshRelationshipMain(ctx, ctx.task.parent_id);
        if (!relationshipCurrent(ctx)) return;
    }
    ctx.loading = false;
    $('relationshipStatus').textContent = !relationshipWritable(ctx) ? 'Read-only access.' : ctx.selected.length > MAX_PREREQUISITES ? 'Remove links to stay within the 12-prerequisite limit.' : relationshipsDirty() ? 'Current dependencies loaded. Review the draft before saving.' : '';
    renderRelationshipControls();
}

function openTaskRelationships(id) {
    if (getOpenModal()) return;
    clearTaskRelationships();
    const ctx = relationshipContext = { id: String(id), user: state.user, workspace: state.currentWorkspaceId, task: null,
        milestone: false, selected: [], details: new Map(), loading: false, saving: false, review: false,
        abort: null, searchAbort: null, searchGeneration: 0, searching: false, candidates: [], query: '', page: 0,
        cursors: [null], next: null, asOf: null, searched: false };
    showModal('taskRelationshipsModal'); void readTaskRelationships(ctx);
}

async function searchRelationshipTasks(ctx, page = 0, fresh = false) {
    if (!relationshipWritable(ctx) || !ctx.task || ctx.loading || ctx.saving || page < 0 || page >= 200) return;
    if (fresh) { clearRelationshipSearch(ctx); ctx.query = $('relationshipQuery').value.trim(); }
    ctx.searchAbort?.abort(); const generation = ++ctx.searchGeneration;
    ctx.searching = true; ctx.candidates = []; $('relationshipSearchStatus').textContent = 'Searching tasks…'; renderRelationshipControls();
    let rows, next = null;
    if (ctx.user) {
        const controller = ctx.searchAbort = new AbortController(), timeout = setTimeout(() => controller.abort(), 15000);
        let result;
        try { result = await api('/api/tasks/search', { method: 'POST', quiet: true, signal: controller.signal, body: { workspace_id: ctx.workspace, q: ctx.query, limit: RELATIONSHIP_PAGE_SIZE, sort: 'title', cursor: ctx.cursors[page], as_of: ctx.asOf } }); }
        finally { clearTimeout(timeout); }
        if (!relationshipCurrent(ctx) || ctx.searchGeneration !== generation) return;
        ctx.searchAbort = null;
        if ([403, 404].includes(result.status)) { relationshipUnavailable(ctx); return; }
        const data = result.data;
        if (!result.ok || !Array.isArray(data?.items) || data.items.length > RELATIONSHIP_PAGE_SIZE || !Number.isSafeInteger(data.as_of) || (ctx.asOf !== null && ctx.asOf !== data.as_of) || !(data.next_cursor === null || typeof data.next_cursor === 'string' && data.next_cursor.length <= 8192)) {
            ctx.searching = false; ctx.searched = false; ctx.next = null; $('relationshipSearchStatus').textContent = result.data?.error || 'Search unavailable. Try again.'; renderRelationshipControls(); return;
        }
        rows = data.items; next = data.next_cursor; ctx.asOf = data.as_of;
        ctx.cursors = ctx.cursors.slice(0, page + 1); if (next) ctx.cursors.push(next);
    } else {
        const q = ctx.query.toLowerCase();
        const matches = getAnonTasks().filter(task => `${task.title} ${task.notes || ''} ${(task.tags || []).join(' ')}`.toLowerCase().includes(q)).sort((a, b) => a.title.localeCompare(b.title));
        rows = matches.slice(page * RELATIONSHIP_PAGE_SIZE, (page + 1) * RELATIONSHIP_PAGE_SIZE);
        next = (page + 1) * RELATIONSHIP_PAGE_SIZE < matches.length ? true : null;
    }
    if (!relationshipCurrent(ctx) || ctx.searchGeneration !== generation) return;
    ctx.candidates = rows.filter(row => row && String(row.id) !== ctx.id && typeof row.title === 'string' && (!ctx.user || typeof row.id === 'string' && row.workspace_id === ctx.task.workspace_id));
    ctx.page = page; ctx.next = next; ctx.searching = false; ctx.searched = true;
    $('relationshipSearchStatus').textContent = `Page ${page + 1}. ${ctx.candidates.length} eligible tasks shown.${next ? ' More results available.' : ''}`;
    renderRelationshipControls();
}

async function refreshRelationshipMain(ctx, parent = null) {
    if (state.user !== ctx.user || state.currentWorkspaceId !== ctx.workspace) return;
    await loadTasks();
    if (parent && state.user === ctx.user && state.currentWorkspaceId === ctx.workspace) await loadMainChildren(parent);
    if (relationshipCurrent(ctx) && !$('taskRelationshipsModal').contains(document.activeElement)) $('relationshipStatus').focus();
}

async function saveTaskRelationships(event) {
    event.preventDefault(); const ctx = relationshipContext;
    if (!relationshipWritable(ctx) || !ctx.task || ctx.loading || ctx.saving || ctx.review || !relationshipsDirty() || ctx.selected.length > MAX_PREREQUISITES) return;
    const selected = [...ctx.selected], milestone = ctx.milestone, patch = {};
    if (!sameRelationships(selected, relationshipIds(ctx.task))) patch.prerequisite_ids = selected;
    if (milestone !== ctx.task.milestone) patch.milestone = milestone;
    ctx.saving = true; clearRelationshipSearch(ctx); $('relationshipQuery').value = '';
    $('relationshipStatus').textContent = 'Saving dependencies…'; renderRelationshipControls();
    let result, persisted = true;
    if (ctx.user) {
        const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15000);
        try { result = await api(`/api/tasks/${encodeURIComponent(ctx.id)}`, { method: 'PUT', body: patch, version: ctx.task.version, quiet: true, signal: controller.signal }); }
        finally { clearTimeout(timeout); }
    } else {
        const current = guestRelationshipData(ctx)?.task;
        if (!current) result = { ok: false, status: 404 };
        else if (current.milestone !== ctx.task.milestone || !sameRelationships(relationshipIds(current), relationshipIds(ctx.task))) result = { ok: false, status: 409 };
        else {
            const saved = anonSetRelationships(ctx.id, milestone, selected); persisted = saved.persisted;
            result = { ok: saved.ok, status: saved.ok ? 200 : 422, data: saved.ok ? guestRelationshipData(ctx)?.task : { error: 'Could not save dependencies. Check for cycles or unavailable tasks and storage.' } };
        }
    }
    const confirmed = result.ok && relationshipTaskValid(result.data, ctx) && result.data.milestone === milestone && sameRelationships(relationshipIds(result.data), selected) && (!ctx.user || result.data.version === ctx.task.version + 1);
    if (!relationshipCurrent(ctx)) { if (confirmed) void refreshRelationshipMain(ctx, result.data.parent_id); return; }
    ctx.saving = false;
    if (confirmed) {
        ctx.task = result.data; ctx.selected = relationshipIds(ctx.task); ctx.milestone = ctx.task.milestone;
        await readTaskRelationships(ctx, true);
        if (relationshipCurrent(ctx) && !ctx.review) $('relationshipStatus').textContent = persisted ? 'Dependencies saved.' : 'Saved for this session. Browser storage is unavailable.';
        return;
    }
    if ([403,404].includes(result.status)) { relationshipUnavailable(ctx); return; }
    const uncertain = result.ok || result.status === 0 || result.status >= 500;
    ctx.review = uncertain || (!result.data?.busy && [409,412,428].includes(result.status));
    $('relationshipStatus').textContent = uncertain ? 'Save could not be confirmed. Review current dependencies before retrying.' : ctx.review ? 'Task changed. Review the current dependencies before saving.' : result.data?.error || 'Could not save dependencies.';
    renderRelationshipControls(); $('relationshipStatus').focus();
}

function bindTaskRelationships() {
    $('relationshipForm').addEventListener('submit', saveTaskRelationships);
    $('relationshipMilestone').addEventListener('change', event => { if (relationshipContext) { relationshipContext.milestone = event.target.checked; renderRelationshipControls(); } });
    $('relationshipRefresh').addEventListener('click', () => { if (relationshipContext) void readTaskRelationships(relationshipContext); });
    $('relationshipSearchForm').addEventListener('submit', event => { event.preventDefault(); if (relationshipContext) void searchRelationshipTasks(relationshipContext, 0, true); });
    $('relationshipQuery').addEventListener('input', () => {
        if (!relationshipContext) return;
        clearRelationshipSearch(relationshipContext); $('relationshipSearchStatus').textContent = 'Press Search to find matching tasks.';
        renderRelationshipControls();
    });
    $('relationshipPrevious').addEventListener('click', () => { if (relationshipContext) void searchRelationshipTasks(relationshipContext, relationshipContext.page - 1); });
    $('relationshipNext').addEventListener('click', () => { if (relationshipContext) void searchRelationshipTasks(relationshipContext, relationshipContext.page + 1); });
    $('taskRelationshipsModal').addEventListener('click', event => {
        const button = event.target.closest('[data-relationship-action]'), ctx = relationshipContext;
        if (!button || !relationshipWritable(ctx) || ctx.loading || ctx.saving) return;
        const id = button.dataset.id;
        if (button.dataset.relationshipAction === 'remove') ctx.selected = ctx.selected.filter(item => item !== id);
        else if (ctx.selected.length < MAX_PREREQUISITES && !ctx.selected.includes(id)) {
            const row = ctx.candidates.find(item => String(item.id) === id);
            if (row) { ctx.selected.push(id); ctx.details.set(id, row); }
        }
        renderRelationshipControls();
        if (button.dataset.relationshipAction === 'add') $('relationshipLinks').querySelector(`[data-id="${CSS.escape(id)}"]`)?.focus();
        else ($('relationshipLinks').querySelector('button') || $('relationshipQuery')).focus();
    });
}
