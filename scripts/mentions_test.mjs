import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {request} from 'node:http';
const base=new URL(process.env.BASE_URL),database=new URL(process.env.TEST_DB_URL);
for(const url of [base,database]){assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.ok(url.port&&!['9000','8010'].includes(url.port));}
const run=randomBytes(5).toString('hex'),id=(table,key)=>`${table}:mentions_${run}_${key}`;
const hash=s=>createHash('sha256').update(s).digest('hex'),key=()=>randomBytes(16).toString('hex');
async function sql(query){const r=await fetch(new URL('/sql',database),{method:'POST',headers:{Authorization:'Basic '+Buffer.from('itroot:itpass').toString('base64'),Accept:'application/json','surreal-ns':'taskmanager_it','surreal-db':'main'},body:query});assert.equal(r.status,200);const rows=await r.json();for(const row of rows)assert.equal(row.status,'OK',row.result);return rows.at(-1).result;}
function api(user,path,method='GET',body,options={}){const payload=body===undefined?undefined:JSON.stringify(body);return new Promise((resolve,reject)=>{const req=request(new URL(path,base),{method,agent:false,localAddress:'127.0.0.21',timeout:30000,headers:{'Content-Type':'application/json',...(payload===undefined?{}:{'Content-Length':Buffer.byteLength(payload)}),...(user?{Cookie:`session_token=${user.token}`,...(options.csrf===false?{}:{'X-CSRF-Token':user.csrf})}:{}),...(options.version===undefined?{}:{'If-Match':typeof options.version==='string'?options.version:`"v${options.version}"`})}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',reject);res.on('end',()=>{try{resolve({status:res.statusCode,headers:res.headers,data:JSON.parse(Buffer.concat(chunks).toString())});}catch(e){reject(e);}});});req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('Isolated comment fixture timeout')));req.end(payload);});}
let passed=0;
async function check(name,fn){await fn();passed++;console.log('PASS '+name);}
const password='Aa1'+randomBytes(18).toString('base64url');
const signup=await api(null,'/api/auth/signup','POST',{name:'Comment credential fixture',email:`mentionseed-${run}@example.invalid`,password});assert.equal(signup.status,201);
const storedHash=(await sql(`SELECT password_hash FROM ${signup.data.user.id};`))[0].password_hash;
const people={};
for(const name of ['owner','author','admin','member','viewer','outsider','revoked','archiverace','deleterace','throttled','r1','r2','r3','r4','r5','r6']){
 const user=people[name]={id:id('users',name),token:randomBytes(32).toString('hex'),csrf:randomBytes(32).toString('hex'),membership:id('workspace_members',name)};
 await sql(`CREATE ${user.id} SET name='${name}',email='mention-${run}-${name}@example.invalid',password_hash='${storedHash}',email_verified=true;CREATE ${id('sessions',name)} SET user_id=${user.id},token='${hash(user.token)}',csrf_hash='${hash(user.csrf)}',expires_at=time::now()+1h;`);
}
const {owner,author,admin,member,viewer,outsider,revoked,archiverace,deleterace,throttled}=people;
const ws=id('workspaces','a'),foreign=id('workspaces','foreign'),task=id('tasks','main'),child=id('tasks','child');
await sql(`CREATE ${ws} SET name='Discussion fixture',owner_id=${owner.id};CREATE ${foreign} SET name='Foreign',owner_id=${outsider.id};CREATE ${task} SET user_id=${owner.id},workspace_id=${ws},title='Discuss';CREATE ${child} SET user_id=${member.id},workspace_id=${ws},title='Child discussion',parent_id=${task};`);
for(const [name,user] of Object.entries(people)){if(name==='outsider')continue;const role=['owner','admin','viewer'].includes(name)?name:'member';await sql(`CREATE ${user.membership} SET workspace_id=${ws},user_id=${user.id},role='${role}';`);}
await sql(`CREATE ${outsider.membership} SET workspace_id=${foreign},user_id=${outsider.id},role='owner';`);
const path=t=>`/api/tasks/${t}/comments`,thread=path(task);
const create=(u,body='Hello team',client=key(),t=task,extra={})=>api(u,path(t),'POST',{client_id:client,membership_id:u.membership,body,...extra});
const change=(u,c,body,version=c.version,t=task,mentions)=>api(u,path(t)+'/'+c.id,'PUT',{membership_id:u.membership,body,...(mentions===undefined?{}:{mentions})},{version});
const remove=(u,c,version=c.version,t=task)=>api(u,path(t)+'/'+c.id,'DELETE',{membership_id:u.membership},{version});
const inbox=u=>api(u,'/api/notifications');
const notif=(u,n,body,version=n.version)=>api(u,'/api/notifications/'+n.id,'PUT',body,{version});
const prefs=(u,mentions,version=0)=>api(u,'/api/notification-preferences','PUT',{mentions},{version});
let comment,alert;
await check('019 migration, authentication, CSRF, methods and exact preference preconditions',async()=>{
 assert.ok((await sql('SELECT version FROM schema_migrations;')).some(r=>r.version==='019_mentions_inbox'));
 for(const p of ['/api/notifications','/api/notifications/count','/api/notification-preferences'])assert.equal((await api(null,p)).status,401);
 assert.equal((await api(author,'/api/notifications','POST',{})).status,405);
 assert.equal((await api(author,'/api/notification-preferences')).headers.etag,'"v0"');
 assert.equal((await api(author,'/api/notification-preferences','PUT',{mentions:false})).status,428);
 assert.equal((await prefs(author,false,'W/"v0"')).status,400);
 assert.equal((await api(author,'/api/notification-preferences','PUT',{mentions:false},{version:0,csrf:false})).status,403);
});
await check('typed unique current recipients only, no self/foreign fanout or forged labels',async()=>{
 for(const mentions of [[author.id],[outsider.id],['tasks:wrong'],[viewer.id,viewer.id],['users:missing'],Object.values(people).slice(-6).map(u=>u.id)])assert.ok([400,422].includes((await create(author,'Invalid',key(),task,{mentions})).status));
 assert.equal((await sql(`SELECT id FROM mention_notifications WHERE workspace_id=${ws};`)).length,0);
 const r=await create(author,'A <script>mention</script>',key(),task,{mentions:[viewer.id,member.id],author_name:'Forged'});assert.equal(r.status,201);comment=r.data;
 assert.deepEqual(comment.mentions.map(m=>m.user_id).sort(),[viewer.id,member.id].sort());assert.equal(comment.mentions[0].name,'member');assert.equal(comment.mention_slots,2);
 const list=await inbox(viewer);assert.equal(list.status,200);assert.equal(list.headers['cache-control'],'no-store');assert.equal(list.data.unread,1);alert=list.data.items[0];
 assert.equal(alert.task_title,'Discuss');assert.equal(alert.author_name,'author');assert.equal(alert.comment_id,comment.id);
 for(const f of ['body','email','recipient_id','recipient_membership_id','create_hash','token','password_hash'])assert.ok(!Object.hasOwn(alert,f));
 assert.equal((await inbox(outsider)).data.total,0);assert.equal((await inbox(author)).data.total,0);
});
await check('canonical create replay does not duplicate, reorder recipients or regenerate alerts',async()=>{
 const k=key(),r=await create(member,'Replay',k,task,{mentions:[viewer.id,owner.id]});assert.equal(r.status,201);
 assert.equal((await create(member,'Replay',k,task,{mentions:[owner.id,viewer.id]})).data.id,r.data.id);
 assert.equal((await create(member,'Replay',k,task,{mentions:[viewer.id]})).status,409);
 assert.equal((await sql(`SELECT id FROM mention_notifications WHERE comment_id=${r.data.id};`)).length,2);
});
await check('strong revisions isolate read state, ownership and dismissed rows',async()=>{
 assert.equal((await notif(outsider,alert,{read:true})).status,404);
 assert.equal((await api(viewer,'/api/notifications/'+alert.id,'PUT',{read:true})).status,428);
 const read=await notif(viewer,alert,{read:true});assert.equal(read.status,200);assert.equal(read.data.read,true);assert.equal(read.data.version,1);
 assert.equal((await notif(viewer,alert,{read:false})).status,412);
 const unread=await notif(viewer,read.data,{read:false});assert.equal(unread.status,200);
 const dismissed=await notif(viewer,unread.data,{dismissed:true});assert.equal(dismissed.status,200);
 assert.ok(!(await inbox(viewer)).data.items.some(n=>n.id===alert.id));assert.equal((await notif(viewer,dismissed.data,{dismissed:false})).status,404);
});
await check('body-only legacy edits preserve recipients, removing/readding never re-pings',async()=>{
 let r=await change(author,comment,'Edited');assert.equal(r.status,200);assert.equal(r.data.mentions.length,2);
 r=await change(author,r.data,'Withdraw',r.data.version,task,[]);assert.equal(r.status,200);
 assert.equal((await sql(`SELECT id FROM mention_notifications WHERE comment_id=${comment.id};`)).length,0);
 r=await change(author,r.data,'Readd',r.data.version,task,[member.id]);assert.equal(r.status,200);assert.equal(r.data.mention_slots,2);
 assert.equal((await sql(`SELECT id FROM mention_notifications WHERE comment_id=${comment.id};`)).length,0);comment=r.data;
});
await check('five lifetime slots survive removal and prevent edit fanout abuse',async()=>{
 const ids=['r1','r2','r3','r4','r5'].map(n=>people[n].id);
 let r=await create(admin,'Bounded',key(),task,{mentions:ids});assert.equal(r.status,201);
 r=await change(admin,r.data,'Clear',r.data.version,task,[]);assert.equal(r.status,200);
 assert.equal((await change(admin,r.data,'Sixth',r.data.version,task,[people.r6.id])).status,422);
 assert.equal((await inbox(people.r6)).data.total,0);
});
await check('preference opt-out is versioned, future-only and cannot retroactively re-ping',async()=>{
 const p=await prefs(people.r6,false);assert.equal(p.status,200);assert.equal(p.data.version,1);assert.equal((await prefs(people.r6,true)).status,412);
 let r=await create(admin,'Silent',key(),task,{mentions:[people.r6.id]});assert.equal(r.status,201);assert.equal((await inbox(people.r6)).data.total,0);
 assert.equal((await prefs(people.r6,true,1)).status,200);
 r=await change(admin,r.data,'Still silent',r.data.version,task,[people.r6.id]);assert.equal(r.status,200);assert.equal((await inbox(people.r6)).data.total,0);
 assert.equal((await create(admin,'New mention',key(),task,{mentions:[people.r6.id]})).status,201);assert.equal((await inbox(people.r6)).data.unread,1);
});
await check('read-all respects the captured sequence and later mentions remain unread',async()=>{
 const before=(await inbox(people.r6)).data;
 const later=await create(admin,'Later mention',key(),task,{mentions:[people.r6.id]});assert.equal(later.status,201);
 assert.equal((await api(people.r6,'/api/notifications/read-all','POST',{through_seq:before.through_seq})).status,200);
 const current=(await inbox(people.r6)).data;assert.equal(current.unread,1);assert.equal(current.items.find(n=>n.comment_id===later.data.id).read,false);
 assert.equal((await api(people.r6,'/api/notifications/read-all','POST',{through_seq:-1})).status,400);
});
await check('trash hides all payloads and updates, restore preserves inbox read state',async()=>{
 const row=(await inbox(people.r6)).data.items[0];
 await sql(`UPDATE ${task} SET deleted_at=time::unix(),delete_batch='fixture';`);
 assert.equal((await inbox(people.r6)).data.total,0);assert.equal((await notif(people.r6,row,{read:true})).status,404);
 await sql(`UPDATE ${task} UNSET deleted_at,delete_batch;`);assert.equal((await inbox(people.r6)).data.total,2);
});
await check('archived workspaces retain read access and block new mention delivery',async()=>{
 await sql(`UPDATE ${ws} SET archived=true;`);assert.equal((await inbox(people.r6)).data.total,2);
 assert.equal((await create(admin,'Archive',key(),task,{mentions:[people.r6.id]})).status,423);
 await sql(`UPDATE ${ws} SET archived=false;`);
});
await check('member removal strips mentions, bumps revisions and rejoin never revives alerts',async()=>{
 const r=await create(author,'Revocation',key(),task,{mentions:[revoked.id]});assert.equal(r.status,201);
 assert.equal((await api(owner,`/api/workspaces/${ws}/members`,'DELETE',{user_id:revoked.id})).status,200);
 assert.equal((await inbox(revoked)).data.total,0);assert.equal((await sql(`SELECT id FROM mention_notifications WHERE recipient_id=${revoked.id};`)).length,0);
 const current=await api(author,thread+'/'+r.data.id);assert.equal(current.data.mentions.length,0);assert.equal(current.data.version,1);
 assert.equal((await change(author,r.data,'Stale',0,task,[revoked.id])).status,412);
 revoked.membership=id('workspace_members','rejoined');await sql(`CREATE ${revoked.membership} SET workspace_id=${ws},user_id=${revoked.id},role='member';`);
 assert.equal((await inbox(revoked)).data.total,0);
 const readd=await change(author,current.data,'No replay',1,task,[revoked.id]);assert.equal(readd.status,200);assert.equal((await inbox(revoked)).data.total,0);
});
await check('defense in depth rejects mismatched membership/task/comment references',async()=>{
 const fake=id('mention_notifications','forged');await sql(`CREATE ${fake} SET recipient_id=${viewer.id},recipient_membership_id=${outsider.membership},workspace_id=${ws},task_id=${task},comment_id=${comment.id},seq=9999,created_at=time::now();`);
 assert.ok(!(await inbox(viewer)).data.items.some(n=>n.id===fake));assert.equal((await notif(viewer,{id:fake,version:0},{read:true})).status,404);await sql(`DELETE ${fake};`);
});
await check('comment deletion cancels alerts and clears mention snapshots/history',async()=>{
 const r=await create(author,'Remove me',key(),task,{mentions:[people.r6.id]});assert.equal(r.status,201);
 assert.equal((await remove(admin,r.data)).status,200);assert.equal((await sql(`SELECT id FROM mention_notifications WHERE comment_id=${r.data.id};`)).length,0);
 const row=(await sql(`SELECT mentions,mention_history FROM ${r.data.id};`))[0];assert.deepEqual(row.mentions,[]);assert.deepEqual(row.mention_history,[]);
});
await check('bounded keysets, canonical cursors and transactional retention of 500 rows',async()=>{
 const u=people.r5,seed=id('tasks','retention');
 await sql(`DELETE mention_notifications WHERE recipient_id=${u.id};UPDATE ${u.id} SET notification_sequence=500; CREATE ${seed} SET user_id=${owner.id},workspace_id=${ws},title='Retained';FOR $n IN 1..501 { LET $c=type::record('task_comments',string::concat('mentions_${run}_cap_',<string>$n)); CREATE $c SET task_id=${seed},workspace_id=${ws},author_id=${author.id},membership_id=${author.membership},create_hash='fixture',body='Retention',seq=$n,created_at=time::now(),mentions=[{user_id:${u.id},name:'r5'}],mention_history=[${u.id}],mention_slots=1;CREATE mention_notifications SET recipient_id=${u.id},recipient_membership_id=${u.membership},workspace_id=${ws},task_id=${seed},comment_id=$c,seq=$n,created_at=time::now(); };`);
 assert.equal((await create(author,'Prune oldest',key(),task,{mentions:[u.id]})).status,201);
 const rows=await sql(`SELECT seq FROM mention_notifications WHERE recipient_id=${u.id} ORDER BY seq;`);assert.equal(rows.length,500);assert.equal(rows[0].seq,2);
 const first=(await inbox(u)).data;assert.equal(first.total,500);assert.equal(first.items.length,25);assert.equal(first.items[0].seq,501);
 const next=await api(u,'/api/notifications?before='+first.next_cursor);assert.equal(next.status,200);assert.ok(next.data.items.every(n=>n.seq<first.next_cursor));
 for(const cursor of ['01','-1','1.5','9007199254740992'])assert.equal((await api(u,'/api/notifications?before='+cursor)).status,400);
});
await check('concurrent idempotent creates produce at most one recipient alert',async()=>{
 const k=key(),body={mentions:[people.r4.id]};const results=await Promise.all([create(member,'Concurrent',k,task,body),create(member,'Concurrent',k,task,body)]);assert.ok(results.some(r=>r.status===201));assert.ok(results.every(r=>[201,409].includes(r.status)));
 assert.equal((await create(member,'Concurrent',k,task,body)).status,201);assert.equal((await sql(`SELECT id FROM mention_notifications WHERE comment_id=task_comments:${k};`)).length,1);
});
await check('notification storage failure rolls back the comment and all recipient delivery',async()=>{
 const k=key(),event='mention_fail_'+run;await sql(`DEFINE EVENT ${event} ON TABLE mention_notifications WHEN $event='CREATE' AND $after.recipient_id=${people.r3.id} THEN { THROW 'Synthetic notification failure'; };`);
 try{assert.equal((await create(member,'Rollback',k,task,{mentions:[people.r2.id,people.r3.id]})).status,500);assert.equal((await sql(`SELECT id FROM task_comments:${k};`)).length,0);assert.equal((await sql(`SELECT id FROM mention_notifications WHERE comment_id=task_comments:${k};`)).length,0);}finally{await sql(`REMOVE EVENT ${event} ON TABLE mention_notifications;`);}
});
await check('preference and delivery races serialize and later disabled mentions stay silent',async()=>{
 const u=people.r2,before=(await inbox(u)).data.total;
 const results=await Promise.all([prefs(u,false),create(member,'Preference race',key(),task,{mentions:[u.id]})]);
 assert.ok([200,409].includes(results[0].status));assert.ok([201,409].includes(results[1].status));
 if(results[0].status===409){const current=await api(u,'/api/notification-preferences');assert.equal((await prefs(u,false,current.data.version)).status,200);}
 const count=(await inbox(u)).data.total;assert.ok(count<=before+1);
 assert.equal((await create(member,'After opt-out',key(),task,{mentions:[u.id]})).status,201);assert.equal((await inbox(u)).data.total,count);
});
await check('recipient removal races cannot leave an alert or stale selected mention',async()=>{
 const k=key(),results=await Promise.all([create(member,'Removal race',k,task,{mentions:[archiverace.id]}),api(owner,`/api/workspaces/${ws}/members`,'DELETE',{user_id:archiverace.id})]);
 assert.ok([201,400,409].includes(results[0].status));assert.ok([200,409].includes(results[1].status));
 if(results[1].status===409)assert.equal((await api(owner,`/api/workspaces/${ws}/members`,'DELETE',{user_id:archiverace.id})).status,200);
 assert.equal((await inbox(archiverace)).data.total,0);assert.equal((await sql(`SELECT id FROM mention_notifications WHERE recipient_id=${archiverace.id};`)).length,0);
 const rows=await sql(`SELECT mentions FROM task_comments:${k};`);assert.ok(!rows.length||rows[0].mentions.length===0);
});
await check('recipient deletion races clean references and block subsequent mentions',async()=>{
 const results=await Promise.all([create(member,'Recipient deletion race',key(),task,{mentions:[deleterace.id]}),api(deleterace,'/api/account','DELETE',{password})]);
 assert.ok([201,400,409].includes(results[0].status));assert.ok([200,409].includes(results[1].status));
 if(results[1].status===409)assert.equal((await api(deleterace,'/api/account','DELETE',{password})).status,200);
 assert.equal((await sql(`SELECT id FROM mention_notifications WHERE recipient_id=${deleterace.id};`)).length,0);
 assert.equal((await sql(`SELECT id FROM task_comments WHERE ${deleterace.id} IN mentions.user_id OR ${deleterace.id} IN mention_history;`)).length,0);
 assert.equal((await create(member,'Deleted recipient',key(),task,{mentions:[deleterace.id]})).status,400);
});
await check('account export contains only accessible inbox payloads and current preferences',async()=>{
 const r=await api(people.r6,'/api/export');assert.equal(r.status,200);assert.equal(r.data.notification_preferences.mentions,true);assert.equal(r.data.notifications.length,2);
 assert.ok(r.data.notifications.every(n=>n.workspace_id===ws));assert.ok(r.data.notifications.every(n=>typeof n.dismissed==='boolean'&&!Object.hasOwn(n,'task_title')&&!Object.hasOwn(n,'author_name')));assert.ok(!JSON.stringify(r.data.notifications).includes('recipient_membership_id'));
});
await check('recipient account deletion removes alerts and mention references without releasing slots',async()=>{
 const r=await create(member,'Former recipient',key(),task,{mentions:[people.r1.id]});assert.equal(r.status,201);
 assert.equal((await api(people.r1,'/api/account','DELETE',{password})).status,200);
 assert.equal((await sql(`SELECT id FROM mention_notifications WHERE recipient_id=${people.r1.id};`)).length,0);
 const row=(await sql(`SELECT mentions,mention_history,mention_slots,version FROM ${r.data.id};`))[0];assert.deepEqual(row.mentions,[]);assert.deepEqual(row.mention_history,[]);assert.equal(row.mention_slots,1);assert.equal(row.version,1);
});
await check('deleting comment/task author and workspace owner leaves no notification orphans',async()=>{
 const r=await create(author,'Removed with author',key(),task,{mentions:[people.r6.id]});assert.equal(r.status,201);
 assert.equal((await api(author,'/api/account','DELETE',{password})).status,200);assert.equal((await sql(`SELECT id FROM mention_notifications WHERE comment_id=${r.data.id};`)).length,0);
 assert.equal((await api(owner,'/api/account','DELETE',{password})).status,200);assert.equal((await sql(`SELECT id FROM mention_notifications WHERE workspace_id=${ws};`)).length,0);
});
console.log(`Mentions suite: ${passed} checks passed`);
