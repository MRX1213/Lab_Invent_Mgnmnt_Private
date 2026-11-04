import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

const PASSWORD = 'Correct horse battery 42!';

test('session mutations enforce CSRF and exact same origin; logout revokes token',async t=>{
  const {call,login,base}=await fixture(t);
  const s=await login();
  assert.equal((await call('/api/auth/logout',{method:'POST',cookie:s.cookie})).status,403);
  assert.equal((await call('/api/auth/logout',{method:'POST',...s,origin:'https://evil.example'})).status,403);
  assert.equal((await call('/api/auth/login',{method:'POST',origin:'https://evil.example',body:{email:'admin@example.test',password:PASSWORD}})).status,403);
  const r=await call('/api/auth/logout',{method:'POST',...s,origin:base});
  assert.equal(r.status,200);
  assert.match(r.headers.get('set-cookie'),/Max-Age=0/);
  assert.equal((await call('/api/auth/me',s)).status,401);
  assert.equal((await call('/api/auth/password-reset',{method:'POST',body:{email:'a@b.test'}})).status,503);
});

test('login throttles repeated bad credentials and secure cookies are optional',async t=>{
  const {call}=await fixture(t,{secureCookies:true});
  for(let i=0;i<10;i++)assert.equal((await call('/api/auth/login',{method:'POST',body:{email:'none@example.test',password:'bad'}})).status,401);
  assert.equal((await call('/api/auth/login',{method:'POST',body:{email:'none@example.test',password:'bad'}})).status,429);
  const r=await call('/api/auth/login',{method:'POST',body:{email:'admin@example.test',password:PASSWORD}});
  assert.match(r.headers.get('set-cookie'),/; Secure/);
});
test('admin manages accounts without leaking secrets, preserves last admin and revokes blocked sessions',async t=>{
  const {call,login}=await fixture(t);const admin=await login();
  const payload={firstName:'Sam',lastName:'Student',email:'sam@example.test',phone:'123',role:'Student Worker',password:PASSWORD,active:true};
  const created=await call('/api/users',{method:'POST',...admin,body:payload});
  assert.equal(created.status,201);assert.equal(created.data.passwordHash,undefined);
  const id=created.data.id;const student=await login(payload.email);
  assert.equal((await call('/api/users',student)).status,403);
  assert.equal((await call('/api/users',{method:'POST',...student,body:payload})).status,403);
  assert.equal((await call('/api/bootstrap',student)).data.users,undefined);
  assert.equal((await call('/api/users',{method:'POST',...admin,body:payload})).status,409);
  assert.equal((await call('/api/users',{method:'POST',...admin,body:{...payload,email:'short@example.test',password:'short'}})).status,400);
  assert.equal((await call(`/api/users/${admin.user.id}`,{method:'DELETE',...admin})).status,409);
  assert.equal((await call(`/api/users/${admin.user.id}`,{method:'PUT',...admin,body:{role:'Student Worker'}})).status,409);
  assert.equal((await call(`/api/users/${admin.user.id}`,{method:'PUT',...admin,body:{active:false}})).status,409);
  assert.equal((await call(`/api/users/${id}`,{method:'PUT',...admin,body:{active:false}})).status,200);
  assert.equal((await call('/api/auth/me',student)).status,401);
  assert.equal((await call('/api/auth/login',{method:'POST',body:{email:payload.email,password:PASSWORD}})).status,401);
  assert.equal((await call(`/api/users/${id}`,{method:'PUT',...admin,body:{active:true,role:'Full-time Lab Worker',password:'New secure password 123!'}})).status,200);
  const staff=await login(payload.email,'New secure password 123!');assert.equal(staff.user.role,'Full-time Lab Worker');
  assert.equal((await call(`/api/users/${id}`,{method:'DELETE',...admin})).status,200);
  assert.equal((await call('/api/auth/me',staff)).status,401);
  const users=await call('/api/users',admin);assert.equal(users.data.find(x=>x.id===id).active,false);
  assert.equal(JSON.stringify(users.data).includes('password'),false);
});

test('profile cannot escalate role and password change revokes every session',async t=>{
  const {call,login}=await fixture(t);const a=await login();const b=await login();
  const p=await call('/api/profile',{method:'PUT',...a,body:{firstName:'Ada',lastName:'Lovelace',email:'ada@example.test',phone:'555'}});
  assert.equal(p.status,200);assert.equal(p.data.firstName,'Ada');
  assert.equal((await call('/api/profile',{method:'PUT',...a,body:{role:'Student Worker'}})).status,400);
  assert.equal((await call('/api/profile/password',{method:'POST',...a,body:{currentPassword:'wrong',newPassword:'Different password 123!'}})).status,400);
  assert.equal((await call('/api/profile/password',{method:'POST',...a,body:{currentPassword:PASSWORD,newPassword:'Different password 123!'}})).status,200);
  assert.equal((await call('/api/auth/me',a)).status,401);assert.equal((await call('/api/auth/me',b)).status,401);
  await login('ada@example.test','Different password 123!');
});

test('locations and hierarchical groups support CRUD but reject cycles and occupied deletion',async t=>{
  const {call,login}=await fixture(t);const s=await login();
  const loc=await call('/api/locations',{method:'POST',...s,body:{name:'Bench',spaceId:1}});assert.equal(loc.status,201);
  const parent=await call('/api/groups',{method:'POST',...s,body:{name:'Tools',parentId:null}});assert.equal(parent.status,201);
  const child=await call('/api/groups',{method:'POST',...s,body:{name:'Small tools',parentId:parent.data.id}});assert.equal(child.status,201);
  assert.equal((await call(`/api/groups/${parent.data.id}`,{method:'PUT',...s,body:{parentId:child.data.id}})).status,409);
  assert.equal((await call(`/api/groups/${child.data.id}`,{method:'PUT',...s,body:{parentId:child.data.id}})).status,409);
  assert.equal((await call(`/api/groups/${parent.data.id}`,{method:'DELETE',...s})).status,409);
  assert.equal((await call(`/api/groups/${child.data.id}`,{method:'PUT',...s,body:{name:'Hand tools'}})).data.name,'Hand tools');
  assert.equal((await call(`/api/locations/${loc.data.id}`,{method:'PUT',...s,body:{name:'Workbench',spaceId:2}})).data.spaceId,2);
  assert.equal((await call('/api/locations',{method:'POST',...s,body:{name:'Bad',spaceId:9999}})).status,409);
  assert.equal((await call(`/api/groups/${child.data.id}`,{method:'DELETE',...s})).status,200);
  assert.equal((await call(`/api/groups/${parent.data.id}`,{method:'DELETE',...s})).status,200);
  assert.equal((await call(`/api/locations/${loc.data.id}`,{method:'DELETE',...s})).status,200);
});

const itemPayload={name:'Test drill',groupId:2,locationId:1,qty:5,reorderLevel:3,notes:'A real test fixture',trackingType:'Unit',status:'Available',assetTag:'DRILL-1'};
test('inventory mutations are versioned, atomic, audited and reject invalid quantities',async t=>{
  const {call,login}=await fixture(t);const s=await login();
  const created=await call('/api/items',{method:'POST',...s,body:itemPayload});assert.equal(created.status,201);const item=created.data;assert.equal(item.version,1);
  assert.equal((await call(`/api/groups/${item.groupId}`,{method:'DELETE',...s})).status,409);
  assert.equal((await call(`/api/locations/${item.locationId}`,{method:'DELETE',...s})).status,409);
  assert.equal((await call(`/api/items/${item.id}`,{method:'PUT',...s,body:{name:'Edited'}})).status,400);
  const changed=await call(`/api/items/${item.id}`,{method:'PUT',...s,body:{name:'Edited',locationId:2,status:'Broken',version:1}});assert.equal(changed.status,200);assert.equal(changed.data.version,2);
  assert.equal((await call(`/api/items/${item.id}`,{method:'PUT',...s,body:{name:'Stale',version:1}})).status,409);
  for(const delta of ['2',1.5,null,1e30,-6])assert.equal((await call(`/api/items/${item.id}/quantity`,{method:'POST',...s,body:{delta,version:2}})).status,400);
  const results=await Promise.all([1,2].map(()=>call(`/api/items/${item.id}/quantity`,{method:'POST',...s,body:{delta:-4,version:2,notes:'Consumed'}})));
  assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);
  let b=(await call('/api/bootstrap',s)).data;assert.equal(b.items[0].qty,1);assert.equal(b.dashboard.lowStock,1);assert.equal(b.logs.length,3);assert.equal(b.logs.at(-1).quantity,-4);assert.equal(b.logs.at(-1).userId,s.user.id);
  assert.equal((await call(`/api/items/${item.id}/quantity`,{method:'POST',...s,body:{delta:-1,version:3}})).status,200);
  b=(await call('/api/bootstrap',s)).data;assert.equal(b.dashboard.outOfStock,1);assert.equal(b.dashboard.totalItems,1);
  assert.equal((await call(`/api/items/${item.id}`,{method:'DELETE',...s,body:{}})).status,400);
  assert.equal((await call(`/api/items/${item.id}`,{method:'DELETE',...s,body:{version:3}})).status,409);
  assert.equal((await call(`/api/items/${item.id}`,{method:'DELETE',...s,body:{version:4}})).status,200);
  b=(await call('/api/bootstrap',s)).data;assert.equal(b.items.length,0);assert.equal(b.logs.length,5);
  for(const patch of [{qty:-1},{qty:'3'},{qty:1.5},{qty:1e30},{groupId:0},{trackingType:'Other'},{status:'Unknown'},{name:''},{unknown:1}])assert.equal((await call('/api/items',{method:'POST',...s,body:{...itemPayload,...patch}})).status,400);
  assert.equal((await call('/api/items',{method:'POST',...s,body:{...itemPayload,locationId:99999}})).status,409);
});

test('requests isolate students, allow staff review once, and preserve decision audit',async t=>{
  const {call,login}=await fixture(t);const a=await login();
  const makeUser=async(email,role)=>{await call('/api/users',{method:'POST',...a,body:{firstName:'Test',lastName:'User',email,role,password:PASSWORD}});return login(email);};
  const student=await makeUser('student@example.test','Student Worker');const other=await makeUser('other@example.test','Student Worker');const staff=await makeUser('staff@example.test','Full-time Lab Worker');
  const item=(await call('/api/items',{method:'POST',...student,body:itemPayload})).data;
  const r=await call('/api/requests',{method:'POST',...student,body:{itemId:item.id,qty:2,reason:'Replacement stock'}});assert.equal(r.status,201);assert.equal(r.data.requestedBy,student.user.id);assert.equal(r.data.requestedByName,'Test User');assert.equal(r.data.status,'Pending');assert.ok(r.data.createdAt);
  const otherR=await call('/api/requests',{method:'POST',...other,body:{newItemName:'New oscilloscope',qty:1,reason:'Measurements'}});assert.equal(otherR.status,201);
  assert.equal((await call('/api/bootstrap',student)).data.requests.length,1);assert.equal((await call('/api/bootstrap',a)).data.requests.length,2);
  assert.equal((await call('/api/bootstrap',student)).data.dashboard.pending,1);
  assert.equal((await call(`/api/requests/${r.data.id}/decision`,{method:'PATCH',...student,body:{status:'Approved'}})).status,403);
  assert.equal((await call(`/api/requests/${r.data.id}/decision`,{method:'PATCH',...staff,body:{status:'Ordered'}})).status,400);
  const d=await call(`/api/requests/${r.data.id}/decision`,{method:'PATCH',...staff,body:{status:'Approved',decisionNotes:'Order this week'}});assert.equal(d.status,200);assert.equal(d.data.decidedByName,'Test User');assert.equal(d.data.decisionNotes,'Order this week');assert.ok(d.data.decidedAt);
  assert.equal((await call(`/api/requests/${r.data.id}/decision`,{method:'PATCH',...a,body:{status:'Rejected'}})).status,409);
  await call(`/api/requests/${otherR.data.id}/decision`,{method:'PATCH',...a,body:{status:'Rejected'}});
  let b=(await call('/api/bootstrap',a)).data;assert.equal(b.dashboard.approved,1);assert.equal(b.dashboard.rejected,1);assert.equal(b.dashboard.pending,0);assert.equal(b.items[0].qty,5);
  for(const body of [{qty:1,reason:'x'},{itemId:item.id,newItemName:'both',qty:1,reason:'x'},{newItemName:'x',qty:0,reason:'x'},{newItemName:'x',qty:'2',reason:'x'},{newItemName:'x',qty:1,reason:''},{newItemName:'x',qty:1,reason:'x',requestedBy:1}])assert.equal((await call('/api/requests',{method:'POST',...student,body})).status,400);
  await call(`/api/items/${item.id}`,{method:'DELETE',...a,body:{version:item.version}});
  b=(await call('/api/bootstrap',student)).data;assert.equal(b.requests[0].itemId,null);assert.equal(b.requests[0].newItemName,item.name);
  await call(`/api/users/${student.user.id}`,{method:'DELETE',...a});
  assert.equal((await call('/api/bootstrap',a)).data.requests[0].requestedBy,student.user.id);
});

test('HTTP boundaries reject malformed bodies, cross-origin forgery and private paths with security headers',async t=>{
  const {call,login,base}=await fixture(t);const s=await login();
  for(const body of [null,[],4,'x'])assert.equal((await call('/api/auth/login',{method:'POST',body})).status,400);
  let raw=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{broken'});assert.equal(raw.status,400);
  raw=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'text/plain'},body:'{}'});assert.equal(raw.status,415);
  assert.equal((await call('/api/auth/login',{method:'POST',body:{email:'x'.repeat(70000),password:PASSWORD}})).status,413);
  assert.equal((await call('/api/auth/login',{method:'POST',body:{email:'admin@example.test',password:PASSWORD,role:'Admin'}})).status,400);
  assert.equal((await call('/api/items',{method:'POST',...s,origin:base+'.evil.test',body:itemPayload})).status,403);
  assert.equal((await call('/api/items',{method:'POST',...s,origin:'null',body:itemPayload})).status,403);
  assert.equal((await call('/api/items',{method:'POST',...s,csrf:'not-the-token',body:itemPayload})).status,403);
  for(const url of ['/server/app.js','/.git/config','/data/inventory.db','/Database/REQS.txt','/package.json','/docs/README.md','/api/not-real']){
    const r=await call(url);assert.equal(r.status,404,url);assert.ok(r.data.error);
    assert.equal(r.headers.get('x-content-type-options'),'nosniff');assert.equal(r.headers.get('x-frame-options'),'DENY');assert.match(r.headers.get('content-security-policy'),/script-src 'self'/);assert.equal(r.data.stack,undefined);
  }
  assert.equal((await call('/api/users/1e0',{method:'PUT',...s,body:{firstName:'Bad'}})).status,400);
  assert.equal((await call('/api/items',{method:'POST',...s,body:{...itemPayload,name:"Robert'); DROP TABLE users;--"}})).status,201);
  assert.equal((await call('/api/users',s)).data.length,1);
});

test('health endpoint reports readiness without exposing application data',async t=>{
  const {base}=await fixture(t);
  const response=await fetch(base+'/api/health');
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{ok:true});
});

test('serves only actual web assets including HEAD and security headers',async t=>{
  const {base}=await fixture(t);
  const r=await fetch(base+'/');assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/text\/html/);assert.equal(await r.text(),await readFile(new URL('../web/index.html',import.meta.url),'utf8'));
  const css=await fetch(base+'/styles.css',{method:'HEAD'});assert.equal(css.status,200);assert.match(css.headers.get('content-type'),/text\/css/);assert.equal(await css.text(),'');
  for(const url of ['/%2e%2e%2fserver/app.js','/%2e%2e%5cpackage.json','/does-not-exist.js'])assert.equal((await fetch(base+url)).status,404);
});

test('CLI starts on ephemeral port, persists SQLite, and does not log bootstrap credentials',async t=>{
  const dir=await mkdtemp(path.join(process.env.TMPDIR,'inventory-cli-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const dbPath=path.join(dir,'cli.db');
  const child=spawn(process.execPath,['server/index.js'],{cwd:new URL('..',import.meta.url),env:{...process.env,PORT:'0',HOST:'127.0.0.1',DB_PATH:dbPath,ADMIN_EMAIL:'cli@example.test',ADMIN_PASSWORD:PASSWORD},stdio:['ignore','pipe','pipe']});
  let output='';let errors='';child.stderr.on('data',x=>errors+=x);child.stdout.on('data',x=>output+=x);
  t.after(()=>{if(child.exitCode===null)child.kill();});
  const until=Date.now()+10000;while(!/http:\/\/127\.0\.0\.1:\d+/.test(output)&&child.exitCode===null&&Date.now()<until)await new Promise(r=>setTimeout(r,40));
  assert.match(output,/http:\/\/127\.0\.0\.1:\d+/,errors);assert.equal(output.includes(PASSWORD),false);assert.equal(output.includes('cli@example.test'),false);
  const response=await fetch(output.match(/http:\/\/127\.0\.0\.1:\d+/)[0]+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'cli@example.test',password:PASSWORD})});assert.equal(response.status,200);
  const exited=once(child,'exit');child.kill();await exited;
  const {createApp}=await import('../server/app.js');const app=createApp({dbPath});await app.close();
});

test('bootstrap validates credentials, persistence keeps data and hashed expiring sessions across restarts',async t=>{
  const {createApp}=await import('../server/app.js');
  assert.throws(()=>createApp({dbPath:':memory:'}),/ADMIN_EMAIL/);
  assert.throws(()=>createApp({dbPath:':memory:',adminEmail:'not-email',adminPassword:PASSWORD}),/email/);
  assert.throws(()=>createApp({dbPath:':memory:',adminEmail:'valid@example.test',adminPassword:'short'}),/12/);
  const {call,login,app,dir}=await fixture(t);const s=await login();
  await call('/api/items',{method:'POST',...s,body:itemPayload});
  const dbPath=path.join(dir,'test.db');const check=new DatabaseSync(dbPath);
  const user=check.prepare('SELECT * FROM users').get();assert.notEqual(user.passwordHash,PASSWORD);assert.match(user.passwordHash,/^[a-f0-9]{32}:[a-f0-9]{128}$/);
  const sessions=check.prepare('SELECT * FROM sessions').all();const raw=s.cookie.split('=')[1];assert.equal(sessions[0].tokenHash,createHash('sha256').update(raw).digest('hex'));assert.notEqual(sessions[0].tokenHash,raw);
  check.close();await app.close();
  const reopened=createApp({dbPath,adminEmail:'other@example.test',adminPassword:'invalid'});t.after(()=>reopened.close());
  await new Promise(r=>reopened.server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${reopened.server.address().port}`;
  let r=await fetch(base+'/api/bootstrap',{headers:{Cookie:s.cookie}});let data=await r.json();assert.equal(r.status,200);assert.equal(data.items.length,1);assert.equal(data.logs.length,1);assert.equal(data.users[0].email,'admin@example.test');
  const db=new DatabaseSync(dbPath);db.prepare('UPDATE sessions SET expiresAt=0').run();db.close();
  r=await fetch(base+'/api/auth/me',{headers:{Cookie:s.cookie}});assert.equal(r.status,401);
  await reopened.close();await reopened.close();
});

test('SQLite constraints independently reject corrupt inventory and invalid enums',async t=>{
  const {dir}=await fixture(t);const db=new DatabaseSync(path.join(dir,'test.db'));db.exec('PRAGMA foreign_keys=ON');
  try {for(const [column,value]of [['qty',1.5],['qty',-1],['qty',1000000001],['reorderLevel',-1],['trackingType','Other'],['status','Unknown'],['version',0],['groupId',9999]]) {
    const values={...itemPayload,version:1,[column]:value};
    assert.throws(()=>db.prepare('INSERT INTO items(name,groupId,locationId,qty,reorderLevel,notes,trackingType,status,assetTag,version) VALUES(?,?,?,?,?,?,?,?,?,?)').run(...['name','groupId','locationId','qty','reorderLevel','notes','trackingType','status','assetTag','version'].map(k=>values[k])),column);
  }}finally{db.close();}
});

test('login throttling cannot be bypassed by rotating email addresses',async t=>{
  const {call}=await fixture(t);
  for(let i=0;i<30;i++)assert.equal((await call('/api/auth/login',{method:'POST',body:{email:`missing${i}@example.test`,password:'wrong'}})).status,401);
  const r=await call('/api/auth/login',{method:'POST',body:{email:'another@example.test',password:'wrong'}});assert.equal(r.status,429);assert.ok(Number(r.headers.get('retry-after'))>0);
});

test('mutation limits, account field validation and admin succession remain enforced',async t=>{
  const {call,login}=await fixture(t);const s=await login();
  const data={firstName:'Valid',lastName:'Person',email:'valid@example.test',role:'Admin',password:PASSWORD};
  for(const patch of [{active:'true'},{role:'admin'},{email:'no-at'},{firstName:''},{password:'x'.repeat(129)},{password:12},{unknown:true}])assert.equal((await call('/api/users',{method:'POST',...s,body:{...data,...patch}})).status,400);
  const second=await call('/api/users',{method:'POST',...s,body:data});assert.equal(second.status,201);
  assert.equal((await call('/api/profile',{method:'PUT',...s,body:{email:data.email}})).status,409);
  assert.equal((await call(`/api/users/${s.user.id}`,{method:'PUT',...s,body:{role:'Student Worker'}})).status,200);
  assert.equal((await call('/api/users',s)).status,403);
  const successor=await login(data.email);
  assert.equal((await call(`/api/users/${second.data.id}`,{method:'DELETE',...successor})).status,409);
  assert.equal((await call('/api/items',{method:'POST',...s,body:itemPayload})).status,201);
  assert.equal((await call('/api/locations',{method:'POST',...s,body:{name:'New area',spaceId:2}})).status,201);
  const item=(await call('/api/bootstrap',s)).data.items[0];
  assert.equal((await call(`/api/items/${item.id}/quantity`,{method:'POST',...s,body:{delta:1,version:'1'}})).status,400);
  assert.equal((await call('/api/groups',{method:'POST',...s,body:{name:'Bad',parentId:'1'}})).status,400);
  assert.equal((await call('/api/profile',{method:'PUT',...s,body:{active:false}})).status,400);
});

test('request database constraints bound quantity and status independently',async t=>{
  const {dir}=await fixture(t);const db=new DatabaseSync(path.join(dir,'test.db'));
  try {
    for(const [qty,status]of [[1.5,'Pending'],[1000000001,'Pending'],[1,'Ordered']])assert.throws(()=>db.prepare('INSERT INTO requests(newItemName,qty,reason,requestedBy,createdAt,status) VALUES(?,?,?,?,?,?)').run('Test',qty,'Needed',1,new Date().toISOString(),status));
    assert.throws(()=>db.prepare('INSERT INTO logs(userId,type,quantity,notes,createdAt) VALUES(?,?,?,?,?)').run(1,'Quantity',1.5,'Invalid',new Date().toISOString()));
  } finally {db.close();}
});

test('database failures produce generic JSON 500 without exposing SQL or secrets',async t=>{
  const {call,login,dir}=await fixture(t);const s=await login();const db=new DatabaseSync(path.join(dir,'test.db'));
  db.exec("CREATE TRIGGER test_storage_failure BEFORE INSERT ON items BEGIN SELECT RAISE(ABORT, 'sensitive_internal_sql_detail'); END");db.close();
  const r=await call('/api/items',{method:'POST',...s,body:itemPayload});assert.equal(r.status,500);assert.deepEqual(r.data,{error:'Internal server error'});
  assert.equal((await call('/api/bootstrap',s)).data.logs.length,0);
});

test('fresh application close is idempotent without ever listening',async()=>{
  const {createApp}=await import('../server/app.js');const app=createApp({dbPath:':memory:',adminEmail:'a@example.test',adminPassword:PASSWORD});await app.close();await app.close();
});

test('quantity route requires an item id and cannot accidentally create inventory',async t=>{
  const {call,login}=await fixture(t);const s=await login();
  assert.equal((await call('/api/items/quantity',{method:'POST',...s,body:itemPayload})).status,404);
  assert.equal((await call('/api/bootstrap',s)).data.items.length,0);
});

test('absolute-form HTTP targets cannot smuggle another origin into routing',async t=>{
  const {app}=await fixture(t);
  const status=await new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port:app.server.address().port,path:'http://evil.example/api/auth/login',method:'POST',headers:{'Content-Type':'application/json'}},r=>{r.resume();r.on('end',()=>resolve(r.statusCode));});req.on('error',reject);req.end(JSON.stringify({email:'admin@example.test',password:PASSWORD}));});
  assert.equal(status,400);
});

async function fixture(t, options = {}) {
  const dir = await mkdtemp(path.join(process.env.TMPDIR, 'inventory-api-'));
  const {createApp} = await import('../server/app.js');
  const app = createApp({dbPath:path.join(dir,'test.db'), adminEmail:'admin@example.test', adminPassword:PASSWORD, ...options});
  await new Promise(resolve => app.server.listen(0,'127.0.0.1',resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async()=>{await app.close(); await rm(dir,{recursive:true,force:true});});
  async function call(url, {method='GET',body,cookie,csrf,origin,headers={}}={}) {
    const response=await fetch(base+url,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{}),...(csrf?{'X-CSRF-Token':csrf}:{}),...(origin?{Origin:origin}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
    const data=await response.json();
    return {status:response.status,data,headers:response.headers,cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  async function login(email='admin@example.test',password=PASSWORD) {
    const r=await call('/api/auth/login',{method:'POST',body:{email,password}});
    assert.equal(r.status,200,JSON.stringify(r.data));
    return {cookie:r.cookie,csrf:r.data.csrfToken,user:r.data.user};
  }
  return {app,base,call,login,dir};
}

test('bootstrap admin authenticates with a private session and seeded empty inventory',async t=>{
  const {call,login}=await fixture(t);
  assert.equal((await call('/api/bootstrap')).status,401);
  assert.equal((await call('/api/auth/login',{method:'POST',body:{email:'admin@example.test',password:'wrong'}})).status,401);
  const session=await login();
  assert.equal(session.user.role,'Admin');
  assert.equal(session.user.active,true);
  assert.equal('password' in session.user,false);
  const me=await call('/api/auth/me',session);
  assert.equal(me.data.user.id,session.user.id);
  assert.equal(me.data.csrfToken,session.csrf);
  const result=await call('/api/bootstrap',session);
  assert.equal(result.status,200);
  assert.deepEqual(result.data.spaces.map(x=>x.name),['Makerspace','Project Room']);
  assert.ok(result.data.locations.length>=6);
  assert.ok(result.data.groups.some(x=>x.name==='Filament'));
  assert.deepEqual(result.data.items,[]);
  assert.deepEqual(result.data.requests,[]);
  assert.equal(result.data.users.length,1);
  assert.deepEqual(result.data.dashboard,{totalItems:0,lowStock:0,outOfStock:0,pending:0,approved:0,rejected:0});
  const logged=await call('/api/auth/login',{method:'POST',body:{email:'admin@example.test',password:PASSWORD}});
  assert.match(logged.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);
});
