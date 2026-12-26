'use strict';

// Planning owns one range and one result page, independently of the main
// list/board. Signed-in reads use the existing scoped finder; guest reads use
// the Zig/WASM store. Neither path treats a partial page as a complete month.
const PLANNER_PAGE_SIZE = 50;
const planner = {
    session: null, generation: 0, abort: null, mode: 'month', anchor: '', selected: '',
    range: null, query: null, rows: [], page: 0, cursors: [null], next: null, asOf: null,
    localTotal: null, loaded: false, loading: false, error: '', notice: '', edit: null,
    saving: false, reviewing: false, drag: null,
};

function plannerCurrent(session = planner.session) {
    return !!session && planner.session === session && state.user === session.user &&
        state.currentWorkspaceId === session.workspace && !$('plannerModal').hidden;
}

function plannerBusy() { return planner.loading || planner.saving || planner.reviewing; }
function plannerDirty() { return planner.saving || !!planner.edit && planner.edit.value !== planner.edit.original; }

function abortPlannerRead() {
    planner.generation++;
    planner.abort?.abort(); planner.abort = null;
    planner.loading = false; planner.reviewing = false; planner.drag = null;
}

function clearPlanner() {
    abortPlannerRead();
    Object.assign(planner, { session: null, range: null, query: null, rows: [], page: 0,
        cursors: [null], next: null, asOf: null, localTotal: null, loaded: false,
        error: '', notice: '', edit: null, saving: false });
    $('plannerCalendar').replaceChildren(); $('plannerAgendaItems').replaceChildren();
    $('plannerStatus').textContent = ''; $('plannerNotice').textContent = '';
    $('plannerScope').textContent = ''; $('plannerEditTitle').textContent = '';
    $('plannerEditCurrent').textContent = ''; $('plannerMoveStatus').textContent = '';
    $('plannerDueInput').value = ''; $('plannerDateForm').hidden = true;
}

function resetPlanner() {
    if (!$('plannerModal').hidden) hideModal('plannerModal', true);
    else clearPlanner();
}

// A task write, including a write begun before the planner was opened, makes
// existing search cursors stale. Suppress late reads and retain only an
// explicitly unsaved rescheduling draft until the caller refreshes.
function invalidatePlannerRead() {
    if (!plannerCurrent()) return;
    abortPlannerRead();
    Object.assign(planner, { rows: [], loaded: false, page: 0, cursors: [null],
        next: null, asOf: null, localTotal: null, error: planner.saving ? '' : 'Tasks changed. Refresh planning to see the current dates.' });
    renderPlanner();
}

function plannerDiscardEdit() {
    if (planner.saving || planner.reviewing) return false;
    if (plannerDirty() && !window.confirm('Discard the unsaved date change?')) return false;
    planner.edit = null;
    return true;
}

function openPlanner() {
    if (isLoggedIn() && !state.currentWorkspaceId) { toast('Choose a workspace first.', 'info'); return; }
    clearPlanner();
    planner.session = { user: state.user, workspace: state.currentWorkspaceId };
    planner.mode = window.matchMedia('(min-width:40rem)').matches ? 'month' : 'week';
    planner.anchor = planner.selected = plannerDayKey(new Date());
    $('plannerFilter').value = 'all';
    $('plannerScope').textContent = isLoggedIn() ? currentWorkspace()?.name || 'Selected workspace' : 'Personal space · On this device';
    showModal('plannerModal'); $('plannerTitle').focus();
    void loadPlannerPage(0, true);
}

function plannerStartRange() {
    const milestones = planner.mode === 'milestones';
    planner.range = planner.mode === 'unscheduled' || milestones ? null : plannerRange(planner.mode, planner.anchor);
    const query = { workspace_id: planner.session.workspace, status: $('plannerFilter').value,
        limit: PLANNER_PAGE_SIZE, sort: planner.range || milestones ? 'due_asc' : 'created_desc', due: planner.range ? 'range' : milestones ? 'any' : 'none', milestones_only: milestones };
    if (planner.range) {
        query.due_from = Math.max(0, +planner.range.start);
        query.due_before = +planner.range.end;
        const days = planner.range.days.map(plannerDayKey);
        if (!days.includes(planner.selected)) planner.selected = days.includes(planner.anchor) ? planner.anchor : days[0];
    }
    planner.query = query;
    Object.assign(planner, { cursors: [null], next: null, asOf: null, page: 0, localTotal: null });
}

function validPlannerTask(task, session) {
    return task && typeof task.id === 'string' && typeof task.title === 'string' &&
        Number.isSafeInteger(task.version) && task.version >= 0 &&
        (task.workspace_id === session.workspace || task.workspace_id === null) &&
        (task.due_date === null || typeof task.due_date === 'string' && Number.isFinite(+new Date(task.due_date)));
}

function plannerMatchesPeriod(task, query) {
    if (query.milestones_only && !task.milestone) return false;
    if (query.due === 'any') return true;
    if (query.due === 'none') return !task.due_date;
    const due = task.due_date ? +new Date(task.due_date) : NaN;
    return due >= query.due_from && due < query.due_before;
}

function plannerGuestPage(page) {
    const query = planner.query;
    const allTasks = getAnonTasks();
    const tasks = allTasks.filter(task => plannerMatchesPeriod(task, query) &&
        (query.status === 'all' || (query.status === 'done' ? !!task.completed : !task.completed)));
    tasks.sort((a, b) => query.due === 'none' ? Number(b.id) - Number(a.id) :
        ((a.due_date ? +new Date(a.due_date) : Number.MAX_SAFE_INTEGER) - (b.due_date ? +new Date(b.due_date) : Number.MAX_SAFE_INTEGER)) || Number(a.id) - Number(b.id));
    planner.localTotal = tasks.length;
    planner.rows = tasks.slice(page * PLANNER_PAGE_SIZE, (page + 1) * PLANNER_PAGE_SIZE);
    if (query.milestones_only) {
        const done = new Set(allTasks.filter(task => task.completed).map(task => task.id));
        planner.rows = planner.rows.map(task => ({ ...task, prerequisites_done: taskPrerequisiteIds(task).filter(id => done.has(id)).length }));
    }
    planner.page = page; planner.loaded = true;
    planner.next = (page + 1) * PLANNER_PAGE_SIZE < tasks.length ? true : null;
}

async function loadPlannerPage(page = 0, fresh = false) {
    if (!plannerCurrent()) return false;
    abortPlannerRead();
    if (fresh) plannerStartRange();
    if (!planner.query || page < 0 || page >= 200 || (planner.session.user && page >= planner.cursors.length)) return false;
    Object.assign(planner, { rows: [], loaded: false, loading: true, error: '', drag: null });
    renderPlanner();
    if (!planner.session.user) {
        plannerGuestPage(page); planner.loading = false; renderPlanner(); return true;
    }
    const session = planner.session, generation = planner.generation;
    const controller = planner.abort = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let result;
    try {
        result = await api('/api/tasks/search', { method: 'POST', quiet: true, signal: controller.signal,
            body: { ...planner.query, cursor: planner.cursors[page], as_of: planner.asOf } });
    } finally { clearTimeout(timeout); }
    if (!plannerCurrent(session) || generation !== planner.generation) return false;
    planner.abort = null; planner.loading = false;
    const data = result.data;
    if (!result.ok || !Array.isArray(data?.items) || data.items.length > PLANNER_PAGE_SIZE ||
        !Number.isSafeInteger(data.as_of) || data.as_of <= 0 || (planner.asOf !== null && planner.asOf !== data.as_of) ||
        !(data.next_cursor === null || typeof data.next_cursor === 'string' && data.next_cursor.length > 0 && data.next_cursor.length <= 8192 && data.items.length > 0) ||
        data.items.some(task => !validPlannerTask(task, session) || !plannerMatchesPeriod(task, planner.query) || (planner.query.milestones_only && (!Number.isSafeInteger(task.prerequisites_done) || task.prerequisites_done < 0 || task.prerequisites_done > taskPrerequisiteIds(task).length))) ||
        new Set(data.items.map(task => task.id)).size !== data.items.length) {
        planner.error = result.data?.error || 'Planning did not load. Refresh to try again.';
        if ([403, 404].includes(result.status)) {
            planner.edit = null; planner.notice = ''; $('plannerScope').textContent = 'Workspace unavailable';
        }
        planner.next = null; renderPlanner(); return false;
    }
    planner.rows = data.items; planner.page = page; planner.asOf = data.as_of; planner.next = data.next_cursor;
    planner.cursors = planner.cursors.slice(0, page + 1);
    if (data.next_cursor) planner.cursors.push(data.next_cursor);
    planner.loaded = true; renderPlanner(); return true;
}

function plannerPartial() { return planner.page > 0 || Boolean(planner.next); }
function plannerForDay(key) { return planner.rows.filter(task => task.due_date && plannerDayKey(new Date(task.due_date)) === key); }
function plannerTask(id) { return planner.rows.find(task => String(task.id) === String(id)); }
function plannerWritable() { return plannerCurrent() && canWrite(); }

function plannerDateTitle(date) {
    return new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(date);
}

function plannerPeriodTitle() {
    if (planner.mode === 'unscheduled') return 'Tasks without a deadline';
    if (planner.mode === 'milestones') return 'Workspace milestones';
    if (planner.mode === 'day') return plannerDateTitle(plannerDay(planner.anchor));
    const format = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    if (planner.mode === 'week') return `${format.format(planner.range.start)} – ${format.format(plannerAddDays(planner.range.end, -1))}`;
    return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(plannerDay(planner.anchor));
}

function plannerStatusText() {
    if (planner.saving) return 'Saving deadline…';
    if (planner.loading) return 'Loading scheduled tasks…';
    if (planner.error) return planner.error;
    if (!planner.loaded) return 'Refresh to load planning.';
    const count = planner.rows.length;
    if (planner.mode === 'milestones') return `${count} milestone${count === 1 ? '' : 's'} shown${plannerPartial() ? ` · Page ${planner.page + 1}. ${planner.next ? 'More milestones available.' : 'Last page.'}` : '.'}`;
    if (plannerPartial()) return `Page ${planner.page + 1} · ${count} tasks shown. ${planner.next ? 'More tasks available.' : 'Last page.'} Dates show this page only.${planner.page >= 199 && planner.next ? ' Choose a shorter period to continue.' : ''}`;
    return `${count} ${planner.mode === 'unscheduled' ? 'unscheduled' : 'scheduled'} ${count === 1 ? 'task' : 'tasks'}${planner.mode === 'unscheduled' ? '' : ' in this period'}.`;
}

function plannerMakeAction(label, action, id) {
    const button = document.createElement('button'); button.type = 'button';
    button.className = 'btn btn-ghost btn-sm'; button.textContent = label;
    button.dataset.planAction = action; button.dataset.task = String(id);
    button.disabled = plannerBusy(); return button;
}

function plannerRenderRow(task) {
    const row = document.createElement('li'); row.className = 'planner-row';
    row.dataset.plannerTask = String(task.id); row.draggable = plannerWritable() && !plannerBusy();
    const text = document.createElement('div');
    const title = document.createElement('div'); title.className = `planner-task-title${task.completed ? ' completed' : ''}`; title.textContent = task.title;
    const meta = document.createElement('p'); meta.className = 'planner-meta';
    const required = taskPrerequisiteIds(task).length;
    const progress = required && Number.isSafeInteger(task.prerequisites_done) ? `${task.prerequisites_done}/${required} prerequisites done` : required ? `${required} prerequisite${required === 1 ? '' : 's'}` : '';
    const details = [task.milestone ? '◆ Milestone' : '', task.parent_id ? 'Subtask' : '', task.due_date ? formatDate(task.due_date) : 'No deadline', STATUS_LABEL[taskStatus(task)], progress, task.priority === 'high' ? 'High priority' : '', isOverdue(task) ? 'Overdue' : '', taskEffortSummary(task)].filter(Boolean);
    meta.textContent = details.join(' · '); text.append(title, meta);
    const actions = document.createElement('div'); actions.className = 'planner-row-actions';
    actions.append(plannerMakeAction('Open task', 'open-task', task.id));
    if (task.milestone || required) actions.append(plannerMakeAction('Dependencies', 'relationships', task.id));
    if (plannerWritable()) actions.append(plannerMakeAction('Reschedule', 'reschedule', task.id));
    row.append(text, actions); return row;
}

function plannerRenderList(tasks) {
    const list = document.createElement('ul'); list.className = 'planner-task-list';
    for (const task of tasks) list.appendChild(plannerRenderRow(task));
    if (!tasks.length) {
        const empty = document.createElement('li'); empty.className = 'planner-empty';
        empty.textContent = plannerPartial() ? 'No tasks on this page.' : planner.mode === 'unscheduled' ? 'No unscheduled tasks.' : planner.mode === 'milestones' ? 'No milestones match these filters.' : 'No scheduled tasks.';
        list.appendChild(empty);
    }
    return list;
}

function plannerRenderCalendar() {
    const calendar = $('plannerCalendar'); calendar.replaceChildren();
    const anchorMonth = plannerDay(planner.anchor).getMonth(), today = plannerDayKey(new Date());
    for (const name of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) {
        const header = document.createElement('div'); header.className = 'planner-weekday'; header.textContent = name; calendar.appendChild(header);
    }
    for (const date of planner.range.days) {
        const key = plannerDayKey(date), tasks = plannerForDay(key);
        const cell = document.createElement('div'); cell.className = 'planner-day-cell'; cell.dataset.dropDay = key;
        cell.classList.toggle('outside-month', date.getMonth() !== anchorMonth); cell.classList.toggle('selected', planner.selected === key);
        const button = document.createElement('button'); button.type = 'button';
        button.className = `planner-day-select${key === today ? ' today' : ''}`; button.dataset.plannerDaySelect = key;
        button.setAttribute('aria-pressed', String(planner.selected === key));
        button.setAttribute('aria-label', `${plannerDateTitle(date)}, ${tasks.length} ${plannerPartial() ? 'tasks on this page' : 'tasks'}`);
        button.disabled = plannerBusy() || !plannerDay(key);
        if (key === today) button.setAttribute('aria-current', 'date');
        const number = document.createElement('span'); number.textContent = String(date.getDate()); button.appendChild(number);
        if (tasks.length) { const count = document.createElement('span'); count.className = 'planner-day-count'; count.textContent = tasks.length; button.appendChild(count); }
        cell.appendChild(button);
        const events = document.createElement('div'); events.className = 'planner-events';
        for (const task of tasks.slice(0, 2)) {
            const event = document.createElement('button'); event.type = 'button';
            event.className = `planner-event${task.priority === 'high' ? ' high' : ''}${task.completed ? ' completed' : ''}`;
            event.textContent = task.milestone ? `◆ ${task.title}` : task.title; event.title = task.milestone ? `Milestone: ${task.title}` : task.title; event.dataset.plannerTask = String(task.id);
            event.dataset.planAction = 'open-task'; event.dataset.task = String(task.id); event.disabled = plannerBusy();
            event.draggable = plannerWritable() && !plannerBusy(); events.appendChild(event);
        }
        if (tasks.length > 2) { const more = document.createElement('span'); more.className = 'planner-event-more'; more.textContent = `+${tasks.length - 2} on this page`; events.appendChild(more); }
        cell.appendChild(events); calendar.appendChild(cell);
    }
}

function plannerRenderAgenda() {
    const content = $('plannerAgendaItems'); content.replaceChildren();
    if (planner.mode === 'month') {
        $('plannerAgendaTitle').textContent = plannerDateTitle(plannerDay(planner.selected));
        content.appendChild(plannerRenderList(plannerForDay(planner.selected)));
    } else if (planner.mode === 'unscheduled' || planner.mode === 'milestones') {
        $('plannerAgendaTitle').textContent = planner.mode === 'milestones' ? 'Milestones' : 'Unscheduled tasks';
        content.appendChild(plannerRenderList(planner.rows));
    } else {
        $('plannerAgendaTitle').textContent = planner.mode === 'week' ? 'Weekly agenda' : 'Daily agenda';
        for (const date of planner.range.days) {
            const section = document.createElement('section'); section.className = 'planner-agenda-day';
            const key = plannerDayKey(date); section.dataset.dropDay = key;
            const heading = document.createElement('h4'); heading.textContent = plannerDateTitle(date);
            section.append(heading, plannerRenderList(plannerForDay(key))); content.appendChild(section);
        }
    }
}

function renderPlannerEdit() {
    const edit = planner.edit;
    $('plannerDateForm').hidden = !edit;
    if (!edit) {
        $('plannerEditTitle').textContent = ''; $('plannerEditCurrent').textContent = '';
        $('plannerDueInput').value = ''; $('plannerMoveStatus').textContent = '';
        return;
    }
    $('plannerEditTitle').textContent = edit.task.title;
    $('plannerEditCurrent').textContent = `Current deadline: ${edit.task.due_date ? formatDate(edit.task.due_date) : 'No deadline'}`;
    const input = $('plannerDueInput'); input.value = edit.value; refreshDueDateMin(input);
    input.disabled = planner.saving || planner.reviewing || !plannerWritable();
    $('plannerMoveStatus').textContent = edit.error || '';
    $('plannerSaveDate').disabled = planner.saving || planner.reviewing || edit.conflict || !plannerWritable();
    $('plannerClearDate').disabled = $('plannerSaveDate').disabled || !edit.value;
    $('plannerReviewDate').hidden = !edit.conflict;
    $('plannerReviewDate').disabled = planner.reviewing || planner.saving;
    $('plannerCancelEdit').disabled = planner.saving || planner.reviewing;
}

function renderPlanner() {
    if (!plannerCurrent()) return;
    const busy = plannerBusy(), month = planner.mode === 'month', scheduled = planner.mode !== 'unscheduled' && planner.mode !== 'milestones';
    $('plannerPeriod').textContent = planner.range || !scheduled ? plannerPeriodTitle() : '';
    $('plannerPeriodControls').hidden = !scheduled;
    $('plannerJumpDate').value = planner.anchor;
    if (planner.query) $('plannerFilter').value = planner.query.status;
    $('plannerStatus').textContent = plannerStatusText(); $('plannerNotice').textContent = planner.notice;
    for (const button of $('plannerModal').querySelectorAll('[data-planner-mode]')) {
        button.setAttribute('aria-pressed', String(button.dataset.plannerMode === planner.mode)); button.disabled = planner.saving || planner.reviewing;
    }
    for (const id of ['plannerFilter', 'plannerRefresh', 'plannerToday', 'plannerJumpDate']) $(id).disabled = planner.saving || planner.reviewing;
    $('plannerPreviousPeriod').disabled = planner.saving || planner.reviewing || !plannerShift(planner.mode, planner.anchor, -1);
    $('plannerNextPeriod').disabled = planner.saving || planner.reviewing || !plannerShift(planner.mode, planner.anchor, 1);
    $('plannerPreviousPage').disabled = busy || !planner.loaded || planner.page === 0;
    $('plannerNextPage').disabled = busy || !planner.loaded || !planner.next || planner.page >= 199;
    $('plannerLayout').classList.toggle('month-view', month);
    $('plannerCalendar').hidden = !month || !planner.loaded;
    $('plannerAgenda').hidden = !planner.loaded;
    $('plannerOpenDay').hidden = !month; $('plannerOpenDay').disabled = busy || !plannerDay(planner.selected);
    if (planner.loaded) {
        if (month) plannerRenderCalendar();
        else $('plannerCalendar').replaceChildren();
        plannerRenderAgenda();
    } else { $('plannerCalendar').replaceChildren(); $('plannerAgendaItems').replaceChildren(); }
    renderPlannerEdit();
}

function plannerNavigate(mode, anchor = planner.anchor) {
    if (!plannerCurrent() || !plannerDay(anchor) || !plannerDiscardEdit()) { renderPlanner(); return; }
    planner.mode = mode; planner.anchor = planner.selected = anchor; planner.notice = '';
    void loadPlannerPage(0, true);
}

function plannerPageChange(delta) {
    if (plannerBusy() || !plannerDiscardEdit()) return;
    void loadPlannerPage(planner.page + delta);
}

function beginPlannerEdit(task, proposed = null, focus = true) {
    if (!task || !plannerWritable() || plannerBusy() || !plannerDiscardEdit()) return false;
    if (taskDrafts.get(String(task.id))?.dirty) { toast('Save or discard this task’s open editor before changing its deadline.', 'info'); return false; }
    const original = plannerLocalDateTime(task.due_date);
    planner.edit = { task, original, value: proposed ?? original, conflict: false, error: '' };
    renderPlannerEdit();
    if (focus) { $('plannerDueInput').focus(); $('plannerDateForm').scrollIntoView({ block: 'nearest' }); }
    return true;
}

function plannerDateEquals(task, due) {
    return !!task && (due ? !!task.due_date && +new Date(task.due_date) === +new Date(due) : !task.due_date);
}

async function savePlannerDate() {
    const edit = planner.edit;
    if (!edit || edit.conflict || !plannerWritable() || plannerBusy()) return;
    if (edit.value === edit.original) { edit.error = 'The deadline is unchanged.'; renderPlannerEdit(); return; }
    const parsed = edit.value ? plannerParseDue(edit.value) : null;
    if (edit.value && (!parsed || +parsed < Date.now() - 60000)) {
        edit.error = 'Choose a valid future date and time in your timezone.'; renderPlannerEdit(); $('plannerDueInput').focus(); return;
    }
    const due = edit.value ? toApiDueDate(edit.value) : '';
    const session = planner.session;
    planner.saving = true; planner.notice = ''; edit.error = ''; renderPlanner();
    let saved = false;
    if (!session.user) {
        const task = getAnonTasks().find(item => String(item.id) === String(edit.task.id));
        if (task) {
            anonUpdate(task.id, { title: task.title, dueDate: due || null, priority: task.priority, notes: task.notes, tags: task.tags });
            saved = plannerDateEquals(getAnonTasks().find(item => String(item.id) === String(task.id)), due);
        }
        if (!saved) edit.error = 'The local deadline could not be updated.';
    } else {
        const result = await api(`/api/tasks/${encodeURIComponent(edit.task.id)}`, { method: 'PUT', body: { due_date: due }, version: edit.task.version, quiet: true });
        if (!plannerCurrent(session) || planner.edit !== edit) {
            if (state.user === session.user && state.currentWorkspaceId === session.workspace && result.ok) void loadTasks();
            return;
        }
        saved = result.ok && validPlannerTask(result.data, session) && result.data.id === edit.task.id &&
            result.data.version > edit.task.version && plannerDateEquals(result.data, due);
        if (!saved) {
            if ([403, 404].includes(result.status)) {
                planner.edit = null; planner.error = 'This task or workspace is unavailable.'; planner.saving = false; renderPlanner(); return;
            }
            edit.conflict = [0, 409, 412, 428].includes(result.status) || result.ok;
            edit.error = edit.conflict ? 'The update was not confirmed. Review the current task before applying your date again.' : result.data?.error || 'Could not change the deadline. Your proposed date is retained.';
        }
    }
    if (!plannerCurrent(session)) return;
    planner.saving = false;
    if (!saved) { renderPlanner(); if (edit.conflict) $('plannerReviewDate').focus(); else $('plannerDueInput').focus(); return; }
    planner.edit = null; planner.notice = due ? 'Deadline updated.' : 'Deadline removed.';
    announce(planner.notice);
    await loadPlannerPage(0, true);
    if (state.user === session.user && state.currentWorkspaceId === session.workspace) await loadTasks();
}

async function reviewPlannerDate() {
    const edit = planner.edit;
    if (!edit?.conflict || !plannerCurrent() || plannerBusy()) return;
    abortPlannerRead(); const controller = planner.abort = new AbortController();
    const session = planner.session, generation = planner.generation;
    planner.reviewing = true; edit.error = 'Reading the current task…'; renderPlannerEdit();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let result;
    try { result = await api(`/api/tasks/${encodeURIComponent(edit.task.id)}`, { quiet: true, signal: controller.signal }); }
    finally { clearTimeout(timeout); }
    if (!plannerCurrent(session) || generation !== planner.generation || planner.edit !== edit) return;
    planner.abort = null; planner.reviewing = false;
    if (result.ok && validPlannerTask(result.data, session) && result.data.id === edit.task.id) {
        edit.task = result.data; edit.original = plannerLocalDateTime(result.data.due_date); edit.conflict = false;
        edit.error = 'Current deadline loaded. Your proposed date is retained. Save to apply it.';
    } else if ([403, 404].includes(result.status) || result.ok) {
        planner.edit = null; planner.error = 'This task or workspace is unavailable.';
    } else edit.error = 'Could not review the current task. Retry before saving.';
    renderPlanner();
}

function openPlannerTask(task) {
    if (!task || !plannerCurrent() || !plannerDiscardEdit() || !leaveMainDrafts()) return;
    hideModal('plannerModal', true);
    if (isLoggedIn()) { void openMainTask(task); return; }
    state.search = ''; state.filter = 'all'; state.tagFilter = null; state.activeSavedView = ''; state.completedCollapsed = false;
    state.tasks = getAnonTasks(); setView('list');
    const ordered = [...sortTasks(state.tasks.filter(item => !item.completed)), ...sortTasks(state.tasks.filter(item => item.completed))];
    const index = ordered.findIndex(item => String(item.id) === String(task.id));
    if (index < 0) { toast('Task unavailable.', 'error'); return; }
    state.taskPage = Math.floor(index / TASKS_PER_PAGE); renderTasks();
    const target = [...document.querySelectorAll('[data-act="toggle"]')].find(el => el.dataset.id === String(task.id))?.closest('li');
    if (target) { target.tabIndex = -1; target.scrollIntoView({ block: 'center' }); target.focus({ preventScroll: true }); }
}

function bindPlanner() {
    $('openPlanner').addEventListener('click', openPlanner);
    $('plannerFilter').addEventListener('change', () => plannerNavigate(planner.mode));
    $('plannerRefresh').addEventListener('click', () => plannerNavigate(planner.mode));
    $('plannerToday').addEventListener('click', () => plannerNavigate(planner.mode, plannerDayKey(new Date())));
    $('plannerJumpDate').addEventListener('change', event => { if (plannerDay(event.target.value)) plannerNavigate(planner.mode, event.target.value); else renderPlanner(); });
    for (const [id, delta] of [['plannerPreviousPeriod', -1], ['plannerNextPeriod', 1]]) {
        $(id).addEventListener('click', () => { const anchor = plannerShift(planner.mode, planner.anchor, delta); if (anchor) plannerNavigate(planner.mode, anchor); });
    }
    $('plannerPreviousPage').addEventListener('click', () => plannerPageChange(-1));
    $('plannerNextPage').addEventListener('click', () => plannerPageChange(1));
    $('plannerOpenDay').addEventListener('click', () => plannerNavigate('day', planner.selected));
    $('plannerModal').addEventListener('click', event => {
        const mode = event.target.closest('[data-planner-mode]');
        if (mode) { plannerNavigate(mode.dataset.plannerMode, planner.selected); return; }
        const day = event.target.closest('[data-planner-day-select]');
        if (day && !plannerBusy()) {
            planner.selected = day.dataset.plannerDaySelect; renderPlanner();
            $('plannerCalendar').querySelector(`[data-planner-day-select="${CSS.escape(planner.selected)}"]`)?.focus(); return;
        }
        const action = event.target.closest('[data-plan-action]');
        if (!action || plannerBusy()) return;
        const task = plannerTask(action.dataset.task);
        if (action.dataset.planAction === 'open-task') openPlannerTask(task);
        if (action.dataset.planAction === 'relationships' && task && plannerDiscardEdit() && leaveMainDrafts()) {
            hideModal('plannerModal', true); openTaskRelationships(task.id);
        }
        if (action.dataset.planAction === 'reschedule') beginPlannerEdit(task);
    });
    $('plannerDueInput').addEventListener('input', event => { if (planner.edit) planner.edit.value = event.target.value; });
    $('plannerDateForm').addEventListener('submit', event => { event.preventDefault(); void savePlannerDate(); });
    $('plannerClearDate').addEventListener('click', () => { if (planner.edit) { planner.edit.value = ''; void savePlannerDate(); } });
    $('plannerCancelEdit').addEventListener('click', () => { if (!planner.saving && !planner.reviewing) { planner.edit = null; renderPlannerEdit(); $('plannerStatus').focus(); } });
    $('plannerReviewDate').addEventListener('click', reviewPlannerDate);

    const layout = $('plannerLayout');
    const clearDropTargets = () => layout.querySelectorAll('.planner-drop-target').forEach(el => el.classList.remove('planner-drop-target'));
    layout.addEventListener('dragstart', event => {
        const item = event.target.closest('[data-planner-task]');
        if (!item || !plannerWritable() || plannerBusy() || !plannerTask(item.dataset.plannerTask)) { event.preventDefault(); return; }
        planner.drag = { id: item.dataset.plannerTask, generation: planner.generation };
        event.dataTransfer.setData('text/plain', planner.drag.id); event.dataTransfer.effectAllowed = 'move';
    });
    layout.addEventListener('dragover', event => {
        const day = event.target.closest('[data-drop-day]');
        if (!day || !planner.drag || planner.drag.generation !== planner.generation || !plannerWritable() || plannerBusy() || !plannerDay(day.dataset.dropDay)) return;
        event.preventDefault(); clearDropTargets(); day.classList.add('planner-drop-target'); event.dataTransfer.dropEffect = 'move';
    });
    layout.addEventListener('dragleave', event => event.target.closest('[data-drop-day]')?.classList.remove('planner-drop-target'));
    layout.addEventListener('dragend', () => { clearDropTargets(); planner.drag = null; });
    layout.addEventListener('drop', event => {
        const day = event.target.closest('[data-drop-day]'), drag = planner.drag;
        clearDropTargets(); planner.drag = null;
        if (!day || !drag || drag.generation !== planner.generation || !plannerWritable() || plannerBusy() || event.dataTransfer.getData('text/plain') !== drag.id) return;
        event.preventDefault(); const task = plannerTask(drag.id);
        const proposed = task && plannerMoveValue(task.due_date, day.dataset.dropDay);
        if (proposed && beginPlannerEdit(task, proposed, false)) void savePlannerDate();
    });
}
