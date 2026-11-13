import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes,scryptSync} from 'node:crypto';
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
  const parent=await call('/api/groups',{method:'POST',...s,body:{name:'Tools',parentId:null,spaceId:1}});assert.equal(parent.status,201);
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
  const reopened=createApp({dbPath,adminEmail:'other@example.test',adminPassword:'invalid'});t.after(async()=>{await reopened.close();});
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
  const afterCleanups = [];
  const {createApp} = await import('../server/app.js');
  const app = createApp({dbPath:path.join(dir,'test.db'), adminEmail:'admin@example.test', adminPassword:PASSWORD, ...options});
  await new Promise(resolve => app.server.listen(0,'127.0.0.1',resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async()=>{for(let i=afterCleanups.length-1;i>=0;i--)await afterCleanups[i]();await app.close();await rm(dir,{recursive:true,force:true});});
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
  return {app,base,call,login,dir,afterCleanup:fn=>afterCleanups.push(fn)};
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

function hashPasswordForTest(password) {
  const salt=randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password,salt,64).toString('hex')}`;
}

function seedLegacyDbWithoutGroupSpaceId(dbPath) {
  const db=new DatabaseSync(dbPath);
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE users(id INTEGER PRIMARY KEY,firstName TEXT NOT NULL,lastName TEXT NOT NULL,email TEXT NOT NULL UNIQUE COLLATE NOCASE,phone TEXT NOT NULL DEFAULT '',role TEXT NOT NULL CHECK(role IN ('Admin','Full-time Lab Worker','Student Worker')),active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),passwordHash TEXT NOT NULL);
    CREATE TABLE spaces(id INTEGER PRIMARY KEY,name TEXT NOT NULL UNIQUE);
    CREATE TABLE locations(id INTEGER PRIMARY KEY,spaceId INTEGER NOT NULL REFERENCES spaces(id),name TEXT NOT NULL,UNIQUE(spaceId,name));
    CREATE TABLE groups(id INTEGER PRIMARY KEY,parentId INTEGER REFERENCES groups(id),name TEXT NOT NULL);
    CREATE TABLE items(id INTEGER PRIMARY KEY,name TEXT NOT NULL,groupId INTEGER NOT NULL REFERENCES groups(id),locationId INTEGER NOT NULL REFERENCES locations(id),qty INTEGER NOT NULL CHECK(typeof(qty)='integer' AND qty BETWEEN 0 AND 1000000000),reorderLevel INTEGER NOT NULL DEFAULT 0 CHECK(typeof(reorderLevel)='integer' AND reorderLevel BETWEEN 0 AND 1000000000),notes TEXT NOT NULL DEFAULT '',trackingType TEXT NOT NULL DEFAULT 'Bulk' CHECK(trackingType IN ('Unit','Bulk')),status TEXT NOT NULL DEFAULT 'Available' CHECK(status IN ('Available','CheckedOut','Broken','Lost','Retired')),assetTag TEXT NOT NULL DEFAULT '',version INTEGER NOT NULL DEFAULT 1 CHECK(typeof(version)='integer' AND version>=1));
  `);
  db.prepare('INSERT INTO users(firstName,lastName,email,role,passwordHash) VALUES(?,?,?,?,?)').run('Initial','Administrator','admin@example.test','Admin',hashPasswordForTest(PASSWORD));
  const projectRoomId=Number(db.prepare("INSERT INTO spaces(name) VALUES('Project Room')").run().lastInsertRowid);
  db.prepare('INSERT INTO locations(id,spaceId,name) VALUES(?,?,?)').run(5,projectRoomId,'Side Shelves');
  db.prepare('INSERT INTO groups(id,parentId,name) VALUES(?,?,?)').run(25,null,'Side Shelves');
  db.prepare('INSERT INTO groups(id,parentId,name) VALUES(?,?,?)').run(2,25,'Pressure measurement sets');
  db.prepare('INSERT INTO items(id,name,groupId,locationId,qty,reorderLevel) VALUES(?,?,?,?,?,?)').run(1,'Deployed legacy item',2,5,4,2);
  db.close();
  return {projectRoomId,sideLocationId:5,sideGroupId:25,itemId:1};
}

test('legacy groups table without spaceId backfills spaceId before Side Shelves rename',async t=>{
  const dir=await mkdtemp(path.join(process.env.TMPDIR,'inventory-legacy-'));
  t.after(async()=>{await rm(dir,{recursive:true,force:true});});
  const dbPath=path.join(dir,'legacy.db');
  const ids=seedLegacyDbWithoutGroupSpaceId(dbPath);
  const {createApp}=await import('../server/app.js');
  async function openAndBootstrap() {
    const app=createApp({dbPath,adminEmail:'admin@example.test',adminPassword:PASSWORD});
    await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
    const base=`http://127.0.0.1:${app.server.address().port}`;
    async function hit(url,opts={}){const r=await fetch(base+url,{method:opts.method||'GET',headers:{'Content-Type':'application/json',...(opts.cookie?{Cookie:opts.cookie}:{}),...(opts.csrf?{'X-CSRF-Token':opts.csrf}:{})},body:opts.body===undefined?undefined:JSON.stringify(opts.body)});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
    const auth=await hit('/api/auth/login',{method:'POST',body:{email:'admin@example.test',password:PASSWORD}});
    const boot=await hit('/api/bootstrap',{cookie:auth.cookie,csrf:auth.data.csrfToken});
    await app.close();
    return boot.data;
  }
  let data=await openAndBootstrap();
  const sideLoc=data.locations.find(x=>x.id===ids.sideLocationId);
  const sideGrp=data.groups.find(x=>x.id===ids.sideGroupId);
  const item=data.items.find(x=>x.id===ids.itemId);
  assert.equal(sideLoc?.name,'Side Shelves (Project Room)');
  assert.equal(sideGrp?.name,'Side Shelves (Project Room)');
  assert.equal(sideGrp?.spaceId,ids.projectRoomId);
  assert.equal(item?.name,'Deployed legacy item');
  assert.equal(item?.groupId,2);
  assert.equal(item?.locationId,ids.sideLocationId);
  data=await openAndBootstrap();
  assert.equal(data.locations.find(x=>x.id===ids.sideLocationId)?.name,'Side Shelves (Project Room)');
  assert.equal(data.groups.find(x=>x.id===ids.sideGroupId)?.name,'Side Shelves (Project Room)');
  assert.equal(data.groups.find(x=>x.id===ids.sideGroupId)?.spaceId,ids.projectRoomId);
  assert.ok(data.items.some(x=>x.id===ids.itemId&&x.name==='Deployed legacy item'));
});

test('fresh seed labels Side Shelves storage with Project Room and root groups carry spaceId',async t=>{
  const {call,login}=await fixture(t);const s=await login();
  const data=(await call('/api/bootstrap',s)).data;
  const sideLocation=data.locations.find(x=>x.name.startsWith('Side Shelves'));
  const sideGroup=data.groups.find(x=>x.parentId===null&&x.name.startsWith('Side Shelves'));
  assert.equal(sideLocation?.name,'Side Shelves (Project Room)');
  assert.equal(sideGroup?.name,'Side Shelves (Project Room)');
  assert.equal(data.spaces.find(x=>x.name==='Project Room')?.id,sideLocation?.spaceId);
  assert.equal(sideGroup?.spaceId,sideLocation?.spaceId);
  assert.ok(data.groups.filter(g=>g.parentId===null).every(g=>g.spaceId));
});

test('legacy Side Shelves rename is idempotent, preserves items, and skips user renames',async t=>{
  const {call,login,dir,app,afterCleanup}=await fixture(t);
  await login();
  await app.close();
  const dbPath=path.join(dir,'test.db');
  const db=new DatabaseSync(dbPath);
  const sideLoc=db.prepare("SELECT id FROM locations WHERE name='Side Shelves (Project Room)'").get();
  const sideGrp=db.prepare("SELECT id FROM groups WHERE parentId IS NULL AND name='Side Shelves (Project Room)'").get();
  assert.ok(sideLoc&&sideGrp);
  db.prepare("UPDATE locations SET name='Side Shelves' WHERE id=?").run(sideLoc.id);
  db.prepare("UPDATE groups SET name='Side Shelves' WHERE id=?").run(sideGrp.id);
  db.prepare('INSERT INTO items(name,groupId,locationId,qty,reorderLevel) VALUES(?,?,?,?,?)').run('Legacy keep',sideGrp.id,sideLoc.id,3,1);
  db.close();
  const {createApp}=await import('../server/app.js');
  const reopened=createApp({dbPath,adminEmail:'admin@example.test',adminPassword:PASSWORD});
  await new Promise(resolve=>reopened.server.listen(0,'127.0.0.1',resolve));
  afterCleanup(async()=>{await reopened.close();});
  const base=`http://127.0.0.1:${reopened.server.address().port}`;
  async function hit(url,opts={}){const r=await fetch(base+url,{method:opts.method||'GET',headers:{'Content-Type':'application/json',...(opts.cookie?{Cookie:opts.cookie}:{}),...(opts.csrf?{'X-CSRF-Token':opts.csrf}:{})},body:opts.body===undefined?undefined:JSON.stringify(opts.body)});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
  const auth=await hit('/api/auth/login',{method:'POST',body:{email:'admin@example.test',password:PASSWORD}});
  const session={cookie:auth.cookie,csrf:auth.data.csrfToken};
  let boot=await hit('/api/bootstrap',session);
  assert.equal(boot.data.locations.find(x=>x.id===sideLoc.id)?.name,'Side Shelves (Project Room)');
  assert.equal(boot.data.groups.find(x=>x.id===sideGrp.id)?.name,'Side Shelves (Project Room)');
  assert.ok(boot.data.items.some(x=>x.name==='Legacy keep'));
  boot=await hit('/api/bootstrap',session);
  assert.equal(boot.data.locations.find(x=>x.id===sideLoc.id)?.name,'Side Shelves (Project Room)');
  await reopened.close();
  const db2=new DatabaseSync(dbPath);
  db2.prepare("UPDATE groups SET name='Custom shelves' WHERE id=?").run(sideGrp.id);
  db2.close();
  const again=createApp({dbPath,adminEmail:'admin@example.test',adminPassword:PASSWORD});
  await new Promise(resolve=>again.server.listen(0,'127.0.0.1',resolve));
  afterCleanup(async()=>{await again.close();});
  const base2=`http://127.0.0.1:${again.server.address().port}`;
  async function hit2(url,opts={}){const r=await fetch(base2+url,{method:opts.method||'GET',headers:{'Content-Type':'application/json',...(opts.cookie?{Cookie:opts.cookie}:{}),...(opts.csrf?{'X-CSRF-Token':opts.csrf}:{})},body:opts.body===undefined?undefined:JSON.stringify(opts.body)});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
  const auth2=await hit2('/api/auth/login',{method:'POST',body:{email:'admin@example.test',password:PASSWORD}});
  const boot2=await hit2('/api/bootstrap',{cookie:auth2.cookie,csrf:auth2.data.csrfToken});
  assert.equal(boot2.data.groups.find(x=>x.id===sideGrp.id)?.name,'Custom shelves');
});

test('new items reject group and location in different spaces; legacy mismatches remain editable',async t=>{
  const {call,login,dir,app,afterCleanup}=await fixture(t);
  const s=await login();
  const boot=await call('/api/bootstrap',s);
  const makers=boot.data.spaces.find(x=>x.name==='Makerspace');
  const project=boot.data.spaces.find(x=>x.name==='Project Room');
  const filament=boot.data.groups.find(x=>x.name==='Filament');
  const sideLoc=boot.data.locations.find(x=>x.name==='Side Shelves (Project Room)');
  assert.ok(makers&&project&&filament&&sideLoc);
  await app.close();
  const db=new DatabaseSync(path.join(dir,'test.db'));
  db.prepare('INSERT INTO items(name,groupId,locationId,qty,reorderLevel,notes,trackingType,status,assetTag,version) VALUES(?,?,?,?,?,?,?,?,?,?)').run('SQL legacy',filament.id,sideLoc.id,1,0,'','Bulk','Available','',1);
  const legacyId=Number(db.prepare('SELECT id FROM items WHERE name=?').get('SQL legacy').id);
  db.close();
  const {createApp}=await import('../server/app.js');
  const reopened=createApp({dbPath:path.join(dir,'test.db'),adminEmail:'admin@example.test',adminPassword:PASSWORD});
  await new Promise(resolve=>reopened.server.listen(0,'127.0.0.1',resolve));
  afterCleanup(async()=>{await reopened.close();});
  const base=`http://127.0.0.1:${reopened.server.address().port}`;
  async function hit(url,opts={}){const r=await fetch(base+url,{method:opts.method||'GET',headers:{'Content-Type':'application/json',...(opts.cookie?{Cookie:opts.cookie}:{}),...(opts.csrf?{'X-CSRF-Token':opts.csrf}:{})},body:opts.body===undefined?undefined:JSON.stringify(opts.body)});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
  const auth=await hit('/api/auth/login',{method:'POST',body:{email:'admin@example.test',password:PASSWORD}});
  const session={cookie:auth.cookie,csrf:auth.data.csrfToken};
  assert.equal((await hit('/api/items',{method:'POST',...session,body:{name:'New mismatch',groupId:filament.id,locationId:sideLoc.id,qty:1,reorderLevel:0,notes:'',trackingType:'Bulk',status:'Available',assetTag:''}})).status,400);
  assert.equal((await hit(`/api/items/${legacyId}`,{method:'PUT',...session,body:{name:'SQL legacy',groupId:filament.id,locationId:sideLoc.id,qty:2,reorderLevel:0,notes:'still ok',trackingType:'Bulk',status:'Available',assetTag:'',version:1}})).status,200);
});

const usageGiven='2026-03-01T10:00:00.000Z';
const usageDue='2026-03-08T10:00:00.000Z';

test('usage submission validates stock, types, compensation and decrements inventory atomically',async t=>{
  const {call,login}=await fixture(t);const a=await login();
  const item=(await call('/api/items',{method:'POST',...a,body:{...itemPayload,qty:3,reorderLevel:2}})).data;
  for(const body of [
    {itemId:item.id,qty:0,usageType:'material',givenAt:usageGiven,compensation:'N/A'},
    {itemId:item.id,qty:4,usageType:'material',givenAt:usageGiven,compensation:'N/A'},
    {itemId:item.id,qty:1,usageType:'tool',givenAt:usageGiven,compensation:'N/A'},
    {itemId:item.id,qty:1,usageType:'material',givenAt:usageGiven,compensation:'Yes'},
    {itemId:item.id,qty:1,usageType:'material',givenAt:usageGiven,compensation:'Yes',compensationAmount:-2},
    {itemId:item.id,qty:1,usageType:'material',givenAt:usageGiven,compensation:'No',expectedReturnAt:usageDue},
    {itemId:item.id,qty:1,usageType:'material',givenAt:usageGiven,compensation:'N/A',submittedBy:99}
  ])assert.equal((await call('/api/usage',{method:'POST',...a,body})).status,400);
  const material=await call('/api/usage',{method:'POST',...a,body:{itemId:item.id,qty:2,usageType:'material',givenAt:usageGiven,compensation:'No'}});
  assert.equal(material.status,201);assert.equal(material.data.status,'Closed');assert.equal(material.data.submittedBy,a.user.id);
  let boot=(await call('/api/bootstrap',a)).data;assert.equal(boot.items.find(x=>x.id===item.id).qty,1);assert.equal(boot.logs.at(-1).quantity,-2);assert.equal(boot.logs.at(-1).type,'Usage');
  assert.ok(boot.usageTracker.lowStockIntervals.some(x=>x.itemId===item.id&&!x.endedAt));
  const paidMat=await call('/api/usage',{method:'POST',...a,body:{itemId:item.id,qty:1,usageType:'material',givenAt:usageGiven,compensation:'Yes',compensationAmount:12.5}});
  assert.equal(paidMat.status,201);assert.equal(paidMat.data.status,'Open');
  boot=(await call('/api/bootstrap',a)).data;assert.equal(boot.items.find(x=>x.id===item.id).qty,0);
  assert.ok(boot.usageTracker.lowStockIntervals.some(x=>x.itemId===item.id&&!x.endedAt));
});

test('usage lending races on last units and idempotency replays safely',async t=>{
  const {call,login}=await fixture(t);const a=await login();
  const item=(await call('/api/items',{method:'POST',...a,body:{...itemPayload,name:'Race item',qty:1}})).data;
  const results=await Promise.all([1,2].map(()=>call('/api/usage',{method:'POST',...a,body:{itemId:item.id,qty:1,usageType:'material',givenAt:usageGiven,compensation:'N/A'}})));
  assert.deepEqual(results.map(r=>r.status).sort(),[201,400]);
  const fresh=(await call('/api/items',{method:'POST',...a,body:{...itemPayload,name:'Idem',qty:2}})).data;
  const r1=await call('/api/usage',{method:'POST',...a,headers:{'Idempotency-Key':'idem-key'},body:{itemId:fresh.id,qty:1,usageType:'tool',givenAt:usageGiven,expectedReturnAt:usageDue,compensation:'N/A'}});
  const r2=await call('/api/usage',{method:'POST',...a,headers:{'Idempotency-Key':'idem-key'},body:{itemId:fresh.id,qty:1,usageType:'tool',givenAt:usageGiven,expectedReturnAt:usageDue,compensation:'N/A'}});
  assert.equal(r1.status,201);assert.equal(r2.status,200);assert.equal(r2.data.id,r1.data.id);
  assert.equal((await call('/api/bootstrap',a)).data.items.find(x=>x.id===fresh.id).qty,1);
  await call('/api/users',{method:'POST',...a,body:{firstName:'Idem',lastName:'Other',email:'idem-other@example.test',role:'Student Worker',password:PASSWORD}});
  const other=await login('idem-other@example.test');
  assert.equal((await call('/api/usage',{method:'POST',...other,headers:{'Idempotency-Key':'idem-key'},body:{itemId:fresh.id,qty:1,usageType:'tool',givenAt:usageGiven,expectedReturnAt:usageDue,compensation:'N/A'}})).status,409);
  assert.equal((await call('/api/usage',{method:'POST',...a,headers:{'Idempotency-Key':'idem-key'},body:{itemId:fresh.id,qty:2,usageType:'tool',givenAt:usageGiven,expectedReturnAt:usageDue,compensation:'N/A'}})).status,409);
});

test('usage timestamps reject future given times, non-increasing expected return and invalid actual returns',async t=>{
  const {call,login}=await fixture(t);const a=await login();
  const item=(await call('/api/items',{method:'POST',...a,body:{...itemPayload,qty:3}})).data;
  const future='2099-01-01T12:00:00.000Z';
  assert.equal((await call('/api/usage',{method:'POST',...a,body:{itemId:item.id,qty:1,usageType:'material',givenAt:future,compensation:'N/A'}})).status,400);
  assert.equal((await call('/api/usage',{method:'POST',...a,body:{itemId:item.id,qty:1,usageType:'tool',givenAt:usageGiven,expectedReturnAt:usageGiven,compensation:'N/A'}})).status,400);
  const lend=await call('/api/usage',{method:'POST',...a,body:{itemId:item.id,qty:1,usageType:'tool',givenAt:usageGiven,expectedReturnAt:usageDue,compensation:'N/A'}});
  assert.equal(lend.status,201);
  assert.equal((await call(`/api/usage/${lend.data.id}/return`,{method:'PATCH',...a,body:{actualReturnAt:'2026-02-01T10:00:00.000Z'}})).status,400);
  assert.equal((await call(`/api/usage/${lend.data.id}/return`,{method:'PATCH',...a,body:{actualReturnAt:future}})).status,400);
});

test('usage return and paid actions are reviewer-only, restock once, and close materials correctly',async t=>{
  const {call,login}=await fixture(t);const a=await login();
  const makeUser=async(email,role)=>{await call('/api/users',{method:'POST',...a,body:{firstName:'Test',lastName:'User',email,role,password:PASSWORD}});return login(email);};
  const student=await makeUser('usage-student@example.test','Student Worker');const staff=await makeUser('usage-staff@example.test','Full-time Lab Worker');
  const otherStudent=await makeUser('usage-peer@example.test','Student Worker');
  const item=(await call('/api/items',{method:'POST',...student,body:{...itemPayload,qty:5}})).data;
  const lend=await call('/api/usage',{method:'POST',...student,body:{itemId:item.id,qty:2,usageType:'device',givenAt:usageGiven,expectedReturnAt:usageDue,compensation:'N/A'}});
  const peerLend=await call('/api/usage',{method:'POST',...otherStudent,body:{itemId:item.id,qty:1,usageType:'tool',givenAt:usageGiven,expectedReturnAt:usageDue,compensation:'N/A'}});
  const comp=await call('/api/usage',{method:'POST',...student,body:{itemId:item.id,qty:1,usageType:'material',givenAt:usageGiven,compensation:'Yes',compensationAmount:5}});
  const closed=await call('/api/usage',{method:'POST',...student,body:{itemId:item.id,qty:1,usageType:'material',givenAt:usageGiven,compensation:'N/A'}});
  assert.equal(lend.status,201);assert.equal(comp.status,201);assert.equal(closed.status,201);assert.equal(peerLend.status,201);
  assert.equal((await call('/api/bootstrap',student)).data.usageRecords.length,3);
  assert.equal((await call('/api/bootstrap',a)).data.usageRecords.length,4);
  const returnAt='2026-03-09T15:30:00.000Z';
  assert.equal((await call(`/api/usage/${lend.data.id}/return`,{method:'PATCH',...student,body:{actualReturnAt:returnAt}})).status,403);
  const back=await call(`/api/usage/${lend.data.id}/return`,{method:'PATCH',...staff,body:{actualReturnAt:returnAt}});
  assert.equal(back.status,200);assert.equal(back.data.status,'Returned');assert.equal(back.data.actualReturnAt,returnAt);
  const peerReturnAt='2026-03-10T12:00:00.000Z';
  assert.equal((await call(`/api/usage/${peerLend.data.id}/return`,{method:'PATCH',...staff,body:{actualReturnAt:peerReturnAt}})).status,200);
  assert.equal((await call(`/api/usage/${lend.data.id}/return`,{method:'PATCH',...staff,body:{actualReturnAt:returnAt}})).status,409);
  assert.equal((await call(`/api/usage/${closed.data.id}/paid`,{method:'PATCH',...staff,body:{}})).status,409);
  const paid=await call(`/api/usage/${comp.data.id}/paid`,{method:'PATCH',...staff,body:{}});
  assert.equal(paid.status,200);assert.equal(paid.data.status,'Paid');assert.ok(paid.data.paidAt);
  assert.equal((await call(`/api/usage/${comp.data.id}/paid`,{method:'PATCH',...staff,body:{}})).status,409);
  const boot=(await call('/api/bootstrap',a)).data;
  assert.equal(boot.items.find(x=>x.id===item.id).qty,3);
  const history=boot.usageTracker.returnHistory.find(x=>x.id===lend.data.id);
  assert.ok(history);assert.ok(history.durationMs>0);
  assert.ok(boot.usageTracker.rankings.some(x=>x.itemId===item.id&&x.totalQty>=5));
  const studentBoot=(await call('/api/bootstrap',student)).data;
  assert.equal(studentBoot.usageTracker.returnHistory.length,1);
  assert.equal(studentBoot.usageTracker.returnHistory[0].id,lend.data.id);
  assert.equal(studentBoot.usageTracker.returnHistory.some(x=>x.id===peerLend.data.id),false);
  assert.ok((await call('/api/bootstrap',a)).data.usageTracker.returnHistory.some(x=>x.id===peerLend.data.id));
});

test('deleting an item preserves usage history in rankings and return stats',async t=>{
  const {call,login}=await fixture(t);const a=await login();
  const item=(await call('/api/items',{method:'POST',...a,body:{...itemPayload,name:'Ephemeral',qty:2}})).data;
  const lend=await call('/api/usage',{method:'POST',...a,body:{itemId:item.id,qty:1,usageType:'tool',givenAt:usageGiven,expectedReturnAt:usageDue,compensation:'N/A'}});
  assert.equal(lend.status,201);
  const returned=await call(`/api/usage/${lend.data.id}/return`,{method:'PATCH',...a,body:{actualReturnAt:'2026-03-09T10:00:00.000Z'}});
  assert.equal(returned.status,200);
  const version=(await call('/api/bootstrap',a)).data.items.find(x=>x.id===item.id).version;
  assert.equal((await call(`/api/items/${item.id}`,{method:'DELETE',...a,body:{version}})).status,200);
  const boot=(await call('/api/bootstrap',a)).data;
  assert.equal(boot.items.find(x=>x.id===item.id),undefined);
  assert.ok(boot.usageTracker.rankings.some(x=>x.itemName==='Ephemeral'&&x.totalQty===1));
  assert.ok(boot.usageTracker.returnHistory.some(x=>x.itemName==='Ephemeral'&&x.id===lend.data.id));
});

test('low-stock intervals persist across restarts with ongoing duration and preserved restarts',async t=>{
  const {call,login,dir,app,afterCleanup}=await fixture(t);const a=await login();
  const item=(await call('/api/items',{method:'POST',...a,body:{...itemPayload,qty:5,reorderLevel:3}})).data;
  await call('/api/usage',{method:'POST',...a,body:{itemId:item.id,qty:3,usageType:'material',givenAt:usageGiven,compensation:'N/A'}});
  let boot=(await call('/api/bootstrap',a)).data;
  const first=boot.usageTracker.lowStockIntervals.find(x=>x.itemId===item.id&&!x.endedAt);
  assert.ok(first);assert.ok(first.durationMs>=0);
  await call(`/api/items/${item.id}/quantity`,{method:'POST',...a,body:{delta:3,version:2,notes:'Restock'}});
  boot=(await call('/api/bootstrap',a)).data;
  assert.ok(boot.usageTracker.lowStockIntervals.some(x=>x.id===first.id&&x.endedAt));
  await call('/api/usage',{method:'POST',...a,body:{itemId:item.id,qty:3,usageType:'material',givenAt:usageGiven,compensation:'N/A'}});
  boot=(await call('/api/bootstrap',a)).data;
  const open=boot.usageTracker.lowStockIntervals.filter(x=>x.itemId===item.id&&!x.endedAt);
  assert.equal(open.length,1);assert.notEqual(open[0].id,first.id);
  await app.close();
  const {createApp}=await import('../server/app.js');
  const reopened=createApp({dbPath:path.join(dir,'test.db'),adminEmail:'admin@example.test',adminPassword:PASSWORD});
  await new Promise(resolve=>reopened.server.listen(0,'127.0.0.1',resolve));
  afterCleanup(async()=>{await reopened.close();});
  const base=`http://127.0.0.1:${reopened.server.address().port}`;
  async function hit(url,opts={}){const r=await fetch(base+url,{method:opts.method||'GET',headers:{'Content-Type':'application/json',...(opts.cookie?{Cookie:opts.cookie}:{}),...(opts.csrf?{'X-CSRF-Token':opts.csrf}:{})},body:opts.body===undefined?undefined:JSON.stringify(opts.body)});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
  const auth=await hit('/api/auth/login',{method:'POST',body:{email:'admin@example.test',password:PASSWORD}});
  const session={cookie:auth.cookie,csrf:auth.data.csrfToken};
  boot=(await hit('/api/bootstrap',session)).data;
  assert.equal(boot.usageTracker.lowStockIntervals.filter(x=>x.itemId===item.id).length,2);
  assert.equal(boot.usageTracker.lowStockIntervals.filter(x=>x.itemId===item.id&&!x.endedAt).length,1);
});

test('usage tracker activity events use return and paid timestamps and scope students to their own records',async t=>{
  const {call,login}=await fixture(t);const a=await login();
  const makeUser=async(email,role)=>{await call('/api/users',{method:'POST',...a,body:{firstName:'Chart',lastName:'User',email,role,password:PASSWORD}});return login(email);};
  const student=await makeUser('chart-student@example.test','Student Worker');
  const peer=await makeUser('chart-peer@example.test','Student Worker');
  const staff=await makeUser('chart-staff@example.test','Full-time Lab Worker');
  const item=(await call('/api/items',{method:'POST',...student,body:{...itemPayload,qty:20}})).data;
  const givenDay='2026-05-01T10:00:00.000Z';
  const sameDay='2026-05-01T16:00:00.000Z';
  const returnAt='2026-05-08T10:00:00.000Z';
  const lendA=await call('/api/usage',{method:'POST',...student,body:{itemId:item.id,qty:3,usageType:'material',givenAt:givenDay,compensation:'N/A'}});
  const lendB=await call('/api/usage',{method:'POST',...student,body:{itemId:item.id,qty:2,usageType:'tool',givenAt:sameDay,expectedReturnAt:'2026-05-15T10:00:00.000Z',compensation:'N/A'}});
  const comp=await call('/api/usage',{method:'POST',...student,body:{itemId:item.id,qty:4,usageType:'material',givenAt:givenDay,compensation:'Yes',compensationAmount:8}});
  await call('/api/usage',{method:'POST',...peer,body:{itemId:item.id,qty:9,usageType:'material',givenAt:givenDay,compensation:'N/A'}});
  await call(`/api/usage/${lendB.data.id}/return`,{method:'PATCH',...staff,body:{actualReturnAt:returnAt}});
  const paid=await call(`/api/usage/${comp.data.id}/paid`,{method:'PATCH',...staff,body:{}});
  assert.equal(lendA.status,201);assert.equal(paid.status,200);
  const adminBoot=(await call('/api/bootstrap',a)).data;
  assert.equal(adminBoot.usageTracker.activityMeta.timezone,'UTC');
  const givenEvents=adminBoot.usageTracker.activityEvents.filter(e=>e.type==='given'&&e.at.startsWith('2026-05-01'));
  assert.equal(givenEvents.reduce((s,e)=>s+e.qty,0),18);
  const returned=adminBoot.usageTracker.activityEvents.filter(e=>e.type==='returned');
  assert.equal(returned.length,1);assert.equal(returned[0].at,returnAt);assert.equal(returned[0].qty,2);
  const reimbursed=adminBoot.usageTracker.activityEvents.filter(e=>e.type==='paid');
  assert.equal(reimbursed.length,1);assert.ok(reimbursed[0].at!==givenDay);
  assert.equal(reimbursed[0].qty,4);
  const studentBoot=(await call('/api/bootstrap',student)).data;
  const studentGiven=studentBoot.usageTracker.activityEvents.filter(e=>e.type==='given');
  assert.equal(studentGiven.reduce((s,e)=>s+e.qty,0),9);
  assert.equal(studentBoot.usageTracker.activityEvents.some(e=>e.type==='given'&&e.qty===9),false);
});

test('low-stock intervals track out-of-stock continuously and respond to threshold edits without duplicates',async t=>{
  const {call,login}=await fixture(t);const a=await login();
  const item=(await call('/api/items',{method:'POST',...a,body:{...itemPayload,qty:10,reorderLevel:2}})).data;
  await call(`/api/items/${item.id}/quantity`,{method:'POST',...a,body:{delta:-10,version:1,notes:'Empty'}});
  let boot=(await call('/api/bootstrap',a)).data;
  const open=boot.usageTracker.lowStockIntervals.filter(x=>x.itemId===item.id&&!x.endedAt);
  assert.equal(open.length,1);
  await call(`/api/items/${item.id}`,{method:'PUT',...a,body:{...itemPayload,qty:0,reorderLevel:5,version:2}});
  boot=(await call('/api/bootstrap',a)).data;
  assert.equal(boot.usageTracker.lowStockIntervals.filter(x=>x.itemId===item.id&&!x.endedAt).length,1);
  await call(`/api/items/${item.id}`,{method:'PUT',...a,body:{...itemPayload,qty:6,reorderLevel:5,version:3}});
  boot=(await call('/api/bootstrap',a)).data;
  assert.ok(boot.usageTracker.lowStockIntervals.some(x=>x.itemId===item.id&&x.id===open[0].id&&x.endedAt));
  assert.equal(boot.usageTracker.lowStockIntervals.filter(x=>x.itemId===item.id&&!x.endedAt).length,0);
});
