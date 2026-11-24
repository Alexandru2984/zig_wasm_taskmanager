import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {request} from 'node:http';
import {chromium} from 'playwright-core';
const base=new URL(process.env.BASE_URL),database=new URL(process.env.TEST_DB_URL);
for(const url of [base,database]){assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.ok(url.port&&!['9000','8010'].includes(url.port));}
const run=randomBytes(5).toString('hex'),id=(table,key)=>`${table}:mentionui_${run}_${key}`,hash=s=>createHash('sha256').update(s).digest('hex');
async function sql(query){const response=await fetch(new URL('/sql',database),{method:'POST',headers:{Authorization:'Basic '+Buffer.from('itroot:itpass').toString('base64'),Accept:'application/json','surreal-ns':'taskmanager_it','surreal-db':'main'},body:query});assert.equal(response.status,200);const rows=await response.json();for(const row of rows)assert.equal(row.status,'OK',row.result);return rows.at(-1).result;}
function api(user,path,method='GET',body,version){const payload=body===undefined?undefined:JSON.stringify(body);return new Promise((resolve,reject)=>{const req=request(new URL(path,base),{method,agent:false,localAddress:'127.0.0.22',timeout:30000,headers:{'Content-Type':'application/json',Cookie:`session_token=${user.token}`,'X-CSRF-Token':user.csrf,...(payload===undefined?{}:{'Content-Length':Buffer.byteLength(payload)}),...(version===undefined?{}:{'If-Match':`"v${version}"`})}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',reject);res.on('end',()=>{try{resolve({status:res.statusCode,data:JSON.parse(Buffer.concat(chunks).toString())});}catch(e){reject(e);}});});req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('Isolated discussion browser fixture timeout')));req.end(payload);});}
const users={};for(const name of ['owner','author','viewer']){const user=users[name]={id:id('users',name),token:randomBytes(32).toString('hex'),csrf:randomBytes(32).toString('hex'),membership:id('workspace_members',name)};await sql(`CREATE ${user.id} SET name='${name} <text>',email='mention-ui-${run}-${name}@example.invalid',password_hash='reset-required',email_verified=true;CREATE ${id('sessions',name)} SET user_id=${user.id},token='${hash(user.token)}',csrf_hash='${hash(user.csrf)}',expires_at=time::now()+1h;`);}
const {owner,author,viewer}=users,ws=id('workspaces','main'),task=id('tasks','main'),child=id('tasks','child');
await sql(`CREATE ${ws} SET owner_id=${owner.id},name='Discussion browser';CREATE ${task} SET workspace_id=${ws},user_id=${owner.id},title='Plan together';CREATE ${child} SET workspace_id=${ws},user_id=${author.id},title='Subtask discussion',parent_id=${task};`);
for(const [name,user] of Object.entries(users))await sql(`CREATE ${user.membership} SET workspace_id=${ws},user_id=${user.id},role='${name==='author'?'member':name}';`);
let executablePath=process.env.CHROME_PATH;
for(const root of [process.env.HOME+'/.cache/ms-playwright','/ms-playwright']){if(executablePath||!fs.existsSync(root))continue;for(const dir of fs.readdirSync(root))for(const rel of ['chrome-linux/chrome','chrome-linux64/chrome']){const p=`${root}/${dir}/${rel}`;if(fs.existsSync(p))executablePath=p;}}
const browser=await chromium.launch({executablePath,args:['--no-sandbox']}),contexts=[],errors=[];
async function pageFor(user){const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,timezoneId:'Europe/Bucharest'});contexts.push(context);if(user)await context.addCookies([{name:'session_token',value:user.token,url:base.origin,httpOnly:true,sameSite:'Strict'},{name:'csrf_token',value:user.csrf,url:base.origin,httpOnly:false,sameSite:'Strict'}]);const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(base.href,{waitUntil:'networkidle'});if(user)await page.waitForFunction(()=>state.user&&state.tasks.length>0);return page;}
let passed=0;async function check(name,fn){await fn();passed++;console.log('PASS '+name);}
const ready=p=>p.waitForFunction(()=>notificationContext?.loaded&&!notificationContext.busy&&!notificationContext.loading);
const commentReady=p=>p.waitForFunction(()=>commentContext?.loaded&&!commentContext.busy&&!commentContext.loading);
const openInbox=async p=>{await p.click('#openNotifications');await ready(p);};
const closeInbox=async p=>{await p.evaluate(()=>hideModal('notificationsModal',true));};
const thread=`/api/tasks/${task}/comments`;
const mention=async(body='Mention from API',targets=[viewer.id])=>{const r=await api(author,thread,'POST',{client_id:randomBytes(16).toString('hex'),membership_id:author.membership,body,mentions:targets});assert.equal(r.status,201);return r.data;};
try{
 const m=await pageFor(author),v=await pageFor(viewer),a=await pageFor(owner);let posted;
 await check('explicit searchable mention picker preserves literal names and private draft',async()=>{
  await m.locator(`[data-comment-task="${task}"]`).first().click();await commentReady(m);
  await m.fill('#commentMemberSearch','viewer');await m.click('#findCommentMembers');await m.waitForFunction(()=>document.querySelector('#commentMemberResults button'));
  await m.locator(`[data-mention-user="${viewer.id}"]`).click();assert.equal(await m.locator('#commentMentionSelection button').textContent(),'viewer <text> ×');
  assert.equal(await m.locator('#commentMentionSelection text').count(),0);assert.equal(await m.evaluate(()=>taskCommentsDirty()),true);
  await m.fill('#taskCommentBody','Private mention draft');assert.equal(await m.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}).includes('Private mention draft')),false);
  m.once('dialog',d=>d.dismiss());await m.keyboard.press('Escape');assert.equal(await m.locator('#taskCommentsModal').isVisible(),true);
  await m.click('#saveTaskComment');await commentReady(m);assert.equal(await m.inputValue('#taskCommentBody'),'');assert.equal(await m.locator('#commentMentionSelection button').count(),0);
  posted=await m.evaluate(()=>commentContext.items[0]);assert.equal(posted.mentions[0].user_id,viewer.id);assert.match(await m.locator('.comment-mentions').textContent(),/viewer <text>/);
 });
 await check('inbox is private, accessible to viewers and safe against markup-shaped labels',async()=>{
  await openInbox(v);assert.equal(await v.locator('#notificationList li').count(),1);assert.match(await v.locator('#notificationList').textContent(),/author <text> mentioned you/);
  assert.equal(await v.locator('#notificationList text, #notificationList script').count(),0);assert.equal(await v.locator('#notificationBadge').textContent(),'1');
  assert.equal(await v.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}).includes('Mention from API')),false);
  await openInbox(a);assert.equal(await a.locator('#notificationList li').count(),0);await closeInbox(a);
 });
 await check('inbox and mention picker fit 320/390/768/1440px, both themes and touch targets',async()=>{
  for(const width of [320,390,768,1440])for(const theme of ['light','dark'])for(const p of [m,v]){await p.setViewportSize({width,height:900});await p.evaluate(t=>document.documentElement.setAttribute('data-theme',t),theme);const layout=await p.evaluate(()=>{const root=document.documentElement;return {client:root.clientWidth,scroll:root.scrollWidth,inner:innerWidth,modals:[...document.querySelectorAll('.modal:not([hidden]) .modal-content')].map(el=>({client:el.clientWidth,scroll:el.scrollWidth,overflow:[...el.querySelectorAll('*')].filter(e=>e.getBoundingClientRect().right>el.getBoundingClientRect().right+1).slice(0,8).map(e=>({id:e.id,tag:e.tagName,right:e.getBoundingClientRect().right,width:e.getBoundingClientRect().width}))}))};});assert.ok(layout.scroll<=layout.client+1&&layout.modals.every(el=>el.scroll<=el.client+1),`overflow at ${width} ${theme}: ${JSON.stringify(layout)}`);}
  for(const p of [m,v])await p.setViewportSize({width:390,height:844});
  for(const button of ['#saveTaskComment','#findCommentMembers'])assert.ok(await m.locator(button).evaluate(el=>el.getBoundingClientRect().height>=44));
  assert.ok(await v.locator('[data-notification-act="open"]').evaluate(el=>el.getBoundingClientRect().height>=44));
 });
 await check('explicit read/unread state and dismissal update badge without duplicate mutations',async()=>{
  await v.locator('[data-notification-act="read"]').click();await ready(v);assert.match(await v.locator('#notificationList').textContent(),/· Read/);assert.equal(await v.locator('#notificationBadge').isHidden(),true);
  await v.locator('[data-notification-act="read"]').click();await ready(v);assert.equal(await v.locator('#notificationBadge').textContent(),'1');
 });
 await check('a committed lost response locks mutations until refresh without automatic replay',async()=>{
  let writes=0;const pattern=/\/api\/notifications\/mention_notifications%3A[^/?]+$/;
  await v.route(pattern,async route=>{writes++;await route.fetch();await route.abort('failed');});
  await v.locator('[data-notification-act="read"]').click();await v.waitForFunction(()=>notificationContext?.locked&&!notificationContext.busy);
  assert.equal(writes,1);assert.equal(await v.locator('[data-notification-act="read"]').isDisabled(),true);
  await v.unroute(pattern);await v.click('#refreshNotifications');await ready(v);assert.match(await v.locator('#notificationList').textContent(),/· Read/);assert.equal(writes,1);
 });
 await check('preferences retain drafts, reject stale revisions and require explicit reviewed save',async()=>{
  await v.uncheck('#notifyMentions');v.once('dialog',d=>d.dismiss());await v.keyboard.press('Escape');assert.equal(await v.locator('#notificationsModal').isVisible(),true);
  assert.equal((await api(viewer,'/api/notification-preferences','PUT',{mentions:false},0)).status,200);
  await v.click('#saveNotificationPreferences');await v.waitForFunction(()=>notificationContext?.locked&&!notificationContext.busy);assert.equal(await v.isChecked('#notifyMentions'),false);
  await v.click('#refreshNotifications');await ready(v);assert.equal(await v.locator('#saveNotificationPreferences').isDisabled(),true);
  await v.check('#notifyMentions');await v.click('#saveNotificationPreferences');await ready(v);assert.equal(await v.isChecked('#notifyMentions'),true);assert.equal(await v.evaluate(()=>notificationsDirty()),false);
 });
 await check('read-all uses captured cutoff and does not consume a newer unseen mention',async()=>{
  await mention('Before cutoff');await v.click('#refreshNotifications');await ready(v);await mention('After cutoff');
  await v.click('#readAllNotifications');await ready(v);assert.equal(await v.locator('#notificationBadge').textContent(),'1');
 });
 await check('opening a notification obtains current task authority and opens its discussion',async()=>{
  await v.locator('[data-notification-act="open"]').first().click();await commentReady(v);assert.equal(await v.locator('#notificationsModal').isHidden(),true);assert.equal(await v.locator('#taskCommentsTask').textContent(),'Plan together');assert.equal(await v.locator('#taskCommentForm').isHidden(),true);
  await v.evaluate(()=>hideModal('taskCommentsModal',true));
 });
 await check('remote workspace mentions open the correct discussion without changing the main view',async()=>{
  const remote=id('workspaces','remote'),rt=id('tasks','remote'),am=id('workspace_members','remote_author'),vm=id('workspace_members','remote_viewer'),om=id('workspace_members','remote_owner');
  await sql(`CREATE ${remote} SET owner_id=${owner.id},name='Other workspace';CREATE ${om} SET workspace_id=${remote},user_id=${owner.id},role='owner';CREATE ${am} SET workspace_id=${remote},user_id=${author.id},role='member';CREATE ${vm} SET workspace_id=${remote},user_id=${viewer.id},role='viewer';CREATE ${rt} SET workspace_id=${remote},user_id=${owner.id},title='Other workspace task';`);
  const r=await api(author,`/api/tasks/${rt}/comments`,'POST',{client_id:randomBytes(16).toString('hex'),membership_id:am,body:'Cross-workspace mention',mentions:[viewer.id]});assert.equal(r.status,201);
  await openInbox(v);await v.locator('#notificationList li').filter({hasText:'Other workspace task'}).locator('[data-notification-act="open"]').click();await commentReady(v);
  assert.equal(await v.evaluate(()=>commentContext.workspace),remote);assert.equal(await v.evaluate(()=>state.currentWorkspaceId),ws);assert.equal(await v.locator('#taskCommentsTask').textContent(),'Other workspace task');await v.evaluate(()=>hideModal('taskCommentsModal',true));
 });
 await check('a remote archived discussion cannot mark the main workspace as archived',async()=>{
  const remote=id('workspaces','remote'),rt=id('tasks','remote'),om=id('workspace_members','remote_owner');
  const r=await api(owner,`/api/tasks/${rt}/comments`,'POST',{client_id:randomBytes(16).toString('hex'),membership_id:om,body:'Mention remote author',mentions:[author.id]});assert.equal(r.status,201);
  await m.evaluate(()=>hideModal('taskCommentsModal',true));await openInbox(m);await m.locator('#notificationList li').filter({hasText:'Other workspace task'}).locator('[data-notification-act="open"]').click();await commentReady(m);
  await sql(`UPDATE ${remote} SET archived=true;`);await m.fill('#taskCommentBody','Archived remote draft');await m.click('#saveTaskComment');await m.waitForFunction(()=>commentContext?.locked&&!commentContext.busy);
  assert.equal(await m.evaluate(()=>currentWorkspace().archived),false);await m.click('#refreshTaskComments');await commentReady(m);assert.equal(await m.evaluate(()=>commentContext.archived),true);await m.evaluate(()=>hideModal('taskCommentsModal',true));
 });
 await check('revoked access clears private inbox payloads on refresh and old memberships cannot revive them',async()=>{
  await openInbox(v);await sql(`DELETE ${viewer.membership};`);await v.click('#refreshNotifications');await ready(v);
  assert.equal(await v.locator('#notificationList li').filter({hasText:'Plan together'}).count(),0);
  const next=id('workspace_members','viewer_rejoin');await sql(`CREATE ${next} SET workspace_id=${ws},user_id=${viewer.id},role='viewer';`);await v.click('#refreshNotifications');await ready(v);assert.equal(await v.locator('#notificationList li').filter({hasText:'Plan together'}).count(),0);
 });
 await check('malformed successful mutations remain locked until a real reconciliation read',async()=>{
  await v.route('**/api/notifications/read-all',route=>route.fulfill({status:200,contentType:'application/json',body:'{}'}));
  await v.click('#readAllNotifications');await v.waitForFunction(()=>notificationContext?.locked&&!notificationContext.busy);assert.equal(await v.locator('#readAllNotifications').isDisabled(),true);
  await v.unroute('**/api/notifications/read-all');await v.click('#refreshNotifications');await ready(v);
 });
 await check('logout and delayed inbox responses cannot repopulate private UI',async()=>{
  await closeInbox(v);let release,started;const held=new Promise(r=>release=r),arrived=new Promise(r=>started=r);
  const pattern=/\/api\/notifications(?:\?|$)/;await v.route(pattern,async route=>{const response=await route.fetch();started();await held;await route.fulfill({response}).catch(()=>{});});
  await v.click('#openNotifications');await arrived;await v.evaluate(()=>showLoggedOut());release();await v.unroute(pattern);await v.waitForTimeout(100);
  assert.equal(await v.locator('#notificationsModal').isHidden(),true);assert.equal(await v.locator('#notificationList li').count(),0);assert.equal(await v.evaluate(()=>notificationContext),null);
 });
 await check('guest navigation exposes no inbox and all browser scenarios stay error-free',async()=>{
  const guest=await pageFor(null);assert.equal(await guest.locator('#openNotifications').isVisible(),false);assert.deepEqual(errors,[]);
 });
 console.log(`Mentions browser suite: ${passed} checks passed`);
 }catch(error){
 const page=contexts[0]?.pages()[0];if(page){await page.screenshot({path:'/tmp/taskmanager-mentions-ui-failure.png'});console.log('Failure geometry',await page.evaluate(()=>['taskCommentForm','taskCommentBody','commentMentionPicker','taskCommentHint','saveTaskComment'].map(id=>{const el=document.getElementById(id),r=el.getBoundingClientRect(),s=getComputedStyle(el);return {id,x:r.x,y:r.y,width:r.width,height:r.height,display:s.display,position:s.position,gridRows:s.gridTemplateRows,overflow:s.overflow,transform:s.transform};})));}throw error;
}finally{for(const ctx of contexts)await ctx.close();await browser.close();}
