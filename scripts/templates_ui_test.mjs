import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {request} from 'node:http';
import {chromium} from 'playwright-core';
const base=new URL(process.env.BASE_URL),database=new URL(process.env.TEST_DB_URL);
for(const url of [base,database]){assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.ok(url.port&&!['9000','8010'].includes(url.port));}
const run=randomBytes(5).toString('hex'),id=(table,key)=>`${table}:templateui_${run}_${key}`,hash=s=>createHash('sha256').update(s).digest('hex');
async function sql(query){const response=await fetch(new URL('/sql',database),{method:'POST',headers:{Authorization:'Basic '+Buffer.from('itroot:itpass').toString('base64'),Accept:'application/json','surreal-ns':'taskmanager_it','surreal-db':'main'},body:query});assert.equal(response.status,200);const rows=await response.json();for(const row of rows)assert.equal(row.status,'OK',row.result);return rows.at(-1).result;}
function api(user,path,method='GET',body,version){const payload=body===undefined?undefined:JSON.stringify(body);return new Promise((resolve,reject)=>{const req=request(new URL(path,base),{method,agent:false,localAddress:'127.0.0.24',timeout:30000,headers:{'Content-Type':'application/json',Cookie:`session_token=${user.token}`,'X-CSRF-Token':user.csrf,...(payload===undefined?{}:{'Content-Length':Buffer.byteLength(payload)}),...(version===undefined?{}:{'If-Match':`"v${version}"`})}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',reject);res.on('end',()=>{try{resolve({status:res.statusCode,data:JSON.parse(Buffer.concat(chunks).toString())});}catch(e){reject(e);}});});req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('Isolated discussion browser fixture timeout')));req.end(payload);});}
const users={};for(const name of ['owner','author','viewer']){const user=users[name]={id:id('users',name),token:randomBytes(32).toString('hex'),csrf:randomBytes(32).toString('hex'),membership:id('workspace_members',name)};await sql(`CREATE ${user.id} SET name='${name} <text>',email='template-ui-${run}-${name}@example.invalid',password_hash='reset-required',email_verified=true;CREATE ${id('sessions',name)} SET user_id=${user.id},token='${hash(user.token)}',csrf_hash='${hash(user.csrf)}',expires_at=time::now()+1h;`);}
const {owner,author,viewer}=users,ws=id('workspaces','main'),task=id('tasks','main'),child=id('tasks','child');
await sql(`CREATE ${ws} SET owner_id=${owner.id},name='Discussion browser';CREATE ${task} SET workspace_id=${ws},user_id=${owner.id},title='Plan together';CREATE ${child} SET workspace_id=${ws},user_id=${author.id},title='Subtask discussion',parent_id=${task};`);
for(const [name,user] of Object.entries(users))await sql(`CREATE ${user.membership} SET workspace_id=${ws},user_id=${user.id},role='${name==='author'?'member':name}';`);
let executablePath=process.env.CHROME_PATH;
for(const root of [process.env.HOME+'/.cache/ms-playwright','/ms-playwright']){if(executablePath||!fs.existsSync(root))continue;for(const dir of fs.readdirSync(root))for(const rel of ['chrome-linux/chrome','chrome-linux64/chrome']){const p=`${root}/${dir}/${rel}`;if(fs.existsSync(p))executablePath=p;}}
const browser=await chromium.launch({executablePath,args:['--no-sandbox']}),contexts=[],errors=[];
async function pageFor(user){const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,timezoneId:'Europe/Bucharest'});contexts.push(context);if(user)await context.addCookies([{name:'session_token',value:user.token,url:base.origin,httpOnly:true,sameSite:'Strict'},{name:'csrf_token',value:user.csrf,url:base.origin,httpOnly:false,sameSite:'Strict'}]);const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(base.href,{waitUntil:'networkidle'});if(user)await page.waitForFunction(()=>state.user&&state.tasks.length>0);return page;}
let passed=0;async function check(name,fn){await fn();passed++;console.log('PASS '+name);}
const ready=p=>p.waitForFunction(()=>templateContext?.loaded&&!templateContext.busy&&!templateContext.loading);
const open=async p=>{await p.click('#openTaskTemplates');await ready(p);};
const latest=async u=>(await api(u,'/api/task-templates')).data;
async function editFields(p,name='My private template',title='Focus on the next step',notes='PRIVATE-TEMPLATE-NOTES'){await p.fill('#taskTemplateName',name);await p.fill('#taskTemplateTitle',title);await p.fill('#taskTemplateNotes',notes);}
async function save(p){await p.click('#saveTaskTemplate');await p.waitForFunction(()=>templateContext&&!templateContext.busy&&!templateContext.loading);}
try{
 const m=await pageFor(author),v=await pageFor(viewer),a=await pageFor(owner);let first;
 await check('getting-started actions do not seed tasks and a starter only fills the composer',async()=>{
  const count=(await sql(`SELECT id FROM tasks WHERE workspace_id=${ws};`)).length;
  await m.waitForFunction(()=>gettingStarted.loaded);assert.equal(await m.locator('#gettingStartedPanel').isVisible(),true);
  await m.click('#starterChooseTemplate');await ready(m);assert.equal(await m.locator('#builtinTaskTemplates li').count(),6);
  await m.locator('[data-template-id="weekly-review"] [data-template-act="use"]').click();assert.equal(await m.locator('#taskTemplatesModal').isHidden(),true);
  assert.match(await m.inputValue('#taskInput'),/Review the week/);assert.match(await m.inputValue('#taskNotes'),/Three priorities/);assert.equal(await m.inputValue('#taskDueDate'),await m.evaluate(()=>taskDatePreset('monday')));
  assert.equal((await sql(`SELECT id FROM tasks WHERE workspace_id=${ws};`)).length,count);
  await m.locator('#taskForm button[type="submit"]').click();await m.waitForFunction(()=>!composerSubmission&&document.querySelector('#taskInput').value==='');assert.equal((await sql(`SELECT id FROM tasks WHERE workspace_id=${ws};`)).length,count+1);
 });
 await check('private templates preserve plaintext/Unicode and stay out of persistent browser storage',async()=>{
  await open(m);await editFields(m,"O'Brien <script>",'A literal <img> title','PRIVATE-TEMPLATE-NOTES\n<script>window.templateXss=1</script>');await m.fill('#taskTemplateTags','work, weekly');await save(m);assert.equal(await m.evaluate(()=>templateContext.items.length),1);first=(await latest(author)).items[0];
  assert.match(await m.locator('#personalTaskTemplates').textContent(),/O'Brien <script>/);assert.equal(await m.locator('#personalTaskTemplates script, #personalTaskTemplates img').count(),0);assert.equal(await m.evaluate(()=>window.templateXss),undefined);
  assert.equal(await m.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}).includes('PRIVATE-TEMPLATE-NOTES')),false);
  await open(a);assert.equal(await a.locator('#personalTaskTemplates li').count(),0);await a.evaluate(()=>hideModal('taskTemplatesModal',true));
 });
 await check('capturing a composer draft omits its absolute date and preserves it while saving',async()=>{
  await m.evaluate(()=>hideModal('taskTemplatesModal',true));await m.fill('#taskInput','Captured task');await m.fill('#taskNotes','Captured context');await m.fill('#taskDueDate','2030-12-24T09:00');
  await open(m);await m.click('#captureTaskTemplate');assert.equal(await m.inputValue('#taskTemplateTitle'),'Captured task');assert.equal(await m.inputValue('#taskTemplateDue'),'none');await m.fill('#taskTemplateName','Captured personal template');await save(m);assert.equal(await m.inputValue('#taskInput'),'Captured task');assert.equal(await m.inputValue('#taskDueDate'),'2030-12-24T09:00');
 });
 await check('dirty editor and composer replacement require an explicit choice',async()=>{
  await m.fill('#taskTemplateNotes','Local unsaved change');m.once('dialog',d=>d.dismiss());await m.keyboard.press('Escape');assert.equal(await m.locator('#taskTemplatesModal').isVisible(),true);
  m.once('dialog',d=>d.dismiss());await m.click('#useTaskTemplate');assert.equal(await m.inputValue('#taskInput'),'Captured task');assert.equal(await m.locator('#taskTemplatesModal').isVisible(),true);
  m.once('dialog',d=>d.accept());await m.click('#newTaskTemplate');
 });
 await check('stale edits retain the draft and require reviewed save after a remote library change',async()=>{
  await m.locator(`[data-template-id="${first.id}"] [data-template-act="edit"]`).click();await m.fill('#taskTemplateNotes','My conflict draft');
  const server=await latest(author);server.items[0].notes='Remote revision';assert.equal((await api(author,'/api/task-templates','PUT',{items:server.items},server.version)).status,200);
  await save(m);assert.equal(await m.evaluate(()=>templateContext.locked),true);await m.click('#refreshTaskTemplates');await m.waitForFunction(()=>templateContext?.latest&&!templateContext.loading);
  assert.equal(await m.inputValue('#taskTemplateNotes'),'My conflict draft');await m.click('#keepTemplateDraft');await save(m);assert.equal((await latest(author)).items.find(row=>row.id===first.id).notes,'My conflict draft');
 });
 await check('refresh after remote deletion cannot silently drop an edited template draft',async()=>{
  await m.fill('#taskTemplateNotes','Keep this deleted template draft');const server=await latest(author);assert.equal((await api(author,'/api/task-templates','PUT',{items:server.items.filter(row=>row.id!==first.id)},server.version)).status,200);
  await m.click('#refreshTaskTemplates');await m.waitForFunction(()=>templateContext?.latest&&!templateContext.loading);assert.equal(await m.inputValue('#taskTemplateNotes'),'Keep this deleted template draft');await m.click('#keepTemplateDraft');assert.equal(await m.evaluate(()=>templateContext.editId),null);await save(m);
  const saved=(await latest(author)).items.find(row=>row.notes==='Keep this deleted template draft');assert.ok(saved);assert.notEqual(saved.id,first.id);
 });
 await check('committed lost responses reconcile once without replaying the replacement',async()=>{
  await m.click('#newTaskTemplate');await editFields(m,'Lost response','Reconcile this saved template','Committed once');let writes=0;const pattern='**/api/task-templates';
  await m.route(pattern,async route=>{if(route.request().method()!=='PUT')return route.continue();writes++;await route.fetch();await route.abort('failed');});await save(m);assert.equal(await m.evaluate(()=>templateContext.locked),true);assert.equal(writes,1);
  await m.click('#refreshTaskTemplates');await ready(m);assert.equal(await m.evaluate(()=>templateContext.locked),false);assert.equal(await m.evaluate(()=>templateChanged()),false);assert.equal((await latest(author)).items.filter(row=>row.name==='Lost response').length,1);assert.equal(writes,1);await m.unroute(pattern);
 });
 await check('malformed success keeps the draft and blocks mutation until a real read',async()=>{
  await m.click('#newTaskTemplate');await editFields(m,'Malformed response','Draft kept','Never silently discarded');const pattern='**/api/task-templates';await m.route(pattern,route=>route.request().method()==='PUT'?route.fulfill({status:200,contentType:'application/json',body:'{}'}):route.continue());await save(m);assert.equal(await m.evaluate(()=>templateContext.locked),true);assert.equal(await m.inputValue('#taskTemplateNotes'),'Never silently discarded');await m.unroute(pattern);await m.click('#refreshTaskTemplates');await ready(m);assert.equal(await m.evaluate(()=>templateContext.locked),false);
  m.once('dialog',d=>d.accept());await m.click('#newTaskTemplate');
 });
 await check('read-only viewers can save private templates while applying is disabled',async()=>{
  await open(v);await editFields(v,'Viewer private','Private preset','Viewer context');await save(v);assert.equal((await latest(viewer)).items.length,1);assert.equal(await v.locator('#useTaskTemplate').isDisabled(),true);
 });
 await check('library and tips fit phones/tablets/desktop in both themes with touch targets',async()=>{
  for(const width of [320,390,768,1440])for(const theme of ['light','dark'])for(const p of [m,v]){await p.setViewportSize({width,height:900});await p.evaluate(t=>document.documentElement.setAttribute('data-theme',t),theme);const layout=await p.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,modal:[...document.querySelectorAll('.modal:not([hidden]) .modal-content')].map(el=>({client:el.clientWidth,scroll:el.scrollWidth}))}));assert.ok(layout.scroll<=layout.client+1&&layout.modal.every(el=>el.scroll<=el.client+1),JSON.stringify({width,theme,layout}));}
  for(const p of [m,v])await p.setViewportSize({width:390,height:844});assert.ok(await m.locator('#saveTaskTemplate').evaluate(el=>el.getBoundingClientRect().height>=44));assert.ok(await m.locator('#useTaskTemplate').evaluate(el=>el.getBoundingClientRect().height>=44));
 });
 await check('getting-started dismissal syncs independently, including stale preferences',async()=>{
  await a.waitForFunction(()=>gettingStarted.loaded);await a.click('#hideGettingStarted');await a.waitForFunction(()=>gettingStarted.loaded&&!gettingStarted.busy);assert.equal(await a.locator('#gettingStartedPanel').isHidden(),true);assert.equal((await api(owner,'/api/getting-started')).data.hidden,true);
  const page=await pageFor(owner);assert.equal(await page.locator('#gettingStartedPanel').isHidden(),true);await page.click('#showGettingStarted');await page.click('#keepGettingStarted');await page.waitForFunction(()=>gettingStarted.loaded&&!gettingStarted.busy);assert.equal((await api(owner,'/api/getting-started')).data.hidden,false);
  await a.click('#showGettingStarted');await a.click('#keepGettingStarted');await a.waitForFunction(()=>gettingStarted.failed&&!gettingStarted.busy);await a.click('#refreshGettingStarted');await a.waitForFunction(()=>gettingStarted.loaded&&!gettingStarted.busy);assert.equal(await a.locator('#gettingStartedPanel').isVisible(),true);
 });
 await check('workspace changes clear private drafts and fence a delayed submitted response',async()=>{
  const other=id('workspaces','other'),membership=id('workspace_members','other_author');await sql(`CREATE ${other} SET name='Other',owner_id=${owner.id};CREATE ${membership} SET user_id=${author.id},workspace_id=${other},role='member';`);await m.evaluate(()=>loadWorkspaces());
  await editFields(m,'Late update','Late task','Late private draft');let release,started;const held=new Promise(r=>release=r),arrived=new Promise(r=>started=r),pattern='**/api/task-templates';
  await m.route(pattern,async route=>{if(route.request().method()!=='PUT')return route.continue();const response=await route.fetch();started();await held;await route.fulfill({response}).catch(()=>{});});await m.click('#saveTaskTemplate');await arrived;m.once('dialog',d=>d.accept());await m.evaluate(id=>switchWorkspace(id),other);release();await m.unroute(pattern);await m.waitForTimeout(100);assert.equal(await m.evaluate(()=>templateContext),null);assert.equal(await m.locator('#taskTemplatesModal').isHidden(),true);assert.equal(await m.inputValue('#taskTemplateNotes'),'');
 });
 await check('late private reads cannot repopulate a logged-out template library',async()=>{
  await v.evaluate(()=>hideModal('taskTemplatesModal',true));let release,started;const held=new Promise(r=>release=r),arrived=new Promise(r=>started=r),pattern='**/api/task-templates';await v.route(pattern,async route=>{const response=await route.fetch();started();await held;await route.fulfill({response}).catch(()=>{});});await v.click('#openTaskTemplates');await arrived;await v.evaluate(()=>showLoggedOut());release();await v.unroute(pattern);await v.waitForTimeout(100);assert.equal(await v.locator('#personalTaskTemplates li').count(),0);assert.equal(await v.inputValue('#taskTemplateNotes'),'');assert.equal(await v.evaluate(()=>templateContext),null);
 });
 await check('guest starters work without an account, never upload templates and keep dismissal in memory',async()=>{
  const guest=await pageFor(null);let writes=0;await guest.route('**/api/**',route=>{if(route.request().method()!=='GET')writes++;return route.continue();});await guest.click('#hideGettingStarted');assert.equal(await guest.locator('#gettingStartedPanel').isHidden(),true);await open(guest);assert.equal(await guest.locator('#saveTaskTemplate').isDisabled(),true);await guest.locator('[data-template-id="study"] [data-template-act="use"]').click();assert.match(await guest.inputValue('#taskInput'),/learning session/);assert.equal(writes,0);assert.deepEqual(errors,[]);
 });
 console.log(`Templates browser suite: ${passed} checks passed`);
}catch(error){const page=contexts[0]?.pages()[0];if(page)await page.screenshot({path:'/tmp/taskmanager-templates-ui-failure.png'});throw error;}finally{for(const ctx of contexts)await ctx.close();await browser.close();}
