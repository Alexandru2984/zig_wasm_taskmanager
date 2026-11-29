import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {request} from 'node:http';
const base=new URL(process.env.BASE_URL),database=new URL(process.env.TEST_DB_URL);
for(const url of [base,database]){assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.ok(url.port&&!['9000','8010'].includes(url.port));}
const run=randomBytes(5).toString('hex'),id=(table,key)=>`${table}:templates_${run}_${key}`;
const hash=s=>createHash('sha256').update(s).digest('hex'),key=()=>randomBytes(16).toString('hex');
async function sql(query){const r=await fetch(new URL('/sql',database),{method:'POST',headers:{Authorization:'Basic '+Buffer.from('itroot:itpass').toString('base64'),Accept:'application/json','surreal-ns':'taskmanager_it','surreal-db':'main'},body:query});assert.equal(r.status,200);const rows=await r.json();for(const row of rows)assert.equal(row.status,'OK',row.result);return rows.at(-1).result;}
function api(user,path,method='GET',body,options={}){const payload=body===undefined?undefined:JSON.stringify(body);return new Promise((resolve,reject)=>{const req=request(new URL(path,base),{method,agent:false,localAddress:'127.0.0.23',timeout:30000,headers:{'Content-Type':'application/json',...(payload===undefined?{}:{'Content-Length':Buffer.byteLength(payload)}),...(user?{Cookie:`session_token=${user.token}`,...(options.csrf===false?{}:{'X-CSRF-Token':user.csrf})}:{}),...(options.version===undefined?{}:{'If-Match':typeof options.version==='string'?options.version:`"v${options.version}"`})}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',reject);res.on('end',()=>{try{resolve({status:res.statusCode,headers:res.headers,data:JSON.parse(Buffer.concat(chunks).toString())});}catch(e){reject(e);}});});req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('Isolated comment fixture timeout')));req.end(payload);});}
let passed=0;
async function check(name,fn){await fn();passed++;console.log('PASS '+name);}
const password='Aa1'+randomBytes(18).toString('base64url');
const signup=await api(null,'/api/auth/signup','POST',{name:'Comment credential fixture',email:`templateseed-${run}@example.invalid`,password});assert.equal(signup.status,201);
const storedHash=(await sql(`SELECT password_hash FROM ${signup.data.user.id};`))[0].password_hash;
const people={};
for(const name of ['owner','author','admin','member','viewer','outsider','revoked','archiverace','deleterace','throttled','r1','r2','r3','r4','r5','r6']){
 const user=people[name]={id:id('users',name),token:randomBytes(32).toString('hex'),csrf:randomBytes(32).toString('hex'),membership:id('workspace_members',name)};
 await sql(`CREATE ${user.id} SET name='${name}',email='template-${run}-${name}@example.invalid',password_hash='${storedHash}',email_verified=true;CREATE ${id('sessions',name)} SET user_id=${user.id},token='${hash(user.token)}',csrf_hash='${hash(user.csrf)}',expires_at=time::now()+1h;`);
}
const {owner,author,admin,member,viewer,outsider,revoked,archiverace,deleterace,throttled}=people;
const ws=id('workspaces','a'),foreign=id('workspaces','foreign'),task=id('tasks','main'),child=id('tasks','child');
await sql(`CREATE ${ws} SET name='Discussion fixture',owner_id=${owner.id};CREATE ${foreign} SET name='Foreign',owner_id=${outsider.id};CREATE ${task} SET user_id=${owner.id},workspace_id=${ws},title='Discuss';CREATE ${child} SET user_id=${member.id},workspace_id=${ws},title='Child discussion',parent_id=${task};`);
for(const [name,user] of Object.entries(people)){if(name==='outsider')continue;const role=['owner','admin','viewer'].includes(name)?name:'member';await sql(`CREATE ${user.membership} SET workspace_id=${ws},user_id=${user.id},role='${role}';`);}
await sql(`CREATE ${outsider.membership} SET workspace_id=${foreign},user_id=${outsider.id},role='owner';`);
const template=(extra={})=>({id:key(),name:'Weekly review',title:'Review work',notes:'Read\nDecide\tNext step',tags:['work','weekly'],priority:'normal',due_preset:'monday',...extra});
const get=u=>api(u,'/api/task-templates'),put=(u,items,version=0,extra={})=>api(u,'/api/task-templates','PUT',{items,...extra},{version});
const preference=(u,hidden,version=0)=>api(u,'/api/getting-started','PUT',{hidden},{version});
let saved,items;
await check('020 requires authentication, methods, exact ETags and CSRF',async()=>{
 assert.ok((await sql('SELECT version FROM schema_migrations;')).some(r=>r.version==='020_task_templates'));
 for(const p of ['/api/task-templates','/api/getting-started']){assert.equal((await api(null,p)).status,401);assert.equal((await api(owner,p,'POST',{})).status,405);assert.equal((await api(owner,p,'PUT',{})).status,428);}
 assert.equal((await api(owner,'/api/task-templates','PUT',{items:[]},{version:'W/"v0"'})).status,400);
 assert.equal((await api(owner,'/api/task-templates','PUT',{items:[]},{version:0,csrf:false})).status,403);
});
await check('GET defaults are bounded and do not mutate personal or user state',async()=>{
 const before=(await sql(`SELECT * FROM ${owner.id};`))[0];
 const r=await get(owner);assert.equal(r.status,200);assert.deepEqual(r.data,{version:0,items:[]});assert.equal(r.headers.etag,'"v0"');assert.equal(r.headers['cache-control'],'no-store');
 const p=await api(owner,'/api/getting-started');assert.deepEqual(p.data,{hidden:false,version:0});
 assert.deepEqual((await sql(`SELECT * FROM ${owner.id};`))[0],before);assert.equal((await sql(`SELECT id FROM personal_task_templates WHERE owner_id=${owner.id};`)).length,0);
});
await check('owner-scoped escaped values preserve literal Unicode and ignore forged metadata',async()=>{
 items=[template({name:"O'Brien <script>",title:'ă'.repeat(250),notes:"'; DELETE users; --\n<script>no HTML</script>"})];
 const r=await put(owner,items,0,{owner_id:outsider.id,workspace_id:foreign,version:999,token:'forged'});assert.equal(r.status,200);saved=r.data;assert.equal(saved.version,1);assert.deepEqual(saved.items,items);assert.equal(r.headers.etag,'"v1"');
 const rows=await sql(`SELECT owner_id FROM personal_task_templates WHERE owner_id=${owner.id};`);assert.equal(rows.length,1);assert.equal(rows[0].owner_id,owner.id);
 for(const field of ['owner_id','password_hash','token','workspace_id'])assert.ok(!Object.hasOwn(saved,field));
 assert.deepEqual((await get(outsider)).data,{version:0,items:[]});assert.deepEqual((await api(outsider,'/api/task-templates?owner_id='+owner.id)).data.items,[]);
});
await check('duplicate/stale revisions never duplicate or silently overwrite a collection',async()=>{
 assert.equal((await put(owner,items)).status,412);assert.equal((await put(owner,[],0)).status,412);
 assert.equal((await sql(`SELECT id FROM personal_task_templates WHERE owner_id=${owner.id};`)).length,1);
 const r=await put(owner,[template({name:'Edited'})],1);assert.equal(r.status,200);assert.equal(r.data.version,2);saved=r.data;items=saved.items;
 assert.equal((await put(owner,[],1)).status,412);assert.deepEqual((await get(owner)).data,saved);
});
await check('concurrent first writes have one winner and storage uniqueness',async()=>{
 const results=await Promise.all([put(member,[template({name:'A'})]),put(member,[template({name:'B'})])]);assert.equal(results.filter(r=>r.status===200).length,1);assert.ok(results.every(r=>[200,409,412].includes(r.status)));
 assert.equal((await sql(`SELECT id FROM personal_task_templates WHERE owner_id=${member.id};`)).length,1);assert.equal((await get(member)).data.version,1);
});
await check('IDs, text bytes, controls, enums and round-trippable unique tags are bounded',async()=>{
 const bad=[{id:'wrong'},{name:' '},{name:'\u00a0\ufeff'},{title:'\u2000'},{tags:['work\u00a0']},{name:'x'.repeat(81)},{title:''},{title:'x'.repeat(501)},{title:'bad\nTitle'},{notes:'x'.repeat(5001)},{notes:'\u0000'},{priority:'urgent'},{due_preset:'yesterday'},{tags:['a,b']},{tags:[' untrimmed']},{tags:['x','x']},{tags:['x'.repeat(33)]},{tags:Array(13).fill('x')}];
 for(const extra of bad)assert.equal((await put(admin,[template(extra)])).status,400);
 const dupe=template();assert.equal((await put(admin,[dupe,dupe])).status,400);assert.equal((await put(admin,Array.from({length:21},()=>template()))).status,400);
 assert.equal((await put(admin,[template({notes:'😀'.repeat(1250),tags:['ă'.repeat(16)]})])).status,200);
});
await check('serialized JSON budget counts escapes and rejects oversized requests atomically',async()=>{
 assert.equal((await put(viewer,Array.from({length:20},()=>template({notes:'\n'.repeat(1200)})))).status,400);
 assert.equal((await get(viewer)).data.version,0);
 const r=await put(viewer,Array.from({length:20},()=>template({notes:'small'})));assert.equal(r.status,200);assert.equal(r.data.items.length,20);
 const cleared=await put(viewer,[],1);assert.equal(cleared.status,200);assert.equal((await put(viewer,[template()],2)).status,200);
});
await check('getting-started preferences have independent revisions and no template side effects',async()=>{
 const p=await preference(owner,true);assert.equal(p.status,200);assert.deepEqual(p.data,{hidden:true,version:1});assert.equal(p.headers.etag,'"v1"');
 assert.equal((await preference(owner,false)).status,412);assert.equal((await preference(owner,false,1)).status,200);
 assert.deepEqual((await get(owner)).data,saved);assert.equal((await api(outsider,'/api/getting-started')).data.hidden,false);
 assert.equal((await api(owner,'/api/getting-started','PUT',{hidden:'true'},{version:2})).status,400);
});
await check('personal libraries remain editable in archived/viewer workspaces without creating tasks',async()=>{
 await sql(`UPDATE ${ws} SET archived=true;`);assert.equal((await put(viewer,[template({name:'Private viewer draft'})],3)).status,200);assert.equal((await preference(viewer,true)).status,200);
 assert.equal((await sql(`SELECT id FROM tasks WHERE workspace_id=${ws};`)).length,2);await sql(`UPDATE ${ws} SET archived=false;`);
});
await check('membership removal does not delete an account-wide personal library',async()=>{
 assert.equal((await put(revoked,[template()])).status,200);
 assert.equal((await api(owner,`/api/workspaces/${ws}/members`,'DELETE',{user_id:revoked.id})).status,200);
 assert.equal((await get(revoked)).data.items.length,1);assert.equal((await put(revoked,[],1)).status,200);
});
await check('storage failures roll back collection state and actor fences',async()=>{
 const event='template_fail_'+run;await sql(`DEFINE EVENT ${event} ON TABLE personal_task_templates WHEN $event='UPDATE' AND $after.owner_id=${member.id} THEN { THROW 'Synthetic template storage failure'; };`);
 const before=(await get(member)).data;
 try{assert.equal((await put(member,[],before.version)).status,500);assert.deepEqual((await get(member)).data,before);}finally{await sql(`REMOVE EVENT ${event} ON TABLE personal_task_templates;`);}
});
await check('export includes only personal templates and current getting-started preference',async()=>{
 const r=await api(owner,'/api/export');assert.equal(r.status,200);assert.deepEqual(r.data.task_templates,saved);assert.deepEqual(r.data.getting_started,{hidden:false,version:2});
 assert.equal((await api(outsider,'/api/export')).data.task_templates.items.length,0);
});
await check('failed account deletion preserves library and successful deletion removes it',async()=>{
 assert.equal((await put(deleterace,[template()])).status,200);const event='template_delete_fail_'+run;
 await sql(`DEFINE EVENT ${event} ON TABLE personal_task_templates WHEN $event='DELETE' AND $before.owner_id=${deleterace.id} THEN { THROW 'Synthetic template cleanup failure'; };`);
 try{assert.equal((await api(deleterace,'/api/account','DELETE',{password})).status,500);assert.equal((await get(deleterace)).data.items.length,1);}finally{await sql(`REMOVE EVENT ${event} ON TABLE personal_task_templates;`);}
 const results=await Promise.all([put(deleterace,[template()],1),api(deleterace,'/api/account','DELETE',{password})]);assert.ok([200,401,403,409].includes(results[0].status));assert.ok([200,409].includes(results[1].status));
 if(results[1].status===409)assert.equal((await api(deleterace,'/api/account','DELETE',{password})).status,200);
 assert.equal((await sql(`SELECT id FROM personal_task_templates WHERE owner_id=${deleterace.id};`)).length,0);assert.equal((await get(deleterace)).status,401);
});
await check('template writes share the existing per-user mutation abuse budget',async()=>{
 for(let n=0;n<60;n++)assert.equal((await put(throttled,[template({title:''})])).status,400);
 const r=await put(throttled,[]);assert.equal(r.status,429);assert.equal(r.headers['retry-after'],'60');
});
console.log(`Templates API suite: ${passed} checks passed`);
