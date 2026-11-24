'use strict';

let commentContext = null;
const commentKey = () => crypto.randomUUID().replaceAll('-', '');
const commentPath = ctx => `/api/tasks/${encodeURIComponent(ctx.task)}/comments`;
const commentCurrent = ctx => commentContext === ctx && state.user === ctx.user && state.currentWorkspaceId === ctx.originWorkspace && !$('taskCommentsModal').hidden;
const mentionIds = mentions => (mentions || []).map(m => m.user_id).sort().join(',');
function commentDraftChanged() {
    const ctx = commentContext;
    return Boolean(ctx && (ctx.edit ? $('taskCommentBody').value !== ctx.edit.body || mentionIds(ctx.mentions) !== mentionIds(ctx.edit.mentions) : $('taskCommentBody').value.trim() || ctx.mentions.length));
}
function taskCommentsDirty() { return Boolean(commentContext?.busy || commentDraftChanged()); }
function taskCommentButton(task) { return iconButton(`Comments for ${task.title}`, '💬', 'icon-btn', { commentTask: task.id }); }
function clearTaskComments() {
    commentContext?.memberAbort?.abort(); commentContext?.readAbort?.abort(); commentContext?.writeAbort?.abort(); commentContext = null;
    $('taskCommentForm').reset(); $('taskCommentsTask').textContent = ''; $('taskCommentList').replaceChildren();
    $('taskCommentsStatus').textContent = ''; $('taskCommentsAccess').textContent = ''; $('taskCommentLatest').textContent = '';
    $('taskCommentConflict').hidden = true; $('taskCommentForm').hidden = true;
    $('commentMentionSelection').replaceChildren(); $('commentMemberResults').replaceChildren(); $('commentMemberSearch').value = ''; $('commentMemberStatus').textContent = ''; $('moreCommentMembers').hidden = true;
    $('taskCommentBody').disabled = false; $('taskCommentForm').removeAttribute('aria-busy');
}
function resetTaskComments() { clearTaskComments(); if (!$('taskCommentsModal').hidden) hideModal('taskCommentsModal', true); }
function validComment(row, ctx) {
    return row && typeof row.id === 'string' && row.id.startsWith('task_comments:') && row.task_id === ctx.task && row.workspace_id === ctx.workspace &&
        Array.isArray(row.mentions) && row.mentions.length <= 5 && row.mentions.every(m => typeof m.user_id === 'string' && m.user_id.startsWith('users:') && typeof m.name === 'string') && Number.isSafeInteger(row.mention_slots) && row.mention_slots >= 0 && row.mention_slots <= 5 && typeof row.author_id === 'string' && typeof row.author_name === 'string' && typeof row.body === 'string' && new TextEncoder().encode(row.body).length <= 2000 &&
        Number.isSafeInteger(row.seq) && row.seq > 0 && Number.isSafeInteger(row.version) && row.version >= 0 &&
        Number.isFinite(Date.parse(row.created_at)) && (row.deleted_at === null || Number.isFinite(Date.parse(row.deleted_at)));
}
function commentControls() {
    const ctx = commentContext; if (!ctx) return;
    const waiting = ctx.loading || ctx.busy, writable = ctx.loaded && ctx.writable;
    $('taskCommentForm').hidden = !writable && !$('taskCommentBody').value;
    $('commentMentionPicker').disabled = waiting || !writable || ctx.locked;
    renderCommentMentions(ctx);
    $('taskCommentBody').disabled = waiting; $('taskCommentBody').readOnly = !writable;
    if (waiting) $('taskCommentForm').setAttribute('aria-busy', 'true'); else $('taskCommentForm').removeAttribute('aria-busy');
    $('taskCommentList').querySelectorAll('button').forEach(button => { button.disabled = waiting; });
    $('saveTaskComment').textContent = ctx.edit ? 'Save comment' : 'Post comment';
    $('taskCommentBodyLabel').textContent = ctx.edit ? 'Edit your comment' : 'Add a comment';
    $('saveTaskComment').disabled = !writable || waiting || ctx.locked || !commentDraftChanged() || (!ctx.edit && (ctx.retained >= 100 || ctx.limitReached));
    $('cancelTaskComment').disabled = waiting;
    $('cancelTaskComment').hidden = !ctx.edit && !$('taskCommentBody').value && !ctx.pending;
    $('refreshTaskComments').disabled = waiting;
    $('previousTaskComments').disabled = waiting || ctx.page === 0;
    $('nextTaskComments').disabled = waiting || ctx.next === null;
    $('taskCommentPages').hidden = !ctx.loaded || (ctx.page === 0 && ctx.next === null);
    $('taskCommentConflict').hidden = !ctx.latest;
    if (ctx.latest) {
        const removed = ctx.latest.missing || ctx.latest.deleted_at;
        $('taskCommentConflictText').textContent = removed ? 'This comment was removed. Your text is kept; you can choose to use it in a new comment.' : 'The current comment differs from your draft. Review it before choosing which text to keep.';
        $('taskCommentLatest').textContent = removed ? 'Comment removed' : ctx.latest.body + (ctx.latest.mentions?.length ? '\nMentions: ' + ctx.latest.mentions.map(m => m.name).join(', ') : '');
        const use = $('taskCommentConflict').querySelector('[data-comment-act="use-current"]');
        const keep = $('taskCommentConflict').querySelector('[data-comment-act="keep-draft"]');
        use.textContent = removed ? 'Discard my draft' : 'Use current comment';
        keep.textContent = removed ? 'Keep as a new comment' : 'Keep my draft';
        use.disabled = waiting; keep.disabled = waiting || !writable;
    }
    $('taskCommentsAccess').textContent = ctx.loaded ? (ctx.archived ? 'Archived workspace: this discussion is read-only.' : !writable ? 'You can read this discussion. A workspace member can post.' : 'Oldest to newest, 25 per page. Teammate updates appear when you refresh.') : '';
}
function renderTaskComments() {
    const ctx = commentContext; if (!ctx) return;
    const list = $('taskCommentList'); list.replaceChildren();
    for (const row of ctx.items) {
        const item = document.createElement('li'); item.className = 'comment-item'; item.dataset.commentId = row.id;
        const heading = document.createElement('div'); heading.className = 'comment-heading';
        const name = document.createElement('strong'); name.textContent = row.author_name;
        const when = document.createElement('time'); when.dateTime = row.created_at; when.textContent = new Date(row.created_at).toLocaleString() + (row.updated_at && !row.deleted_at ? ' · edited' : '');
        heading.append(name, when);
        const body = document.createElement('p'); body.className = 'comment-body'; body.textContent = row.deleted_at ? 'Comment removed' : row.body;
        const actions = document.createElement('div'); actions.className = 'comment-actions';
        for (const [act, label, allowed] of [['edit', 'Edit', row.can_edit], ['delete', 'Remove', row.can_delete]]) if (allowed) {
            const button = document.createElement('button'); button.type = 'button'; button.className = 'btn btn-ghost btn-sm';
            button.textContent = label; button.dataset.commentAct = act; button.dataset.commentId = row.id; button.disabled = ctx.busy || ctx.loading;
            actions.append(button);
        }
        const mentions = document.createElement('p'); mentions.className = 'comment-mentions'; mentions.textContent = row.deleted_at || !row.mentions.length ? '' : 'Mentioned: ' + row.mentions.map(m => m.name).join(', ');
        item.append(heading, body, mentions, actions); list.append(item);
    }
    commentControls();
}
function resetCommentDraft(ctx, keepText = false) {
    ctx.edit = null; ctx.latest = null; ctx.locked = false; ctx.pending = null; ctx.createId = null;
    if (!keepText) { $('taskCommentBody').value = ''; ctx.mentions = []; }
}
async function reconcileComment(ctx, signal) {
    const pending = ctx.pending, target = pending?.id || ctx.edit?.id;
    if (!ctx.locked || !target) return;
    const result = await api(commentPath(ctx) + '/' + encodeURIComponent(target), { quiet: true, signal });
    if (!commentCurrent(ctx)) return;
    if ([401, 403].includes(result.status)) { resetTaskComments(); return; }
    if (result.status === 404) {
        if (pending?.kind === 'create') { ctx.pending = null; ctx.locked = false; ctx.flash = 'No posted comment found. Review your draft before retrying.'; }
        else ctx.latest = { missing: true };
        return;
    }
    if (!result.ok || !validComment(result.data, ctx) || result.data.id !== target) throw new Error('Reconciliation unavailable');
    const row = result.data;
    if (pending?.kind === 'create' && !row.deleted_at && row.author_id === ctx.user.id) {
        const changed = $('taskCommentBody').value !== pending.body || mentionIds(ctx.mentions) !== pending.mentions;
        resetCommentDraft(ctx, changed); ctx.flash = changed ? 'Your original comment was saved. Your newer draft is kept.' : 'Your comment was already saved. Discussion refreshed.';
    } else if (pending?.kind === 'delete' && row.deleted_at) {
        if (ctx.edit?.id === row.id) resetCommentDraft(ctx, commentDraftChanged());
        ctx.pending = null; ctx.locked = false; ctx.flash = 'Comment removal confirmed.';
    } else if (ctx.edit && row.version === ctx.edit.version && !row.deleted_at) {
        ctx.pending = null; ctx.locked = false; ctx.latest = null; ctx.flash = 'Current comment checked. Review your draft before retrying.';
    } else if (ctx.edit || row.deleted_at) ctx.latest = row;
    else { ctx.pending = null; ctx.locked = false; ctx.flash = 'Comment is still present. Review it before trying removal again.'; }
}
async function loadTaskComments(page = 0, reconcile = false) {
    const ctx = commentContext;
    if (!ctx || !commentCurrent(ctx) || ctx.busy || page < 0 || page >= ctx.cursors.length) return false;
    ctx.readAbort?.abort(); const controller = ctx.readAbort = new AbortController(); const generation = ++ctx.generation;
    ctx.loading = true; $('taskCommentsStatus').textContent = 'Loading discussion…'; commentControls();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
        const result = await api(commentPath(ctx) + '?after=' + ctx.cursors[page], { quiet: true, signal: controller.signal });
        if (!commentCurrent(ctx) || ctx.generation !== generation) return false;
        if ([401,403,404].includes(result.status)) { resetTaskComments(); toast('This task discussion is no longer available.', 'error'); return false; }
        const data = result.data;
        if (!result.ok || data?.task_id !== ctx.task || typeof data.membership_id !== 'string' || !data.membership_id.startsWith('workspace_members:') ||
            !['owner','admin','member','viewer'].includes(data.role) || typeof data.archived !== 'boolean' || !Number.isSafeInteger(data.retained) || data.retained < 0 || data.retained > 100 ||
            !Array.isArray(data.items) || data.items.length > 25 || data.retained < data.items.length || !data.items.every((row, i) => validComment(row, ctx) && typeof row.can_edit === 'boolean' && typeof row.can_delete === 'boolean' && (!i || row.seq > data.items[i-1].seq)) ||
            (data.next_cursor !== null && (!data.items.length || data.next_cursor !== data.items.at(-1).seq))) throw new Error('Invalid discussion response');
        ctx.items = data.items; ctx.membership = data.membership_id; ctx.archived = data.archived; ctx.writable = !data.archived && data.role !== 'viewer';
        ctx.retained = data.retained; ctx.loaded = true; ctx.limitReached = false; ctx.page = page; ctx.next = data.next_cursor;
        ctx.cursors = ctx.cursors.slice(0, page + 1); if (ctx.next !== null) ctx.cursors.push(ctx.next);
        if (reconcile) await reconcileComment(ctx, controller.signal);
        if (!commentCurrent(ctx)) return false;
        $('taskCommentsStatus').textContent = ctx.flash || (data.retained ? `${data.retained} of 100 retained comments · ${data.items.length} on this page` : 'No comments yet. Start the discussion.');
        ctx.flash = ''; return true;
    } catch (_) {
        if (commentCurrent(ctx) && ctx.generation === generation) {
            ctx.loaded = false; ctx.items = []; ctx.next = null;
            $('taskCommentsStatus').textContent = 'Discussion unavailable. Your draft is kept; use Refresh before trying again.';
        }
        return false;
    } finally {
        clearTimeout(timeout);
        if (commentCurrent(ctx) && ctx.generation === generation) { ctx.loading = false; ctx.readAbort = null; renderTaskComments(); }
    }
}
async function openTaskComments(id, authorizedTask = null) {
    const task = authorizedTask || state.tasks.find(row => row.id === id && row.workspace_id === state.currentWorkspaceId);
    if (!state.user || !task) return;
    if (taskCommentsDirty() && !window.confirm('Discard the comment draft and open another discussion?')) return;
    clearTaskComments();
    commentContext = { task:id, workspace:task.workspace_id, originWorkspace:state.currentWorkspaceId, user:state.user, mentions:[], memberGeneration:0, memberNext:null, generation:0, items:[], cursors:[0], page:0, next:null,
        loaded:false, loading:false, busy:false, writable:false, retained:0, locked:false, edit:null, latest:null, pending:null, createId:null, flash:'' };
    $('taskCommentsTask').textContent = task.title; showModal('taskCommentsModal'); await loadTaskComments();
}
async function writeComment(ctx, path, options) {
    const controller = ctx.writeAbort = new AbortController(), timeout = setTimeout(() => controller.abort(), 15000);
    try { return await api(path, { ...options, quiet:true, signal:controller.signal }); }
    finally { clearTimeout(timeout); if (commentCurrent(ctx)) ctx.writeAbort = null; }
}
async function saveTaskComment(e) {
    e.preventDefault(); const ctx = commentContext;
    if (!ctx || !commentCurrent(ctx) || !ctx.loaded || !ctx.writable || ctx.busy || ctx.loading || ctx.locked) return;
    const body = $('taskCommentBody').value;
    if (!body.trim() || new TextEncoder().encode(body).length > 2000) { $('taskCommentsStatus').textContent = 'Shorten your comment before posting; accented letters and emoji use more space.'; return; }
    const editing = ctx.edit; if (!editing && ctx.retained >= 100) return;
    if (!editing && !ctx.createId) ctx.createId = commentKey();
    const id = editing?.id || 'task_comments:' + ctx.createId;
    const mentions = ctx.mentions.map(m => m.user_id);
    ctx.pending = { kind:editing ? 'edit' : 'create', id, body, mentions:mentionIds(ctx.mentions) }; ctx.busy = true; commentControls();
    const result = await writeComment(ctx, commentPath(ctx) + (editing ? '/' + encodeURIComponent(id) : ''), {
        method:editing ? 'PUT' : 'POST', version:editing?.version,
        body:editing ? {membership_id:ctx.membership,body,mentions} : {client_id:ctx.createId,membership_id:ctx.membership,body,mentions},
    });
    if (!commentCurrent(ctx)) return;
    ctx.busy = false;
    if ([401,403,404].includes(result.status)) { resetTaskComments(); toast('This discussion is no longer writable. Refresh your workspace.', 'error'); return; }
    if (!result.ok || !validComment(result.data, ctx) || result.data.id !== id || result.data.author_id !== ctx.user.id || result.data.deleted_at) {
        ctx.locked = ![400,422,429].includes(result.status); ctx.limitReached = result.status === 422;
        if (!ctx.locked) ctx.pending = null;
        $('taskCommentsStatus').textContent = (result.data?.error || 'Save could not be confirmed.') + (ctx.locked ? ' Your draft is kept. Refresh discussion before retrying.' : ' Your draft is kept.');
        commentControls(); return;
    }
    const newerDraft = $('taskCommentBody').value !== body || mentionIds(ctx.mentions) !== ctx.pending.mentions;
    resetCommentDraft(ctx, newerDraft); ctx.flash = editing ? 'Comment updated.' : 'Comment posted.';
    if (await loadTaskComments(editing ? ctx.page : 0)) {
        if (!editing) for (let pages=0; pages<3 && commentCurrent(ctx) && ctx.next!==null; pages++) if (!await loadTaskComments(ctx.page+1)) break;
        if (commentCurrent(ctx)) { $('taskCommentsStatus').textContent = editing ? 'Comment updated.' : 'Comment posted.'; $('taskCommentBody').focus(); }
    }
}
async function removeTaskComment(row) {
    const ctx = commentContext;
    if (!ctx || !commentCurrent(ctx) || ctx.busy || ctx.loading || ctx.locked || !row.can_delete || !window.confirm('Remove this comment? Its text will be erased.')) return;
    ctx.pending = {kind:'delete',id:row.id}; ctx.busy=true; commentControls();
    const result = await writeComment(ctx,commentPath(ctx)+'/'+encodeURIComponent(row.id),{method:'DELETE',version:row.version,body:{membership_id:ctx.membership}});
    if (!commentCurrent(ctx)) return; ctx.busy=false;
    if ([401,403,404].includes(result.status)) { resetTaskComments(); toast('This discussion is no longer writable.', 'error'); return; }
    if (!result.ok || !validComment(result.data,ctx) || result.data.id!==row.id || !result.data.deleted_at || result.data.body!=='') {
        ctx.locked=true; $('taskCommentsStatus').textContent=(result.data?.error||'Removal could not be confirmed.')+' Refresh discussion before retrying.';commentControls();return;
    }
    if (ctx.edit?.id===row.id) resetCommentDraft(ctx,commentDraftChanged());
    ctx.pending=null;ctx.flash='Comment removed.';await loadTaskComments(ctx.page);
}
document.addEventListener('DOMContentLoaded', () => {
    $('findCommentMembers').addEventListener('click',()=>findCommentMembers());
    $('moreCommentMembers').addEventListener('click',()=>findCommentMembers(true));
    $('commentMemberSearch').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();findCommentMembers();}});
    $('commentMentionSelection').addEventListener('click',e=>{const b=e.target.closest('[data-remove-mention]'),ctx=commentContext;if(!b||!ctx||ctx.busy||ctx.loading||ctx.locked)return;ctx.mentions=ctx.mentions.filter(m=>m.user_id!==b.dataset.removeMention);commentControls();});
    $('taskCommentForm').addEventListener('submit',saveTaskComment);
    $('taskCommentBody').addEventListener('input',commentControls);
    $('refreshTaskComments').addEventListener('click',()=>loadTaskComments(commentContext?.page||0,true));
    for (const [id,delta] of [['previousTaskComments',-1],['nextTaskComments',1]]) $(id).addEventListener('click',async()=>{
        const ctx=commentContext;if(!ctx||ctx.busy||ctx.loading)return;
        if (commentDraftChanged()&&!window.confirm('Discard this draft and change comment page?'))return;
        resetCommentDraft(ctx);if(await loadTaskComments(ctx.page+delta))$('taskCommentsStatus').focus();
    });
    $('cancelTaskComment').addEventListener('click',()=>{
        const ctx=commentContext;if(!ctx||ctx.busy)return;
        if(taskCommentsDirty()&&!window.confirm('Discard the local draft? A submitted comment may still be saved.'))return;
        resetCommentDraft(ctx);commentControls();
    });
    document.body.addEventListener('click', e => {
        const opener=e.target.closest('[data-comment-task]');if(opener){openTaskComments(opener.dataset.commentTask);return;}
        const button=e.target.closest('[data-comment-act]'),ctx=commentContext;if(!button||!ctx||ctx.busy||ctx.loading)return;
        const act=button.dataset.commentAct,row=ctx.items.find(item=>item.id===button.dataset.commentId);
        if(act==='edit'&&row?.can_edit){
            if(commentDraftChanged()&&!window.confirm('Discard the current draft and edit this comment?'))return;
            resetCommentDraft(ctx);ctx.edit={...row};ctx.mentions=row.mentions.map(m=>({...m}));$('taskCommentBody').value=row.body;commentControls();$('taskCommentBody').focus();
        }else if(act==='delete'&&row)removeTaskComment(row);
        else if(['use-current','keep-draft'].includes(act)&&ctx.latest){
            const latest=ctx.latest,removed=latest.missing||latest.deleted_at,keep=act==='keep-draft';
            if(removed)resetCommentDraft(ctx,keep);
            else{ctx.edit={...latest};if(!keep){$('taskCommentBody').value=latest.body;ctx.mentions=latest.mentions.map(m=>({...m}));}ctx.latest=null;ctx.locked=false;ctx.pending=null;}
            commentControls();$('taskCommentBody').focus();
        }
    });
    window.addEventListener('beforeunload',e=>{if(taskCommentsDirty()){e.preventDefault();e.returnValue='';}});
});

function renderCommentMentions(ctx) {
    const selected = $('commentMentionSelection'); selected.replaceChildren();
    for (const member of ctx.mentions) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'btn btn-ghost mention-chip';
        button.textContent = member.name + ' ×'; button.setAttribute('aria-label', 'Remove mention ' + member.name); button.dataset.removeMention = member.user_id; selected.append(button);
    }
    $('commentMemberResults').querySelectorAll('button').forEach(button => { button.disabled = ctx.mentions.length >= 5 || ctx.mentions.some(m => m.user_id === button.dataset.mentionUser); });
}
async function findCommentMembers(more = false) {
    const ctx = commentContext; if (!ctx || !commentCurrent(ctx) || !ctx.writable || ctx.busy || ctx.loading || ctx.locked) return;
    ctx.memberAbort?.abort(); const controller = ctx.memberAbort = new AbortController(), generation = ++ctx.memberGeneration;
    const term = $('commentMemberSearch').value.trim();
    if (new TextEncoder().encode(term).length > 80) { $('commentMemberStatus').textContent = 'Use a shorter name search.'; return; }
    if (!more) ctx.memberNext = null;
    $('commentMemberResults').replaceChildren(); $('moreCommentMembers').hidden = true; $('commentMemberStatus').textContent = 'Finding teammates…';
    const query = new URLSearchParams({q:term}); if (more && ctx.memberNext) query.set('after',ctx.memberNext);
    const timeout = setTimeout(()=>controller.abort(),15000);
    const result = await api(`/api/workspaces/${encodeURIComponent(ctx.workspace)}/directory?${query}`, {quiet:true,signal:controller.signal}); clearTimeout(timeout);
    if (!commentCurrent(ctx) || generation !== ctx.memberGeneration) return;
    if ([401,403,404].includes(result.status)) { resetTaskComments(); return; }
    const data=result.data;
    if (!result.ok || data?.workspace_id!==ctx.workspace || !Array.isArray(data.items) || data.items.length>50 || data.items.some(m=>typeof m.user_id!=='string'||!m.user_id.startsWith('users:')||typeof m.name!=='string')) { $('commentMemberStatus').textContent='Teammates unavailable. Try Find teammates again.'; return; }
    ctx.memberNext=data.next_cursor; $('moreCommentMembers').hidden=!ctx.memberNext;
    for (const member of data.items.filter(m=>m.user_id!==ctx.user.id)) {
        const li=document.createElement('li'),button=document.createElement('button');button.type='button';button.className='btn btn-ghost';button.textContent=member.name;button.dataset.mentionUser=member.user_id;
        button.addEventListener('click',()=>{if(!commentCurrent(ctx)||!ctx.writable||ctx.loading||ctx.busy||ctx.locked||ctx.mentions.length>=5||ctx.mentions.some(m=>m.user_id===member.user_id))return;ctx.mentions.push({user_id:member.user_id,name:member.name});commentControls();});li.append(button);$('commentMemberResults').append(li);
    }
    $('commentMemberStatus').textContent=data.items.length?'Select teammates to mention.':'No matching teammates.';renderCommentMentions(ctx);
}
