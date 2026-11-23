import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {request} from 'node:http';
import {chromium} from 'playwright-core';
const base=new URL(process.env.BASE_URL),database=new URL(process.env.TEST_DB_URL);
for(const url of [base,database]){assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.ok(url.port&&!['9000','8010'].includes(url.port));}
const run=randomBytes(5).toString('hex'),id=(table,key)=>`${table}:commentui_${run}_${key}`,hash=s=>createHash('sha256').update(s).digest('hex');
async function sql(query){const response=await fetch(new URL('/sql',database),{method:'POST',headers:{Authorization:'Basic '+Buffer.from('itroot:itpass').toString('base64'),Accept:'application/json','surreal-ns':'taskmanager_it','surreal-db':'main'},body:query});assert.equal(response.status,200);const rows=await response.json();for(const row of rows)assert.equal(row.status,'OK',row.result);return rows.at(-1).result;}
function api(user,path,method='GET',body,version){const payload=body===undefined?undefined:JSON.stringify(body);return new Promise((resolve,reject)=>{const req=request(new URL(path,base),{method,agent:false,localAddress:'127.0.0.20',timeout:30000,headers:{'Content-Type':'application/json',Cookie:`session_token=${user.token}`,'X-CSRF-Token':user.csrf,...(payload===undefined?{}:{'Content-Length':Buffer.byteLength(payload)}),...(version===undefined?{}:{'If-Match':`"v${version}"`})}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',reject);res.on('end',()=>{try{resolve({status:res.statusCode,data:JSON.parse(Buffer.concat(chunks).toString())});}catch(e){reject(e);}});});req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('Isolated discussion browser fixture timeout')));req.end(payload);});}
const users={};for(const name of ['owner','author','viewer']){const user=users[name]={id:id('users',name),token:randomBytes(32).toString('hex'),csrf:randomBytes(32).toString('hex'),membership:id('workspace_members',name)};await sql(`CREATE ${user.id} SET name='${name} <text>',email='comment-ui-${run}-${name}@example.invalid',password_hash='reset-required',email_verified=true;CREATE ${id('sessions',name)} SET user_id=${user.id},token='${hash(user.token)}',csrf_hash='${hash(user.csrf)}',expires_at=time::now()+1h;`);}
const {owner,author,viewer}=users,ws=id('workspaces','main'),task=id('tasks','main'),child=id('tasks','child');
await sql(`CREATE ${ws} SET owner_id=${owner.id},name='Discussion browser';CREATE ${task} SET workspace_id=${ws},user_id=${owner.id},title='Plan together';CREATE ${child} SET workspace_id=${ws},user_id=${author.id},title='Subtask discussion',parent_id=${task};`);
for(const [name,user] of Object.entries(users))await sql(`CREATE ${user.membership} SET workspace_id=${ws},user_id=${user.id},role='${name==='author'?'member':name}';`);
let executablePath=process.env.CHROME_PATH;
for(const root of [process.env.HOME+'/.cache/ms-playwright','/ms-playwright']){if(executablePath||!fs.existsSync(root))continue;for(const dir of fs.readdirSync(root))for(const rel of ['chrome-linux/chrome','chrome-linux64/chrome']){const p=`${root}/${dir}/${rel}`;if(fs.existsSync(p))executablePath=p;}}
const browser=await chromium.launch({executablePath,args:['--no-sandbox']}),contexts=[],errors=[];
async function pageFor(user){const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,timezoneId:'Europe/Bucharest'});contexts.push(context);if(user)await context.addCookies([{name:'session_token',value:user.token,url:base.origin,httpOnly:true,sameSite:'Strict'},{name:'csrf_token',value:user.csrf,url:base.origin,httpOnly:false,sameSite:'Strict'}]);const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(base.href,{waitUntil:'networkidle'});if(user)await page.waitForFunction(()=>state.user&&state.tasks.length>0);return page;}
let passed=0;async function check(name,fn){await fn();passed++;console.log('PASS '+name);}
const ready=p=>p.waitForFunction(()=>commentContext?.loaded&&!commentContext.busy&&!commentContext.loading);
const open=async(p,t=task)=>{await p.locator(`[data-comment-task="${t}"]`).first().click();await ready(p);};
const submit=async(p,text)=>{await p.fill('#taskCommentBody',text);await p.click('#saveTaskComment');await p.waitForFunction(()=>commentContext&&!commentContext.busy&&!commentContext.loading);};
const createPattern=/\/api\/tasks\/[^/]+\/comments$/;
const thread=`/api/tasks/${task}/comments`;
try{
 const m=await pageFor(author),v=await pageFor(viewer),a=await pageFor(owner);let original;
 await check('discussion opens from list and plaintext/XSS stays text with no persistent draft',async()=>{
  await open(m);assert.equal(await m.locator('#taskCommentList li').count(),0);
  const body='<script>window.discussionXss=1</script>\nTeam update';await submit(m,body);
  assert.equal(await m.locator('#taskCommentList li').count(),1);assert.equal(await m.locator('#taskCommentList .comment-body').textContent(),body);
  assert.equal(await m.evaluate(()=>window.discussionXss),undefined);assert.equal(await m.locator('#taskCommentList script, #taskCommentList img').count(),0);
  assert.equal(await m.inputValue('#taskCommentBody'),'');original=await m.evaluate(()=>commentContext.items[0]);
  await m.fill('#taskCommentBody','Private comment draft');assert.equal(await m.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}).includes('Private comment draft')),false);
  m.once('dialog',d=>d.dismiss());await m.keyboard.press('Escape');assert.equal(await m.locator('#taskCommentsModal').isVisible(),true);
  m.once('dialog',d=>d.accept());await m.click('#cancelTaskComment');
 });
 await check('read-only viewers can inspect safe author names while owners can moderate without editing another author',async()=>{
  await open(v);assert.equal(await v.locator('#taskCommentForm').isHidden(),true);assert.equal(await v.locator('[data-comment-act="edit"], [data-comment-act="delete"]').count(),0);
  assert.equal(await v.locator('.comment-heading strong').textContent(),'author <text>');assert.equal(await v.locator('.comment-heading text').count(),0);
  await open(a);assert.equal(await a.locator('#taskCommentList [data-comment-act="edit"]').count(),0);assert.equal(await a.locator('#taskCommentList [data-comment-act="delete"]').count(),1);
 });
 await check('date-independent comments fit phones/tablets/desktop in light and dark with 44px controls',async()=>{
  for(const width of [320,390,768,1440])for(const theme of ['light','dark']){await m.setViewportSize({width,height:900});await m.evaluate(t=>document.documentElement.setAttribute('data-theme',t),theme);assert.ok(await m.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
  await m.setViewportSize({width:390,height:844});assert.ok(await m.locator('#saveTaskComment').evaluate(el=>el.getBoundingClientRect().height>=44));
 });
 await check('pending submission disables controls and duplicate submit events cannot create extra comments',async()=>{
  let release;const hold=new Promise(r=>release=r);let count=0;await m.route(createPattern,async route=>{count++;await hold;await route.continue();});
  await m.fill('#taskCommentBody','One pending submission');await m.click('#saveTaskComment');await m.waitForFunction(()=>commentContext?.busy===true);
  await m.evaluate(()=>{const f=document.getElementById('taskCommentForm');f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
  assert.ok(await m.locator('#taskCommentBody').isDisabled());assert.equal(count,1);release();await ready(m);await m.unroute(createPattern);
  assert.equal((await m.locator('.comment-body').allTextContents()).filter(s=>s==='One pending submission').length,1);
 });
 await check('committed POST with a lost response reconciles by read without another POST',async()=>{
  let posts=0;await m.route(createPattern,async route=>{posts++;await route.fetch();await route.abort('timedout');});
  await submit(m,'Saved despite lost response');assert.equal(await m.inputValue('#taskCommentBody'),'Saved despite lost response');assert.ok(await m.locator('#saveTaskComment').isDisabled());await m.unroute(createPattern);
  await m.click('#refreshTaskComments');await ready(m);assert.equal(await m.inputValue('#taskCommentBody'),'');assert.equal(posts,1);
  assert.equal((await m.locator('.comment-body').allTextContents()).filter(s=>s==='Saved despite lost response').length,1);
 });
 await check('rejected POST keeps the draft and an explicit read permits retry with the same identity',async()=>{
  let firstKey;await m.route(createPattern,route=>{firstKey=route.request().postDataJSON().client_id;return route.fulfill({status:503,contentType:'application/json',body:'{"error":"Synthetic outage"}'});});
  await submit(m,'Retry this draft');assert.equal(await m.inputValue('#taskCommentBody'),'Retry this draft');assert.ok(await m.locator('#saveTaskComment').isDisabled());await m.unroute(createPattern);
  await m.click('#refreshTaskComments');await ready(m);assert.ok(await m.locator('#saveTaskComment').isEnabled());let retried;
  await m.route(createPattern,route=>{retried=route.request().postDataJSON().client_id;return route.continue();});await m.click('#saveTaskComment');await ready(m);await m.unroute(createPattern);assert.equal(retried,firstKey);
 });
 await check('malformed successful envelope never clears a private draft or claims a saved comment',async()=>{
  await m.route(createPattern,route=>route.fulfill({status:201,contentType:'application/json',body:'{"id":"task_comments:invalid"}'}));
  await submit(m,'Unconfirmed response draft');assert.equal(await m.inputValue('#taskCommentBody'),'Unconfirmed response draft');assert.ok(await m.locator('#saveTaskComment').isDisabled());await m.unroute(createPattern);
  await m.click('#refreshTaskComments');await ready(m);m.once('dialog',d=>d.accept());await m.click('#cancelTaskComment');
 });
 await check('two-device stale edit retains draft and requires current-version review before an explicit save',async()=>{
  await m.locator(`[data-comment-id="${original.id}"] [data-comment-act="edit"]`).click();await m.fill('#taskCommentBody','My retained edit');
  const remote=await api(author,thread+'/'+original.id,'PUT',{membership_id:author.membership,body:'Other device edit'},original.version);assert.equal(remote.status,200);
  await m.click('#saveTaskComment');await m.waitForFunction(()=>commentContext?.locked&&!commentContext.busy);assert.equal(await m.inputValue('#taskCommentBody'),'My retained edit');
  await m.click('#refreshTaskComments');await ready(m);assert.equal(await m.locator('#taskCommentLatest').textContent(),'Other device edit');assert.ok(await m.locator('#saveTaskComment').isDisabled());
  await m.locator('[data-comment-act="keep-draft"]').click();assert.equal(await m.inputValue('#taskCommentBody'),'My retained edit');assert.ok(await m.locator('#saveTaskComment').isEnabled());
  await m.click('#saveTaskComment');await ready(m);assert.equal(await m.locator(`[data-comment-id="${original.id}"] .comment-body`).textContent(),'My retained edit');
 });
 await check('moderation clears text and a removed edit can only become a new comment by explicit choice',async()=>{
  await m.locator(`[data-comment-id="${original.id}"] [data-comment-act="edit"]`).click();await m.fill('#taskCommentBody','Draft after moderation');
  await a.click('#refreshTaskComments');await ready(a);a.once('dialog',d=>d.accept());await a.locator(`[data-comment-id="${original.id}"] [data-comment-act="delete"]`).click();await ready(a);
  assert.equal(await a.locator(`[data-comment-id="${original.id}"] .comment-body`).textContent(),'Comment removed');
  await m.click('#saveTaskComment');await m.waitForFunction(()=>commentContext?.locked&&!commentContext.busy);await m.click('#refreshTaskComments');await ready(m);
  assert.equal(await m.inputValue('#taskCommentBody'),'Draft after moderation');assert.equal(await m.locator('#taskCommentLatest').textContent(),'Comment removed');
  await m.locator('[data-comment-act="keep-draft"]').click();assert.equal(await m.locator('#saveTaskComment').textContent(),'Post comment');await m.click('#saveTaskComment');await ready(m);
  const row=await m.evaluate(()=>commentContext.items.find(c=>c.body==='Draft after moderation'));assert.notEqual(row.id,original.id);
 });
 await check('read failure clears old rows and preserves an unposted draft until explicit retry',async()=>{
  await m.fill('#taskCommentBody','Kept during refresh failure');await m.route(/\/comments\?after=/,route=>route.fulfill({status:503,contentType:'application/json',body:'{"error":"Synthetic read outage"}'}));
  await m.click('#refreshTaskComments');await m.waitForFunction(()=>commentContext&&!commentContext.loading&&!commentContext.loaded);assert.equal(await m.locator('#taskCommentList li').count(),0);assert.equal(await m.inputValue('#taskCommentBody'),'Kept during refresh failure');assert.ok(await m.locator('#saveTaskComment').isDisabled());
  await m.unroute(/\/comments\?after=/);await m.click('#refreshTaskComments');await ready(m);m.once('dialog',d=>d.accept());await m.click('#cancelTaskComment');
 });
 await check('server pagination stays at 25 rows and keyboard focus returns to the page status',async()=>{
  await sql(`FOR $n IN 101..131 { CREATE type::record('task_comments',string::concat('commentui_${run}_page_',<string>$n)) SET task_id=${task},workspace_id=${ws},author_id=${owner.id},membership_id=${owner.membership},create_hash='fixture',body='Bounded page',seq=$n,created_at=time::now(); };UPDATE ${task} SET comment_sequence=130;`);
  await m.click('#refreshTaskComments');await ready(m);assert.equal(await m.locator('#taskCommentList li').count(),25);await m.click('#nextTaskComments');await ready(m);assert.ok(await m.locator('#taskCommentList li').count()<=25);await m.waitForFunction(()=>document.activeElement.id==='taskCommentsStatus');
  await m.click('#previousTaskComments');await ready(m);
 });
 await check('archived discussions remain readable and refuse composing until unarchived',async()=>{
  assert.equal((await api(owner,`/api/workspaces/${ws}/archive`,'POST',{archived:true,expected_version:0})).status,200);
  await m.click('#refreshTaskComments');await ready(m);assert.equal(await m.locator('#taskCommentForm').isHidden(),true);assert.equal(await m.locator('#taskCommentList [data-comment-act="edit"], #taskCommentList [data-comment-act="delete"]').count(),0);
  assert.equal((await api(owner,`/api/workspaces/${ws}/archive`,'POST',{archived:false,expected_version:1})).status,200);await m.click('#refreshTaskComments');await ready(m);assert.equal(await m.locator('#taskCommentForm').isVisible(),true);
 });
 await check('comments are reachable on Kanban and lazy-loaded subtasks',async()=>{
  await m.keyboard.press('Escape');await m.click('[data-view="board"]');await m.locator(`#board [data-comment-task="${task}"]`).click();await ready(m);await m.keyboard.press('Escape');
  await m.click('[data-view="list"]');await m.locator(`[data-act="show-subtasks"][data-id="${task}"]`).click();await m.waitForFunction(()=>mainView.child&&!mainView.child.busy);
  await open(m,child);assert.equal(await m.locator('#taskCommentsTask').textContent(),'Subtask discussion');await m.keyboard.press('Escape');await open(m);
 });
 await check('workspace switch clears private draft and fences a delayed submitted response',async()=>{
  const second=id('workspaces','second'),other=id('tasks','second');await sql(`CREATE ${second} SET name='Other discussion',owner_id=${author.id};CREATE ${id('workspace_members','second')} SET workspace_id=${second},user_id=${author.id},role='owner';CREATE ${other} SET workspace_id=${second},user_id=${author.id},title='Other task';`);
  await m.evaluate(async()=>await loadWorkspaces());let release;const hold=new Promise(r=>release=r);await m.route(createPattern,async route=>{await hold;await route.fulfill({status:201,contentType:'application/json',body:JSON.stringify(original)}).catch(()=>{});});
  await m.fill('#taskCommentBody','Old workspace secret draft');await m.click('#saveTaskComment');await m.waitForFunction(()=>commentContext?.busy);m.once('dialog',d=>d.accept());await m.evaluate(ws=>switchWorkspace(ws),second);release();await m.unroute(createPattern);
  assert.equal(await m.locator('#taskCommentsModal').isHidden(),true);assert.equal(await m.inputValue('#taskCommentBody'),'');assert.equal(await m.evaluate(()=>commentContext),null);
  await m.evaluate(ws=>switchWorkspace(ws),ws);await open(m);
 });
 await check('access revocation clears private discussion and does not turn a denied read into an empty success',async()=>{
  await m.fill('#taskCommentBody','Private revoked draft');assert.equal((await api(owner,`/api/workspaces/${ws}/members`,'DELETE',{user_id:author.id})).status,200);
  await m.click('#refreshTaskComments');await m.waitForSelector('#taskCommentsModal',{state:'hidden'});assert.equal(await m.inputValue('#taskCommentBody'),'');assert.equal(await m.locator('#taskCommentList li').count(),0);
 });
 await check('logout fences a delayed private response and clears hidden discussion content',async()=>{
  await a.click('#refreshTaskComments');await ready(a);let release;const hold=new Promise(r=>release=r);await a.route(/\/comments\?after=/,async route=>{const response=await route.fetch();await hold;await route.fulfill({response}).catch(()=>{});});
  await a.click('#refreshTaskComments');await a.waitForFunction(()=>commentContext?.loading);await a.evaluate(()=>showLoggedOut());release();await a.unroute(/\/comments\?after=/);
  assert.equal(await a.locator('#taskCommentsModal').isHidden(),true);assert.equal(await a.locator('#taskCommentList li').count(),0);assert.equal(await a.locator('#taskCommentsTask').textContent(),'');
 });
 await check('guest mode offers no server discussion controls and pages have no uncaught exceptions',async()=>{
  const guest=await pageFor(null);assert.equal(await guest.locator('[data-comment-task]').count(),0);assert.deepEqual(errors,[]);
 });
 console.log(`Comments browser suite: ${passed} checks passed`);
}finally{await browser.close();}
