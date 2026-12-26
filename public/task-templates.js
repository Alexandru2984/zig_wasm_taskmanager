'use strict';

const TASK_TEMPLATE_STARTERS = [
    {id:'weekly-review',name:'Weekly review',title:'Review the week and choose the next priorities',notes:'Wins this week:\n\nWhat needs attention:\n\nThree priorities for next week:\n1.\n2.\n3.',tags:['planning','weekly'],priority:'normal',due_preset:'monday'},
    {id:'bug-report',name:'Investigate a bug',title:'Reproduce and resolve an issue',notes:'Expected behavior:\n\nWhat happened:\n\nSteps to reproduce:\n1.\n2.\n\nFix and verification:',tags:['bug','work'],priority:'high',due_preset:'none'},
    {id:'feature',name:'Ship a feature',title:'Take one useful improvement from idea to release',notes:'Who benefits and why:\n\nScope:\n\nAcceptance checks:\n-\n-\n\nRelease and follow-up:',tags:['feature','work'],priority:'normal',due_preset:'none'},
    {id:'meeting',name:'Prepare a meeting',title:'Prepare a focused meeting',notes:'Desired decision:\n\nAgenda:\n1.\n2.\n\nQuestions and links:\n\nNext steps and owners:',tags:['meeting'],priority:'normal',due_preset:'tomorrow'},
    {id:'study',name:'Learn something new',title:'Make time for a focused learning session',notes:'Learning goal:\n\nResource:\n\nPractice task:\n\nWhat I learned:',tags:['learning'],priority:'normal',due_preset:'none'},
    {id:'personal',name:'Personal checklist',title:'Finish one thing that will make tomorrow easier',notes:'What done looks like:\n\nChecklist:\n-\n-\n\nAnything I need first:',tags:['personal'],priority:'low',due_preset:'today'},
];
let templateContext = null;
const templateCurrent = ctx => templateContext===ctx && state.user===ctx.user && state.currentWorkspaceId===ctx.workspace && !$('taskTemplatesModal').hidden;
const templateKey = () => crypto.randomUUID().replaceAll('-','');
const templateCopy = value => JSON.parse(JSON.stringify(value));
const templateText = (value,max,multiline=false) => typeof value==='string' && new TextEncoder().encode(value).length<=max && !(multiline?/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/:/[\u0000-\u001f\u007f]/).test(value) && !/[\ud800-\udfff]/u.test(value);
function validTaskTemplate(item,personal=true) {
    return item && typeof item.id==='string' && (personal?/^[a-f0-9]{32}$/.test(item.id):/^[a-z-]+$/.test(item.id)) &&
        templateText(item.name,80)&&item.name.trim().length>0&&templateText(item.title,500)&&item.title.trim().length>0&&templateText(item.notes,5000,true)&&
        ['normal','low','high'].includes(item.priority)&&['none','today','tomorrow','monday'].includes(item.due_preset)&&Array.isArray(item.tags)&&item.tags.length<=12&&
        item.tags.every(tag=>templateText(tag,32)&&tag.length>0&&tag.trim()===tag&&!tag.includes(','))&&new Set(item.tags).size===item.tags.length;
}
function validTemplateLibrary(data) {
    return data&&Number.isSafeInteger(data.version)&&data.version>=0&&Array.isArray(data.items)&&data.items.length<=20&&data.items.every(item=>validTaskTemplate(item))&&new Set(data.items.map(item=>item.id)).size===data.items.length&&new TextEncoder().encode(JSON.stringify(data.items)).length<=49152;
}
function templateDraft() { return Object.fromEntries(['Name','Title','Notes','Tags','Priority','Due'].map(key=>[key,$('taskTemplate'+key).value])); }
function templateChanged() { return Boolean(templateContext&&JSON.stringify(templateDraft())!==templateContext.baseline); }
function taskTemplatesDirty() { return Boolean(templateContext&&(templateContext.busy||templateChanged())); }
function clearTaskTemplates() {
    templateContext?.abort?.abort();templateContext=null;$('taskTemplateForm').reset();$('taskTemplatesStatus').textContent='';$('personalTemplatesHint').textContent='';$('taskTemplateConflictSummary').textContent='';$('personalTaskTemplates').replaceChildren();$('builtinTaskTemplates').replaceChildren();$('taskTemplateConflict').hidden=true;
}
function resetTaskTemplates() { clearTaskTemplates();if(!$('taskTemplatesModal').hidden)hideModal('taskTemplatesModal',true); }
function fillTemplateEditor(item=null,personal=false) {
    const ctx=templateContext;if(!ctx)return;
    ctx.editId=personal?item?.id||null:null;
    for(const [key,value]of Object.entries({Name:item?.name||'',Title:item?.title||'',Notes:item?.notes||'',Tags:item?.tags.join(', ')||'',Priority:item?.priority||'normal',Due:item?.due_preset||'none'}))$('taskTemplate'+key).value=value;
    ctx.baseline=JSON.stringify(templateDraft());ctx.createId=null;templateControls();
}
function readTemplateDraft(ctx) {
    return {id:ctx.editId||(ctx.createId ||= templateKey()),name:$('taskTemplateName').value,title:$('taskTemplateTitle').value,notes:$('taskTemplateNotes').value,tags:$('taskTemplateTags').value.split(',').map(value=>value.trim()).filter(Boolean),priority:$('taskTemplatePriority').value,due_preset:$('taskTemplateDue').value};
}
function templateControls() {
    const ctx=templateContext;if(!ctx)return;
    const waiting=ctx.loading||ctx.busy,blocked=waiting||ctx.locked;
    $('taskTemplateForm').querySelectorAll('input,select,textarea').forEach(el=>{el.disabled=waiting;});
    $('saveTaskTemplate').disabled=blocked||!ctx.user||!ctx.loaded||(!ctx.editId&&ctx.items.length>=20)||(!templateChanged()&&!!ctx.editId);
    $('saveTaskTemplate').textContent=ctx.editId?'Save template changes':'Save personal template';
    $('useTaskTemplate').disabled=blocked||!canWrite()||Boolean(composerSubmission);
    $('newTaskTemplate').disabled=blocked;$('captureTaskTemplate').disabled=blocked||Boolean(composerSubmission);
    $('refreshTaskTemplates').disabled=waiting;$('refreshTaskTemplates').hidden=!ctx.user;
    for(const id of ['personalTaskTemplates','builtinTaskTemplates'])$(id).querySelectorAll('button').forEach(button=>{button.disabled=blocked;});
    $('taskTemplateConflict').hidden=!ctx.latest;
    $('useCurrentTemplates').disabled=waiting;$('keepTemplateDraft').disabled=waiting;
    if(ctx.latest)$('taskTemplateConflictSummary').textContent=ctx.latest.items.length?'Current personal templates: '+ctx.latest.items.map(item=>item.name).join(', '):'The current library is empty.';
    $('personalTemplatesHint').textContent=!ctx.user?'Sign in to save personal templates. Starters work in guest mode.':!ctx.loaded?'Personal library unavailable until a successful refresh.':`${ctx.items.length} of 20 private templates. Other devices load your changes with Refresh library.`;
    $('taskTemplateForm').setAttribute('aria-busy',String(waiting));
}
function renderTaskTemplates() {
    const ctx=templateContext;if(!ctx)return;
    for(const [id,items,personal]of[['builtinTaskTemplates',TASK_TEMPLATE_STARTERS,false],['personalTaskTemplates',ctx.items,true]]){
        const list=$(id);list.replaceChildren();
        for(const row of items){const li=document.createElement('li');li.className='template-card';li.dataset.templateId=row.id;
            const name=document.createElement('h4');name.textContent=row.name;const title=document.createElement('p');title.textContent=row.title;
            const actions=document.createElement('div');actions.className='template-actions';
            for(const [act,label]of[['edit',personal?'Edit / preview':'Preview'],['use','Use'],...(personal?[['delete','Delete']]:[])]){
                const button=document.createElement('button');button.type='button';button.className='btn btn-ghost btn-sm';button.textContent=label;button.dataset.templateAct=act;
                button.addEventListener('click',()=>{if(!templateCurrent(ctx)||ctx.busy||ctx.loading||ctx.locked)return;
                    if(act==='delete'){deleteTaskTemplate(row);return;}
                    if(templateChanged()&&!window.confirm('Discard this template draft and select another?'))return;
                    fillTemplateEditor(row,personal);if(act==='use')applyTaskTemplate();else $('taskTemplateName').focus();
                });actions.append(button);
            }li.append(name,title,actions);list.append(li);
        }
    }templateControls();
}
async function loadTaskTemplates() {
    const ctx=templateContext;if(!ctx||!templateCurrent(ctx)||!ctx.user||ctx.busy)return;
    const previousVersion=ctx.version;ctx.abort?.abort();const controller=ctx.abort=new AbortController(),generation=++ctx.generation;ctx.loading=true;ctx.items=[];renderTaskTemplates();$('taskTemplatesStatus').textContent='Loading your private library…';
    const timeout=setTimeout(()=>controller.abort(),15000);
    const result=await api('/api/task-templates',{quiet:true,signal:controller.signal});clearTimeout(timeout);
    if(!templateCurrent(ctx)||generation!==ctx.generation)return;ctx.loading=false;ctx.abort=null;
    if([401,403].includes(result.status)){resetTaskTemplates();return;}
    if(!result.ok||!validTemplateLibrary(result.data)){ctx.loaded=false;ctx.locked=true;$('taskTemplatesStatus').textContent='Library unavailable. Your draft is kept; use Refresh library.';renderTaskTemplates();return;}
    const data=result.data,pending=ctx.pending;ctx.items=data.items;ctx.version=data.version;ctx.loaded=true;
    if(pending&&JSON.stringify(data.items)===JSON.stringify(pending.items)&&data.version>=pending.version+1){
        ctx.pending=null;ctx.locked=false;ctx.latest=null;
        if(pending.kind==='save'&&JSON.stringify(templateDraft())===pending.draft){ctx.editId=pending.id;ctx.baseline=JSON.stringify(templateDraft());}
        if(pending.kind==='delete'&&ctx.editId===pending.id)fillTemplateEditor();
        $('taskTemplatesStatus').textContent='Your previous update was saved. Library refreshed.';
    }else if(pending&&data.version!==pending.version){ctx.latest=data;ctx.locked=true;$('taskTemplatesStatus').textContent='The library changed. Review it and choose how to keep your draft.';}
    else if(!pending&&data.version!==previousVersion&&(ctx.editId||templateChanged())){ctx.latest=data;ctx.locked=true;$('taskTemplatesStatus').textContent='The library changed while you were editing. Review it before keeping your draft.';}
    else{ctx.pending=null;ctx.locked=false;ctx.latest=null;$('taskTemplatesStatus').textContent='Library refreshed. Your draft is kept; review it before saving.';}
    renderTaskTemplates();
}
async function openTaskTemplates() {
    if(taskTemplatesDirty()&&!window.confirm('Discard this template draft?'))return;
    clearTaskTemplates();templateContext={user:state.user,workspace:state.currentWorkspaceId,items:[],version:0,loaded:!state.user,loading:false,busy:false,locked:false,pending:null,latest:null,generation:0,editId:null,createId:null,baseline:''};
    fillTemplateEditor();renderTaskTemplates();showModal('taskTemplatesModal');if(state.user)await loadTaskTemplates();else $('taskTemplatesStatus').textContent='Choose a starter, adapt it and use the task form to review before adding.';
}
async function saveTemplateCollection(items,kind,id) {
    const ctx=templateContext;if(!ctx||!templateCurrent(ctx)||!ctx.user||!ctx.loaded||ctx.busy||ctx.loading||ctx.locked)return;
    if(!validTemplateLibrary({version:ctx.version,items})){$('taskTemplatesStatus').textContent='Use at most 20 templates within 48 KiB. Shorten text or remove unused templates.';return;}
    const version=ctx.version;ctx.pending={items:templateCopy(items),kind,id,version,draft:JSON.stringify(templateDraft())};ctx.busy=true;templateControls();
    const controller=ctx.abort=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);
    const result=await api('/api/task-templates',{method:'PUT',version,body:{items},quiet:true,signal:controller.signal});clearTimeout(timeout);
    if(!templateCurrent(ctx))return;ctx.busy=false;ctx.abort=null;
    if([401,403].includes(result.status)){resetTaskTemplates();return;}
    if(!result.ok||!validTemplateLibrary(result.data)||result.data.version!==version+1||JSON.stringify(result.data.items)!==JSON.stringify(items)){
        ctx.locked=![400,429,413].includes(result.status);if(!ctx.locked)ctx.pending=null;
        $('taskTemplatesStatus').textContent=(result.data?.error||'Save outcome could not be confirmed.')+(ctx.locked?' Your draft is kept. Refresh library before another update.':' Your draft is kept.');templateControls();return;
    }
    const unchanged=JSON.stringify(templateDraft())===ctx.pending.draft;ctx.items=result.data.items;ctx.version=result.data.version;ctx.pending=null;ctx.locked=false;
    if(kind==='save'&&unchanged){ctx.editId=id;ctx.baseline=JSON.stringify(templateDraft());}
    if(kind==='delete'&&ctx.editId===id)fillTemplateEditor();
    $('taskTemplatesStatus').textContent=kind==='save'?'Personal template saved.':'Template deleted.';renderTaskTemplates();
}
async function deleteTaskTemplate(row) {
    const ctx=templateContext;if(!ctx||templateChanged()){$('taskTemplatesStatus').textContent='Save or discard your template draft before deleting a template.';return;}
    if(!window.confirm(`Delete personal template “${row.name}”? Tasks created from it are kept.`))return;
    await saveTemplateCollection(ctx.items.filter(item=>item.id!==row.id),'delete',row.id);
}
function applyTaskTemplate() {
    const ctx=templateContext;if(!ctx||!templateCurrent(ctx)||ctx.busy||ctx.loading||ctx.locked||!canWrite()||composerSubmission)return;
    const item=readTemplateDraft(ctx);
    if(!validTaskTemplate(item)){$('taskTemplatesStatus').textContent='Complete a name and title; check the UTF-8 byte limits, tags and date preset.';return;}
    const date=item.due_preset==='none'?'':taskDatePreset(item.due_preset);
    if(date===null){$('taskTemplatesStatus').textContent='That date is no longer in the future. Choose another preset or No date.';return;}
    if(hasComposerDraft()&&!window.confirm('Replace the current task draft with this template?'))return;
    if(templateChanged()&&!window.confirm('Use this draft in the task form? Unsaved changes to the personal template will be discarded.'))return;
    $('taskInput').value=item.title;$('taskNotes').value=item.notes;$('taskTags').value=item.tags.join(', ');$('taskPriority').value=item.priority;$('taskEstimate').value='';$('taskKind').value='task';
    refreshDueDateMin($('taskDueDate'));$('taskDueDate').value=date;$('composerDetails').hidden=false;$('composerToggle').setAttribute('aria-expanded','true');
    hideModal('taskTemplatesModal',true);$('taskInput').focus();toast('Template added to your draft. Review it, then press Add.','info');
}

const gettingStarted={generation:0,abort:null,loaded:false,busy:false,preferences:null,forceShow:false,guestHidden:false,failed:false};
function resetGettingStarted(){gettingStarted.generation++;gettingStarted.abort?.abort();Object.assign(gettingStarted,{abort:null,loaded:false,busy:false,preferences:null,forceShow:false,failed:false});$('gettingStartedPanel').hidden=true;}
function renderGettingStarted(){
    const ctx=gettingStarted,guest=!state.user;$('gettingStartedPanel').hidden=guest?ctx.guestHidden:!ctx.forceShow&&(!ctx.loaded||ctx.preferences?.hidden);
    $('hideGettingStarted').disabled=ctx.busy||(!guest&&!ctx.loaded);$('hideGettingStarted').textContent=guest?'Hide for this visit':'Hide tips';
    $('starterPlanTask').disabled=!canWrite()||Boolean(composerSubmission);$('refreshGettingStarted').hidden=guest||!ctx.failed;
    $('keepGettingStarted').hidden=guest||!ctx.loaded||!ctx.preferences?.hidden||!ctx.forceShow;$('keepGettingStarted').disabled=ctx.busy;
    $('gettingStartedStatus').textContent=ctx.failed?'Preference unavailable. Refresh before trying again.':guest?'Guest tasks stay on this device. Sign in to save personal templates across devices.':!canWrite()?'This workspace is read-only. Your personal template library remains available.':'';
}
async function refreshGettingStarted(){
    const ctx=gettingStarted,user=state.user;if(!user){renderGettingStarted();return;}
    ctx.abort?.abort();const controller=ctx.abort=new AbortController(),generation=++ctx.generation;ctx.busy=true;renderGettingStarted();const timeout=setTimeout(()=>controller.abort(),15000);
    const result=await api('/api/getting-started',{quiet:true,signal:controller.signal});clearTimeout(timeout);
    if(state.user!==user||generation!==ctx.generation)return;ctx.busy=false;ctx.abort=null;
    if(result.ok&&typeof result.data?.hidden==='boolean'&&Number.isSafeInteger(result.data.version)&&result.data.version>=0){ctx.preferences=result.data;ctx.loaded=true;ctx.failed=false;}
    else{ctx.loaded=false;ctx.failed=true;}renderGettingStarted();
}
async function saveGettingStarted(hidden){
    const ctx=gettingStarted,user=state.user;if(ctx.busy)return;
    if(!user){ctx.guestHidden=hidden;renderGettingStarted();return;}
    if(!ctx.loaded)return;
    if(ctx.preferences.hidden===hidden){ctx.forceShow=false;renderGettingStarted();return;}
    const version=ctx.preferences.version,generation=++ctx.generation,controller=ctx.abort=new AbortController();ctx.busy=true;renderGettingStarted();const timeout=setTimeout(()=>controller.abort(),15000);
    const result=await api('/api/getting-started',{method:'PUT',version,body:{hidden},quiet:true,signal:controller.signal});clearTimeout(timeout);
    if(state.user!==user||generation!==ctx.generation)return;ctx.busy=false;ctx.abort=null;
    if(result.ok&&result.data?.hidden===hidden&&result.data.version===version+1){ctx.preferences=result.data;ctx.forceShow=false;ctx.failed=false;}
    else{ctx.loaded=false;ctx.failed=true;ctx.forceShow=true;}renderGettingStarted();
}
document.addEventListener('DOMContentLoaded',()=>{
    $('openTaskTemplates').addEventListener('click',openTaskTemplates);$('starterChooseTemplate').addEventListener('click',openTaskTemplates);
    $('refreshTaskTemplates').addEventListener('click',loadTaskTemplates);$('taskTemplateForm').addEventListener('input',templateControls);
    $('taskTemplateForm').addEventListener('submit',e=>{e.preventDefault();const ctx=templateContext;if(!ctx||ctx.locked||ctx.busy||ctx.loading)return;const item=readTemplateDraft(ctx);if(!validTaskTemplate(item)){$('taskTemplatesStatus').textContent='Check text byte limits, unique comma-separated tags, priority and date preset.';return;}const items=ctx.editId?ctx.items.map(row=>row.id===ctx.editId?item:row):[...ctx.items,item];saveTemplateCollection(items,'save',item.id);});
    $('useTaskTemplate').addEventListener('click',applyTaskTemplate);
    $('newTaskTemplate').addEventListener('click',()=>{if(templateChanged()&&!window.confirm('Discard this template draft?'))return;fillTemplateEditor();$('taskTemplateName').focus();});
    $('captureTaskTemplate').addEventListener('click',()=>{if(templateChanged()&&!window.confirm('Replace this template draft with the task draft?'))return;fillTemplateEditor({name:'',title:$('taskInput').value,notes:$('taskNotes').value,tags:parseTags($('taskTags').value),priority:$('taskPriority').value,due_preset:'none'});$('taskTemplatesStatus').textContent='Task draft captured. Add a name and choose a relative date; the actual task date was not copied.';});
    for(const [id,keep]of[['useCurrentTemplates',false],['keepTemplateDraft',true]])$(id).addEventListener('click',()=>{const ctx=templateContext;if(!ctx?.latest)return;ctx.items=ctx.latest.items;ctx.version=ctx.latest.version;ctx.latest=null;ctx.pending=null;ctx.locked=false;if(!keep)fillTemplateEditor(ctx.items.find(row=>row.id===ctx.editId)||null,!!ctx.editId);else if(!ctx.items.some(row=>row.id===ctx.editId))ctx.editId=null;$('taskTemplatesStatus').textContent='Current library reviewed. Saving or deleting still requires an explicit action.';renderTaskTemplates();});
    $('hideGettingStarted').addEventListener('click',()=>saveGettingStarted(true));$('keepGettingStarted').addEventListener('click',()=>saveGettingStarted(false));
    $('refreshGettingStarted').addEventListener('click',refreshGettingStarted);$('showGettingStarted').addEventListener('click',()=>{gettingStarted.forceShow=true;gettingStarted.guestHidden=false;renderGettingStarted();$('gettingStartedTitle').scrollIntoView({block:'nearest'});});
    $('starterPlanTask').addEventListener('click',()=>{if(canWrite()){$('taskInput').focus();$('taskInput').scrollIntoView({block:'center'});}});$('starterTryBoard').addEventListener('click',()=>setView('board'));
    window.addEventListener('beforeunload',e=>{if(taskTemplatesDirty()){e.preventDefault();e.returnValue='';}});
});
