import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {request} from 'node:http';
const base=new URL(process.env.BASE_URL),database=new URL(process.env.TEST_DB_URL);
for(const url of [base,database]){assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.ok(url.port&&!['9000','8010'].includes(url.port));}
const run=randomBytes(5).toString('hex'),id=(table,key)=>`${table}:comments_${run}_${key}`;
const hash=s=>createHash('sha256').update(s).digest('hex'),key=()=>randomBytes(16).toString('hex');
async function sql(query){const r=await fetch(new URL('/sql',database),{method:'POST',headers:{Authorization:'Basic '+Buffer.from('itroot:itpass').toString('base64'),Accept:'application/json','surreal-ns':'taskmanager_it','surreal-db':'main'},body:query});assert.equal(r.status,200);const rows=await r.json();for(const row of rows)assert.equal(row.status,'OK',row.result);return rows.at(-1).result;}
function api(user,path,method='GET',body,options={}){const payload=body===undefined?undefined:JSON.stringify(body);return new Promise((resolve,reject)=>{const req=request(new URL(path,base),{method,agent:false,localAddress:'127.0.0.19',timeout:30000,headers:{'Content-Type':'application/json',...(payload===undefined?{}:{'Content-Length':Buffer.byteLength(payload)}),...(user?{Cookie:`session_token=${user.token}`,...(options.csrf===false?{}:{'X-CSRF-Token':user.csrf})}:{}),...(options.version===undefined?{}:{'If-Match':typeof options.version==='string'?options.version:`"v${options.version}"`})}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',reject);res.on('end',()=>{try{resolve({status:res.statusCode,headers:res.headers,data:JSON.parse(Buffer.concat(chunks).toString())});}catch(e){reject(e);}});});req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('Isolated comment fixture timeout')));req.end(payload);});}
let passed=0;
async function check(name,fn){await fn();passed++;console.log('PASS '+name);}
const password='Aa1'+randomBytes(18).toString('base64url');
const signup=await api(null,'/api/auth/signup','POST',{name:'Comment credential fixture',email:`commentseed-${run}@example.invalid`,password});assert.equal(signup.status,201);
const storedHash=(await sql(`SELECT password_hash FROM ${signup.data.user.id};`))[0].password_hash;
const people={};
for(const name of ['owner','author','admin','member','viewer','outsider','revoked','archiverace','deleterace','throttled']){
 const user=people[name]={id:id('users',name),token:randomBytes(32).toString('hex'),csrf:randomBytes(32).toString('hex'),membership:id('workspace_members',name)};
 await sql(`CREATE ${user.id} SET name='${name}',email='comment-${run}-${name}@example.invalid',password_hash='${storedHash}',email_verified=true;CREATE ${id('sessions',name)} SET user_id=${user.id},token='${hash(user.token)}',csrf_hash='${hash(user.csrf)}',expires_at=time::now()+1h;`);
}
const {owner,author,admin,member,viewer,outsider,revoked,archiverace,deleterace,throttled}=people;
const ws=id('workspaces','a'),foreign=id('workspaces','foreign'),task=id('tasks','main'),child=id('tasks','child');
await sql(`CREATE ${ws} SET name='Discussion fixture',owner_id=${owner.id};CREATE ${foreign} SET name='Foreign',owner_id=${outsider.id};CREATE ${task} SET user_id=${owner.id},workspace_id=${ws},title='Discuss';CREATE ${child} SET user_id=${member.id},workspace_id=${ws},title='Child discussion',parent_id=${task};`);
for(const [name,user] of Object.entries(people)){if(name==='outsider')continue;const role=['owner','admin','viewer'].includes(name)?name:'member';await sql(`CREATE ${user.membership} SET workspace_id=${ws},user_id=${user.id},role='${role}';`);}
await sql(`CREATE ${outsider.membership} SET workspace_id=${foreign},user_id=${outsider.id},role='owner';`);
const path=t=>`/api/tasks/${t}/comments`,thread=path(task);
const create=(u,body='Hello team',client=key(),t=task,extra={})=>api(u,path(t),'POST',{client_id:client,membership_id:u.membership,body,...extra});
const change=(u,c,body,version=c.version,t=task)=>api(u,path(t)+'/'+c.id,'PUT',{membership_id:u.membership,body},{version});
const remove=(u,c,version=c.version,t=task)=>api(u,path(t)+'/'+c.id,'DELETE',{membership_id:u.membership},{version});
let original,originalKey;
await check('migration 018 exists and typed routes require authentication, current membership and methods',async()=>{
 assert.ok((await sql('SELECT version FROM schema_migrations;')).some(r=>r.version==='018_task_comments'));
 assert.equal((await api(null,thread)).status,401);assert.equal((await api(outsider,thread)).status,403);
 for(const bad of ['/api/tasks/users:bad/comments',thread+'/users:bad',thread+'/task_comments:bad/extra',thread+'Fake'])assert.equal((await api(owner,bad)).status,400);
 assert.equal((await api(owner,thread,'PATCH',{})).status,405);
 assert.equal((await api(owner,thread,'POST',{client_id:key(),membership_id:owner.membership,body:'CSRF'},{csrf:false})).status,403);
});
await check('member creation returns minimal plaintext, a strong ETag and no private cache',async()=>{
 originalKey=key();const r=await create(author,"A <script>alert(1)</script>\nO'Brien ă",originalKey,task,{author_id:outsider.id,workspace_id:foreign,version:999});
 assert.equal(r.status,201);original=r.data;assert.equal(original.author_id,author.id);assert.equal(original.workspace_id,ws);assert.equal(original.author_name,'author');assert.equal(original.seq,1);assert.equal(original.version,0);assert.equal(r.headers.etag,'"v0"');assert.equal(r.headers['cache-control'],'no-store');
 for(const field of ['email','password_hash','create_hash','membership_id','token'])assert.ok(!Object.hasOwn(original,field));
 assert.equal((await api(owner,`/api/tasks/${task}`)).data.version,0,'comments do not invalidate task edits');
});
await check('author labels are scoped snapshots and do not disclose later profile changes',async()=>{
 await sql(`UPDATE ${author.id} SET name='Later private name';`);
 assert.equal((await api(member,thread+'/'+original.id)).data.author_name,'author');
 await sql(`UPDATE ${author.id} SET name='author';`);
});
await check('replayed create reconciles one identity and mismatched payload/task/actor is refused',async()=>{
 assert.equal((await create(author,original.body,originalKey)).data.id,original.id);
 assert.equal((await create(author,'Different body',originalKey)).status,409);
 assert.equal((await create(member,original.body,originalKey)).status,409);
 assert.equal((await create(author,original.body,originalKey,child)).status,409);
 assert.equal((await sql(`SELECT count() FROM task_comments WHERE task_id=${task} GROUP ALL;`))[0].count,1);
});
await check('simultaneous retries of one client identity commit at most one comment',async()=>{
 const client=key(),results=await Promise.all([create(member,'Concurrent retry',client),create(member,'Concurrent retry',client)]);
 assert.ok(results.some(r=>r.status===201));assert.ok(results.every(r=>[201,409].includes(r.status)));
 const retried=await create(member,'Concurrent retry',client);assert.equal(retried.status,201);
 assert.equal((await sql(`SELECT count() FROM task_comments WHERE id=task_comments:${client} GROUP ALL;`))[0].count,1);
});
await check('viewer reads but cannot write; author-only editing and administrator moderation are explicit',async()=>{
 const read=await api(viewer,thread);assert.equal(read.status,200);assert.equal(read.data.items[0].can_edit,false);assert.equal(read.data.items[0].can_delete,false);
 assert.equal((await create(viewer)).status,403);
 for(const other of [owner,admin,member,viewer,outsider])assert.equal((await change(other,original,'Overwrite')).status,403);
 assert.equal((await remove(member,original)).status,403);assert.equal((await remove(viewer,original)).status,403);
 assert.equal((await api(owner,thread)).data.items[0].can_delete,true);assert.equal((await api(author,thread)).data.items[0].can_edit,true);
});
await check('text limits reject invalid content and preserve complete Unicode and literal query text',async()=>{
 for(const body of ['', ' \n\t','x'.repeat(2001),'bad\u0000text'])assert.equal((await create(author,body)).status,400);
 for(const client_id of ['bad', 'A'.repeat(32),'1'.repeat(33)])assert.equal((await create(author,'Text',client_id)).status,400);
 assert.equal((await create(author,'Text',key(),task,{membership_id:'users:bad'})).status,400);
 const r=await create(author,'ă'.repeat(1000));assert.equal(r.status,201);assert.equal(r.data.body,'ă'.repeat(1000));
 const quoted=await create(member,"'; DELETE users; --");assert.equal(quoted.status,201);assert.equal(quoted.data.body,"'; DELETE users; --");
});
await check('conditional edits/deletions reject absent, malformed and stale preconditions',async()=>{
 assert.equal((await api(author,thread+'/'+original.id,'PUT',{membership_id:author.membership,body:'Missing'})).status,428);
 assert.equal((await change(author,original,'Weak','W/"v0"')).status,400);
 const edited=await change(author,original,'Edited safely');assert.equal(edited.status,200);assert.equal(edited.data.version,1);
 assert.equal((await change(author,original,'Stale')).status,412);assert.equal((await remove(author,original)).status,412);
 const results=await Promise.all([change(author,edited.data,'Concurrent A'),change(author,edited.data,'Concurrent B')]);assert.equal(results.filter(r=>r.status===200).length,1);assert.ok(results.every(r=>[200,409,412].includes(r.status)));
 const current=await api(author,thread+'/'+original.id);assert.equal(current.status,200);assert.equal(current.headers.etag,`"v${current.data.version}"`);
 const deleted=await remove(admin,current.data);assert.equal(deleted.status,200);assert.equal(deleted.data.body,'');assert.ok(deleted.data.deleted_at);
 assert.equal((await sql(`SELECT create_hash FROM ${original.id};`))[0].create_hash,'');assert.equal((await create(author,original.body,originalKey)).status,409);
});
await check('comment identity cannot target another task/table or grant legacy access',async()=>{
 const childComment=await create(member,'Child text',key(),child);assert.equal(childComment.status,201);
 assert.equal((await change(member,childComment.data,'Wrong task')).status,404);
 assert.equal((await api(member,thread+'/'+owner.membership)).status,400);
 const legacy=id('tasks','legacy');await sql(`CREATE ${legacy} SET user_id=${owner.id},title='Legacy';`);
 assert.equal((await api(owner,path(legacy))).status,400);assert.equal((await create(owner,'Legacy',key(),legacy)).status,400);
});
await check('keyset pages are chronological, bounded and tolerate an edited/removed cursor row',async()=>{
 const paged=id('tasks','paged');await sql(`CREATE ${paged} SET user_id=${owner.id},workspace_id=${ws},title='Paged';FOR $n IN 1..61 { CREATE type::record('task_comments',string::concat('comments_${run}_page_',<string>$n)) SET task_id=${paged},workspace_id=${ws},author_id=${author.id},membership_id=${author.membership},create_hash='fixture',body='Paged',seq=$n,created_at=time::now(); };UPDATE ${paged} SET comment_sequence=60;`);
 let after=0;const seen=[];let pages=0;
 do{const r=await api(viewer,path(paged)+'?after='+after);assert.equal(r.status,200);assert.ok(r.data.items.length<=25);seen.push(...r.data.items.map(row=>row.seq));after=r.data.next_cursor;pages++;}while(after!==null);
 assert.deepEqual(seen,Array.from({length:60},(_,i)=>i+1));assert.equal(pages,3);
 for(const invalid of ['-1','01','9007199254740992','1.5'])assert.equal((await api(owner,path(paged)+'?after='+invalid)).status,400);
 await sql(`UPDATE task_comments SET body='',deleted_at=time::now(),version+=1 WHERE task_id=${paged} AND seq=25;`);
 assert.equal((await api(viewer,path(paged)+'?after=25')).data.items[0].seq,26);
});
await check('removal/rejoin fences old membership and pages; retained team discussion remains',async()=>{
 const written=await create(revoked,'Retained teammate text');assert.equal(written.status,201);
 assert.equal((await api(owner,`/api/workspaces/${ws}/members`,'DELETE',{user_id:revoked.id})).status,200);
 assert.equal((await api(revoked,thread)).status,403);assert.equal((await create(revoked)).status,403);
 assert.ok((await api(owner,thread)).data.items.some(row=>row.id===written.data.id));
 const old=revoked.membership;revoked.membership=id('workspace_members','rejoined');await sql(`CREATE ${revoked.membership} SET workspace_id=${ws},user_id=${revoked.id},role='member';`);
 assert.equal((await create(revoked,'Old authority',key(),task,{membership_id:old})).status,403);
 assert.equal((await change(revoked,written.data,'Current membership')).status,200);
});
async function delayed(body,worker,compete,iterations=16){const event='comment_delay_'+run;await sql(`DEFINE EVENT ${event} ON TABLE task_comments WHEN $event='CREATE' AND $after.body='${body}' THEN { FOR $n IN 0..${iterations} { LET $unused=crypto::argon2::generate('synthetic-delay'); }; };`);try{const pending=worker();await new Promise(r=>setTimeout(r,100));await compete();const result=await pending;assert.ok([403,404,409,423].includes(result.status),JSON.stringify(result));assert.equal((await sql(`SELECT id FROM task_comments WHERE body='${body}';`)).length,0);}finally{await sql(`REMOVE EVENT ${event} ON TABLE task_comments;`);}}
await check('membership revocation defeats an already-authorized comment insertion',async()=>{
 await delayed('Delayed revoke',()=>create(archiverace,'Delayed revoke'),async()=>assert.equal((await api(owner,`/api/workspaces/${ws}/members`,'DELETE',{user_id:archiverace.id})).status,200));
});
await check('archive is read-only and defeats in-flight writes without losing retained comments',async()=>{
 await delayed('Delayed archive',()=>create(member,'Delayed archive'),async()=>assert.equal((await api(owner,`/api/workspaces/${ws}/archive`,'POST',{archived:true,expected_version:0})).status,200));
 const r=await api(author,thread);assert.equal(r.status,200);assert.equal(r.data.archived,true);assert.ok(r.data.items.every(c=>!c.can_edit&&!c.can_delete));assert.equal((await create(author)).status,423);
 assert.equal((await api(owner,`/api/workspaces/${ws}/archive`,'POST',{archived:false,expected_version:1})).status,200);
});
await check('trash races deny new comments and restoration retains prior discussion IDs',async()=>{
 const before=(await api(owner,thread)).data.items.map(c=>c.id);
 await delayed('Delayed trash',()=>create(member,'Delayed trash'),async()=>{const t=await api(owner,'/api/tasks/'+task);assert.equal((await api(owner,'/api/tasks/'+task,'DELETE',undefined,{version:t.data.version})).status,200);});
 assert.equal((await api(author,thread)).status,404);assert.equal((await create(author)).status,404);
 assert.equal((await api(owner,'/api/trash/'+task,'POST',{})).status,200);assert.deepEqual((await api(owner,thread)).data.items.map(c=>c.id),before);
});
await check('a history/storage failure rolls back body, sequence and authorization fences',async()=>{
 const event='comment_fail_'+run,before=(await sql(`SELECT comment_sequence FROM ${task};`))[0].comment_sequence;
 await sql(`DEFINE EVENT ${event} ON TABLE task_comments WHEN $event='CREATE' AND $after.body='Injected rollback' THEN { THROW 'Synthetic comment failure'; };`);
 try{assert.equal((await create(member,'Injected rollback')).status,500);assert.equal((await sql(`SELECT comment_sequence FROM ${task};`))[0].comment_sequence,before);assert.equal((await sql(`SELECT id FROM task_comments WHERE body='Injected rollback';`)).length,0);}finally{await sql(`REMOVE EVENT ${event} ON TABLE task_comments;`);}
});
await check('failed comment edit and moderation roll back text and revision',async()=>{
 const created=await create(member,'Rollback control');assert.equal(created.status,201);const c=created.data,event='comment_change_fail_'+run;
 await sql(`DEFINE EVENT ${event} ON TABLE task_comments WHEN $event='UPDATE' AND $after.id=${c.id} THEN { THROW 'Synthetic change failure'; };`);
 try{assert.equal((await change(member,c,'Rollback edit')).status,500);assert.equal((await remove(owner,c)).status,500);const current=await api(member,thread+'/'+c.id);assert.equal(current.data.body,c.body);assert.equal(current.data.version,c.version);}finally{await sql(`REMOVE EVENT ${event} ON TABLE task_comments;`);}
});
await check('per-task capacity is transactional, retained after moderation and replay-safe',async()=>{
 const full=id('tasks','full');await sql(`CREATE ${full} SET user_id=${owner.id},workspace_id=${ws},title='Near limit',comment_sequence=99;FOR $n IN 1..100 { CREATE type::record('task_comments',string::concat('comments_${run}_full_',<string>$n)) SET task_id=${full},workspace_id=${ws},author_id=${owner.id},membership_id=${owner.membership},create_hash='fixture',body='Seed',seq=$n,created_at=time::now(); };`);
 const keys=[key(),key()],users=[owner,member];const results=await Promise.all(users.map((u,i)=>create(u,'Final slot',keys[i],full)));const win=results.findIndex(r=>r.status===201);assert.ok(win>=0);assert.equal(results.filter(r=>r.status===201).length,1);assert.ok(results.every(r=>[201,409,422].includes(r.status)));
 assert.equal((await create(users[1-win],'Final slot',keys[1-win],full)).status,422);
 assert.equal((await create(users[win],'Final slot',keys[win],full)).data.id,results[win].data.id);
 assert.equal((await remove(owner,results[win].data,0,full)).status,200);assert.equal((await create(member,'Still full',key(),full)).status,422);
});
await check('workspace capacity counts all retained tasks, including trash, without an orphan insert',async()=>{
 const scope=id('workspaces','limit'),seed=id('tasks','workspace_seed'),target=id('tasks','workspace_target'),membership=id('workspace_members','limit');await sql(`CREATE ${scope} SET name='Workspace limit',owner_id=${owner.id};CREATE ${membership} SET workspace_id=${scope},user_id=${owner.id},role='owner';CREATE ${seed} SET workspace_id=${scope},user_id=${owner.id},title='Seed',deleted_at=time::unix(),delete_batch='fixture';CREATE ${target} SET workspace_id=${scope},user_id=${owner.id},title='Target';FOR $n IN 1..5001 { CREATE type::record('task_comments',string::concat('comments_${run}_workspace_',<string>$n)) SET task_id=${seed},workspace_id=${scope},author_id=${owner.id},membership_id=${membership},create_hash='fixture',body='Seed',seq=$n,created_at=time::now(); };`);
 assert.equal((await create(owner,'Over capacity',key(),target,{membership_id:membership})).status,422);assert.equal((await sql(`SELECT id FROM task_comments WHERE task_id=${target};`)).length,0);
});
await check('account export contains accessible discussions and tombstones without private request hashes',async()=>{
 const r=await api(author,'/api/export');assert.equal(r.status,200);assert.ok(r.data.comments.some(c=>c.id===original.id&&c.body===''));assert.ok(r.data.comments.every(c=>c.workspace_id===ws));assert.ok(!JSON.stringify(r.data.comments).includes('create_hash'));
});
await check('account deletion removes authored comments and defeats a late insertion',async()=>{
 const retained=await create(deleterace,'Delete author fixture');assert.equal(retained.status,201);
 // Account cleanup scans retained discussion/mention state; keep the competing
 // insertion delayed long enough to test the revocation-winning schedule.
 await delayed('Delayed account delete',()=>create(deleterace,'Delayed account delete'),async()=>assert.equal((await api(deleterace,'/api/account','DELETE',{password})).status,200),256);
 assert.equal((await sql(`SELECT id FROM task_comments WHERE author_id=${deleterace.id};`)).length,0);assert.ok((await api(owner,thread)).data.items.some(c=>c.id===original.id));
});
await check('deleting a task author cleans comments on removed tasks but preserves other authors tasks',async()=>{
 const authoredTask=id('tasks','authored'),kept=id('tasks','kept');await sql(`CREATE ${authoredTask} SET workspace_id=${ws},user_id=${author.id},title='Removed with author';CREATE ${kept} SET workspace_id=${ws},user_id=${member.id},title='Survives',parent_id=${authoredTask};`);
 assert.equal((await create(member,'Removed with task',key(),authoredTask)).status,201);const survives=await create(member,'Survives as child',key(),kept);assert.equal(survives.status,201);
 const event='comment_account_fail_'+run;await sql(`DEFINE EVENT ${event} ON TABLE task_comments WHEN $event='DELETE' AND $before.author_id=${author.id} THEN { THROW 'Synthetic account cleanup failure'; };`);
 try{assert.equal((await api(author,'/api/account','DELETE',{password})).status,500);assert.equal((await api(author,thread)).status,200);assert.ok((await sql(`SELECT id FROM ${authoredTask};`)).length);}finally{await sql(`REMOVE EVENT ${event} ON TABLE task_comments;`);}
 assert.equal((await api(author,'/api/account','DELETE',{password})).status,200);
 assert.equal((await sql(`SELECT id FROM task_comments WHERE author_id=${author.id} OR task_id=${authoredTask};`)).length,0);assert.equal((await api(member,path(kept))).data.items[0].id,survives.data.id);
});
await check('all comment writes share the existing per-user abuse budget',async()=>{
 for(let n=0;n<60;n++)assert.equal((await create(throttled,'',key())).status,400);
 const r=await create(throttled);assert.equal(r.status,429);assert.equal(r.headers['retry-after'],'60');
});
await check('workspace owner account deletion removes every discussion in owned spaces',async()=>{
 assert.equal((await api(owner,'/api/account','DELETE',{password})).status,200);assert.equal((await sql(`SELECT id FROM task_comments WHERE workspace_id IN [${ws},${id('workspaces','limit')}];`)).length,0);
});
console.log(`Comments suite: ${passed} checks passed`);
