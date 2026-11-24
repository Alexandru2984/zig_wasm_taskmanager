'use strict';

let notificationContext = null, notificationSummaryGeneration = 0;
const notificationCurrent = ctx => notificationContext === ctx && state.user === ctx.user && state.currentWorkspaceId === ctx.workspace && !$('notificationsModal').hidden;
function notificationsDirty() { const ctx=notificationContext; return Boolean(ctx && (ctx.busy || (ctx.preferences && $('notifyMentions').checked !== ctx.preferences.mentions))); }
function clearNotifications() {
    notificationContext?.abort?.abort(); notificationContext=null;
    $('notificationList').replaceChildren(); $('notificationsStatus').textContent=''; $('notificationPreferencesForm').reset(); $('notificationPreferencesForm').hidden=true; $('notificationPages').hidden=true;
}
function resetNotifications() {
    notificationSummaryGeneration++; clearNotifications(); setNotificationBadge(null);
    if (!$('notificationsModal').hidden) hideModal('notificationsModal',true);
}
function setNotificationBadge(count) {
    $('notificationBadge').textContent=count===null?'':String(count); $('notificationBadge').hidden=!count;
    $('openNotifications').setAttribute('aria-label',count===null?'Notifications':`Notifications, ${count} unread`);
}
async function refreshNotificationSummary() {
    const user=state.user,workspace=state.currentWorkspaceId,generation=++notificationSummaryGeneration;
    if(!user)return;
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);
    const result=await api('/api/notifications/count',{quiet:true,signal:controller.signal});clearTimeout(timeout);
    if(state.user!==user||state.currentWorkspaceId!==workspace||generation!==notificationSummaryGeneration)return;
    setNotificationBadge(result.ok&&Number.isSafeInteger(result.data?.unread)&&result.data.unread>=0?result.data.unread:null);
}
function validNotification(row) {
    return row && ['id','task_id','workspace_id','comment_id','task_title','workspace_name','author_name'].every(key=>typeof row[key]==='string') &&
        row.id.startsWith('mention_notifications:')&&row.task_id.startsWith('tasks:')&&row.workspace_id.startsWith('workspaces:')&&row.comment_id.startsWith('task_comments:')&&
        Number.isSafeInteger(row.seq)&&row.seq>0&&Number.isSafeInteger(row.version)&&row.version>=0&&typeof row.read==='boolean'&&Number.isFinite(Date.parse(row.created_at));
}
function notificationControls() {
    const ctx=notificationContext;if(!ctx)return;
    const waiting=ctx.busy||ctx.loading;
    $('notificationList').querySelectorAll('button').forEach(button=>{button.disabled=waiting||ctx.locked;});
    $('refreshNotifications').disabled=waiting;
    $('readAllNotifications').disabled=waiting||ctx.locked||!ctx.loaded||!ctx.unread;
    $('previousNotifications').disabled=waiting||ctx.page===0;
    $('nextNotifications').disabled=waiting||ctx.next===null;
    $('notificationPages').hidden=!ctx.loaded||(ctx.page===0&&ctx.next===null);
    $('notificationPreferencesForm').hidden=!ctx.preferences;
    $('notifyMentions').disabled=waiting||ctx.locked;
    $('saveNotificationPreferences').disabled=waiting||ctx.locked||!ctx.preferences||$('notifyMentions').checked===ctx.preferences.mentions;
    $('notificationPreferencesForm').setAttribute('aria-busy',String(waiting));
}
function renderNotifications() {
    const ctx=notificationContext;if(!ctx)return;
    const list=$('notificationList');list.replaceChildren();
    for(const row of ctx.items){
        const li=document.createElement('li');li.className='notification-item'+(row.read?'':' notification-unread');li.dataset.notificationId=row.id;
        const title=document.createElement('h3');title.textContent=row.task_title;
        const message=document.createElement('p');message.textContent=`${row.author_name} mentioned you · ${row.workspace_name}`;
        const when=document.createElement('time');when.dateTime=row.created_at;when.textContent=new Date(row.created_at).toLocaleString()+(row.read?' · Read':' · Unread');
        const actions=document.createElement('div');actions.className='comment-actions';
        for(const [act,label] of [['open','Open discussion'],['read',row.read?'Mark unread':'Mark read'],['dismiss','Dismiss']]){
            const button=document.createElement('button');button.type='button';button.className='btn btn-ghost btn-sm';button.textContent=label;button.dataset.notificationAct=act;button.dataset.notificationId=row.id;actions.append(button);
        }
        li.append(title,message,when,actions);list.append(li);
    }
    notificationControls();
}
async function loadNotifications(page=0) {
    const ctx=notificationContext;if(!ctx||!notificationCurrent(ctx)||ctx.busy||page<0||page>=ctx.cursors.length)return false;
    const dirty=ctx.preferences&&$('notifyMentions').checked!==ctx.preferences.mentions,draft=$('notifyMentions').checked;
    ctx.abort?.abort();const controller=ctx.abort=new AbortController(),generation=++ctx.generation;
    ctx.loading=true;ctx.items=[];renderNotifications();$('notificationsStatus').textContent='Loading your inbox…';
    const timeout=setTimeout(()=>controller.abort(),15000);
    try{
        const [result,preference]=await Promise.all([api('/api/notifications'+(ctx.cursors[page]?`?before=${ctx.cursors[page]}`:''),{quiet:true,signal:controller.signal}),api('/api/notification-preferences',{quiet:true,signal:controller.signal})]);
        if(!notificationCurrent(ctx)||ctx.generation!==generation)return false;
        if([result.status,preference.status].some(status=>[401,403].includes(status))){resetNotifications();return false;}
        const data=result.data,pref=preference.data;
        if(!result.ok||!preference.ok||!data||!Array.isArray(data.items)||data.items.length>25||data.items.some(row=>!validNotification(row))||
            !['unread','total','through_seq'].every(key=>Number.isSafeInteger(data[key])&&data[key]>=0)||data.total>500||data.unread>data.total||
            (data.next_cursor!==null&&(!Number.isSafeInteger(data.next_cursor)||!data.items.length||data.next_cursor!==data.items.at(-1).seq))||
            data.items.some((row,index)=>row.seq>data.through_seq||(index>0&&row.seq>=data.items[index-1].seq))||typeof pref?.mentions!=='boolean'||!Number.isSafeInteger(pref.version)||pref.version<0)throw new Error('Invalid inbox response');
        ctx.items=data.items;ctx.page=page;ctx.next=data.next_cursor;ctx.cursors=ctx.cursors.slice(0,page+1);if(ctx.next!==null)ctx.cursors.push(ctx.next);
        ctx.unread=data.unread;ctx.through=data.through_seq;ctx.preferences=pref;ctx.loaded=true;ctx.locked=false;
        $('notifyMentions').checked=dirty?draft:pref.mentions;setNotificationBadge(data.unread);
        $('notificationsStatus').textContent=ctx.flash||(!data.total?'You’re all caught up. New mentions will appear here.':`${data.unread} unread · ${data.total} available alerts`);ctx.flash='';return true;
    }catch(_){
        if(notificationCurrent(ctx)&&ctx.generation===generation){ctx.loaded=false;ctx.locked=true;ctx.items=[];setNotificationBadge(null);$('notificationsStatus').textContent='Inbox unavailable. Your preference draft is kept; use Refresh before trying again.';}return false;
    }finally{clearTimeout(timeout);if(notificationCurrent(ctx)&&ctx.generation===generation){ctx.loading=false;ctx.abort=null;renderNotifications();}}
}
async function openNotifications() {
    if(!state.user)return;
    if(notificationContext&&notificationsDirty()&&!window.confirm('Discard your notification preference draft?'))return;
    clearNotifications();notificationContext={user:state.user,workspace:state.currentWorkspaceId,generation:0,items:[],cursors:[0],page:0,next:null,unread:0,through:0,loaded:false,loading:false,busy:false,locked:false,preferences:null,flash:''};
    showModal('notificationsModal');await loadNotifications();
}
async function writeNotification(path,options,validate) {
    const ctx=notificationContext;if(!ctx||!notificationCurrent(ctx)||!ctx.loaded||ctx.busy||ctx.loading||ctx.locked)return false;
    ctx.busy=true;notificationControls();const controller=ctx.abort=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);
    const result=await api(path,{...options,quiet:true,signal:controller.signal});clearTimeout(timeout);
    if(!notificationCurrent(ctx))return false;ctx.busy=false;ctx.abort=null;
    if([401,403].includes(result.status)){resetNotifications();return false;}
    if(!result.ok||!validate(result.data)){
        ctx.locked=true;
        if(result.status===404){ctx.items=[];renderNotifications();setNotificationBadge(null);}
        $('notificationsStatus').textContent=(result.data?.error||'Update could not be confirmed.')+' Refresh to review the current state before another update.';notificationControls();return false;
    }
    ctx.flash='Inbox updated.';await loadNotifications(ctx.page);return true;
}
async function openNotificationDiscussion(row) {
    const ctx=notificationContext;if(!ctx||!notificationCurrent(ctx)||ctx.busy||ctx.loading||ctx.locked)return;
    ctx.busy=true;notificationControls();const controller=ctx.abort=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);
    const result=await api(`/api/tasks/${encodeURIComponent(row.task_id)}`,{quiet:true,signal:controller.signal});clearTimeout(timeout);
    if(!notificationCurrent(ctx))return;ctx.busy=false;ctx.abort=null;
    if(!result.ok||result.data?.id!==row.task_id||result.data.workspace_id!==row.workspace_id||typeof result.data.title!=='string'){
        ctx.items=[];ctx.loaded=false;ctx.locked=true;renderNotifications();setNotificationBadge(null);$('notificationsStatus').textContent='This task is no longer available. Refresh your inbox.';return;
    }
    // Opening never sends a speculative read mutation. The explicit read
    // controls remain available when the user returns to the inbox.
    if(notificationsDirty()&&!window.confirm('Discard the preference draft and open this discussion?')){notificationControls();return;}
    hideModal('notificationsModal',true);await openTaskComments(row.task_id,result.data);
}
document.addEventListener('DOMContentLoaded',()=>{
    $('openNotifications').addEventListener('click',openNotifications);
    $('refreshNotifications').addEventListener('click',()=>loadNotifications(notificationContext?.page||0));
    $('notifyMentions').addEventListener('change',notificationControls);
    $('notificationPreferencesForm').addEventListener('submit',async e=>{
        e.preventDefault();const ctx=notificationContext;if(!ctx?.preferences)return;
        const mentions=$('notifyMentions').checked,version=ctx.preferences.version;
        if(mentions===ctx.preferences.mentions)return;
        const ok=await writeNotification('/api/notification-preferences',{method:'PUT',version,body:{mentions}},data=>data?.mentions===mentions&&data.version===version+1);
        if(ok&&notificationCurrent(ctx)){ $('notifyMentions').checked=mentions;notificationControls(); }
    });
    $('readAllNotifications').addEventListener('click',()=>{
        const ctx=notificationContext;if(ctx?.loaded&&ctx.unread)writeNotification('/api/notifications/read-all',{method:'POST',body:{through_seq:ctx.through}},data=>data?.status==='success');
    });
    for(const [id,delta]of[['previousNotifications',-1],['nextNotifications',1]])$(id).addEventListener('click',()=>loadNotifications((notificationContext?.page||0)+delta));
    $('notificationList').addEventListener('click',e=>{
        const button=e.target.closest('[data-notification-act]'),ctx=notificationContext;if(!button||!ctx)return;
        const row=ctx.items.find(item=>item.id===button.dataset.notificationId);if(!row)return;
        const act=button.dataset.notificationAct;if(act==='open'){openNotificationDiscussion(row);return;}
        const body=act==='dismiss'?{dismissed:true}:{read:!row.read};
        writeNotification('/api/notifications/'+encodeURIComponent(row.id),{method:'PUT',version:row.version,body},data=>validNotification(data)&&data.id===row.id&&data.version===row.version+1&&(act==='dismiss'||data.read===!row.read));
    });
    window.addEventListener('beforeunload',e=>{if(notificationsDirty()){e.preventDefault();e.returnValue='';}});
});
