import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes, scryptSync, timingSafeEqual, createHash} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {readFile,realpath} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const ROLES=['Admin','Full-time Lab Worker','Student Worker'];
const MAX=1_000_000_000;
const publicColumns='id, firstName, lastName, email, phone, role, active';
const token=()=>randomBytes(32).toString('hex');
const digest=value=>createHash('sha256').update(value).digest('hex');
function hashPassword(password) {
  if(typeof password!=='string'||password.length<12||password.length>128) fail(400,'Password must be 12–128 characters');
  const salt=randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password,salt,64).toString('hex')}`;
}
function verifyPassword(password,stored) {
  if(typeof password!=='string'||password.length>128) return false;
  const [salt,hash]=stored.split(':');
  return timingSafeEqual(scryptSync(password,salt,64),Buffer.from(hash,'hex'));
}
function fail(status,message) { throw Object.assign(new Error(message),{status}); }
function fields(data,allowed) {
  if(!data||typeof data!=='object'||Array.isArray(data))fail(400,'Expected JSON object');
  for(const key of Object.keys(data))if(!allowed.includes(key))fail(400,`Unknown field: ${key}`);
}
function text(value,name,max=200,empty=false) {
  if(typeof value!=='string'||value.length>max||(!empty&&!value.trim()))fail(400,`Invalid ${name}`);
  return value.trim();
}
function integer(value,name,min=0,max=MAX) {
  if(!Number.isSafeInteger(value)||value<min||value>max)fail(400,`Invalid ${name}`);
  return value;
}
function email(value){value=text(value,'email',254).toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))fail(400,'Invalid email');return value;}
function userData(data,current={},admin=false) {
  fields(data,admin?['firstName','lastName','email','phone','role','active','password']:['firstName','lastName','email','phone']);
  const u={...current,...data};
  u.firstName=text(u.firstName,'firstName',100);u.lastName=text(u.lastName,'lastName',100);u.email=email(u.email);u.phone=text(u.phone??'','phone',40,true);
  if(admin){if(!ROLES.includes(u.role))fail(400,'Invalid role');if(u.active!==undefined&&typeof u.active!=='boolean')fail(400,'Invalid active');u.active=u.active??true;}
  return u;
}
function itemData(data,current={}) {
  fields(data,['name','groupId','locationId','qty','reorderLevel','notes','trackingType','status','assetTag','version']);
  const u={qty:0,reorderLevel:0,notes:'',trackingType:'Bulk',status:'Available',assetTag:'',...current,...data};
  u.name=text(u.name,'name');u.groupId=integer(u.groupId,'groupId',1);u.locationId=integer(u.locationId,'locationId',1);u.qty=integer(u.qty,'qty');u.reorderLevel=integer(u.reorderLevel,'reorderLevel');u.notes=text(u.notes,'notes',4000,true);u.assetTag=text(u.assetTag,'assetTag',100,true);
  if(!['Unit','Bulk'].includes(u.trackingType))fail(400,'Invalid trackingType');
  if(!['Available','CheckedOut','Broken','Lost','Retired'].includes(u.status))fail(400,'Invalid status');
  return u;
}
function userView(user) { if(!user)return null; return Object.fromEntries(publicColumns.split(', ').map(k=>[k,k==='active'?Boolean(user[k]):user[k]])); }

export function createApp({dbPath,adminEmail,adminPassword,secureCookies=false,allowedOrigins=[]}={}) {
  if(!dbPath) throw new Error('dbPath is required');
  if(dbPath!==':memory:')mkdirSync(path.dirname(dbPath),{recursive:true});
  const db=new DatabaseSync(dbPath);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,firstName TEXT NOT NULL,lastName TEXT NOT NULL,email TEXT NOT NULL UNIQUE COLLATE NOCASE,phone TEXT NOT NULL DEFAULT '',role TEXT NOT NULL CHECK(role IN ('Admin','Full-time Lab Worker','Student Worker')),active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),passwordHash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(tokenHash TEXT PRIMARY KEY,userId INTEGER NOT NULL REFERENCES users(id),csrfToken TEXT NOT NULL,expiresAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS spaces(id INTEGER PRIMARY KEY,name TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS locations(id INTEGER PRIMARY KEY,spaceId INTEGER NOT NULL REFERENCES spaces(id),name TEXT NOT NULL,UNIQUE(spaceId,name));
    CREATE TABLE IF NOT EXISTS groups(id INTEGER PRIMARY KEY,parentId INTEGER REFERENCES groups(id),name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY,name TEXT NOT NULL,groupId INTEGER NOT NULL REFERENCES groups(id),locationId INTEGER NOT NULL REFERENCES locations(id),qty INTEGER NOT NULL CHECK(typeof(qty)='integer' AND qty BETWEEN 0 AND 1000000000),reorderLevel INTEGER NOT NULL DEFAULT 0 CHECK(typeof(reorderLevel)='integer' AND reorderLevel BETWEEN 0 AND 1000000000),notes TEXT NOT NULL DEFAULT '',trackingType TEXT NOT NULL DEFAULT 'Bulk' CHECK(trackingType IN ('Unit','Bulk')),status TEXT NOT NULL DEFAULT 'Available' CHECK(status IN ('Available','CheckedOut','Broken','Lost','Retired')),assetTag TEXT NOT NULL DEFAULT '',version INTEGER NOT NULL DEFAULT 1 CHECK(typeof(version)='integer' AND version>=1));
    CREATE TABLE IF NOT EXISTS requests(id INTEGER PRIMARY KEY,itemId INTEGER REFERENCES items(id) ON DELETE SET NULL,newItemName TEXT NOT NULL DEFAULT '',qty INTEGER NOT NULL CHECK(typeof(qty)='integer' AND qty BETWEEN 1 AND 1000000000),reason TEXT NOT NULL,requestedBy INTEGER NOT NULL REFERENCES users(id),createdAt TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending','Approved','Rejected')),decidedBy INTEGER REFERENCES users(id),decisionNotes TEXT NOT NULL DEFAULT '',decidedAt TEXT);
    CREATE TABLE IF NOT EXISTS logs(id INTEGER PRIMARY KEY,itemId INTEGER REFERENCES items(id) ON DELETE SET NULL,userId INTEGER NOT NULL REFERENCES users(id),type TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(typeof(quantity)='integer' AND quantity BETWEEN -1000000000 AND 1000000000),notes TEXT NOT NULL,createdAt TEXT NOT NULL);
  `);
  const get=(sql,...args)=>db.prepare(sql).get(...args);
  const all=(sql,...args)=>db.prepare(sql).all(...args);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  const transaction=fn=>{db.exec('BEGIN IMMEDIATE');try {const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
  try {
    if(!get('SELECT id FROM users LIMIT 1')) {
      if(!adminEmail||!adminPassword)throw new Error('ADMIN_EMAIL and ADMIN_PASSWORD are required for initial bootstrap');
      run('INSERT INTO users(firstName,lastName,email,role,passwordHash) VALUES(?,?,?,?,?)','Initial','Administrator',email(adminEmail),'Admin',hashPassword(adminPassword));
    }
    if(!get('SELECT id FROM spaces LIMIT 1')) transaction(()=>{
      const makers=Number(run('INSERT INTO spaces(name) VALUES(?)','Makerspace').lastInsertRowid);
      const project=Number(run('INSERT INTO spaces(name) VALUES(?)','Project Room').lastInsertRowid);
      const seed=[
        [makers,'3D Printer Area',['Flash drives','Filament','Printer parts']],
        [makers,'Laser Cutter Area',['Materials to print on','Print add-ons','Printer keys']],
        [makers,'Shelf Items (Makerspace)',['Screwdrivers','Printer Ink','Batteries','Fixit packs','Cables','Metal Soldering materials']],
        [project,'Shelf Items (Project Room)',['Sockets','Drills','Impact drives','Impact drive heads','Saws','Masks','Glasses','Engines']],
        [project,'Side Shelves',['Pressure measurement sets','Length measurement sets','Liquid measurement sets','Glass soldering sets','Glass soldering materials']],
        [project,'Wood Cutting Station',['Wood','Saws','Wood Holders']]
      ];
      for(const [spaceId,name,children]of seed){run('INSERT INTO locations(spaceId,name) VALUES(?,?)',spaceId,name);const parent=Number(run('INSERT INTO groups(name) VALUES(?)',name).lastInsertRowid);for(const child of children)run('INSERT INTO groups(parentId,name) VALUES(?,?)',parent,child);}
    });
  } catch(e){db.close();throw e;}
  const requestSelect=`SELECT r.id,r.itemId,r.newItemName,r.qty,r.reason,r.requestedBy,u.firstName || ' ' || u.lastName requestedByName,r.createdAt,r.status,CASE WHEN d.id IS NULL THEN NULL ELSE d.firstName || ' ' || d.lastName END decidedByName,r.decisionNotes,r.decidedAt FROM requests r JOIN users u ON u.id=r.requestedBy LEFT JOIN users d ON d.id=r.decidedBy`;
  function sessionFor(req) {
    const raw=req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith('lab_session='))?.slice(12);
    if(!raw||!/^[a-f0-9]{64}$/.test(raw))return null;
    const session=get('SELECT * FROM sessions WHERE tokenHash=? AND expiresAt>?',digest(raw),Date.now());
    if(!session)return null;
    const user=get('SELECT * FROM users WHERE id=? AND active=1',session.userId);
    return user?{...session,user}:null;
  }
  const send=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
  async function body(req) {
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))fail(415,'Content-Type must be application/json');
    let size=0;const chunks=[];
    for await(const chunk of req){size+=chunk.length;if(size>65536)fail(413,'Request body too large');chunks.push(chunk);}
    let data;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');}catch{fail(400,'Invalid JSON');}
    if(!data||typeof data!=='object'||Array.isArray(data))fail(400,'Expected JSON object');
    return data;
  }
  const attempts=new Map();
  const dummyHash=hashPassword(token());
  function checkOrigin(req) {
    if(!req.headers.origin)return;
    const expected=`${secureCookies?'https':'http'}://${req.headers.host}`;
    if(req.headers.origin!==expected&&!allowedOrigins.includes(req.headers.origin))fail(403,'Cross-origin request rejected');
    try {if(new URL(req.headers.origin).origin!==req.headers.origin)fail(403,'Invalid origin');}catch{fail(403,'Invalid origin');}
  }
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','same-origin');
    try {
      if(!req.url.startsWith('/')||req.url.startsWith('//'))fail(400,'Invalid request target');
      const url=new URL(req.url,'http://localhost');
      if(!url.pathname.startsWith('/api/')) {
        if(!['GET','HEAD'].includes(req.method))fail(404,'Not found');
        let name;try{name=decodeURIComponent(url.pathname);}catch{fail(404,'Not found');}
        if(name.includes('\\')||name.includes('\0')||name.split('/').some(x=>x==='..'||x.startsWith('.')))fail(404,'Not found');
        const root=fileURLToPath(new URL('../web/',import.meta.url));
        const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2'};
        const target=path.resolve(root,name==='/'?'index.html':name.slice(1));
        const type=types[path.extname(target)];if(!type)fail(404,'Not found');
        let contents;try{const actual=await realpath(target),actualRoot=await realpath(root);const rel=path.relative(actualRoot,actual);if(rel.startsWith('..')||path.isAbsolute(rel))fail(404,'Not found');contents=await readFile(actual);}catch{fail(404,'Not found');}
        res.writeHead(200,{'Content-Type':type,'Content-Length':contents.length,'Cache-Control':'no-cache'});res.end(req.method==='HEAD'?undefined:contents);return;
      }
      if(req.method==='GET'&&url.pathname==='/api/health')return send(res,200,{ok:true});
      const known=/^\/api\/(auth\/(login|logout|me|password-reset)|bootstrap|items(?:\/\d+)?(?:\/quantity)?|locations(?:\/\d+)?|groups(?:\/\d+)?|requests(?:\/\d+\/decision)?|users(?:\/[^/]+)?|profile(?:\/password)?)$/.test(url.pathname);
      if(!known)fail(404,'Not found');
      if(!['GET','HEAD'].includes(req.method))checkOrigin(req);
      if(req.method==='POST'&&url.pathname==='/api/auth/password-reset')fail(503,'Password reset delivery is not configured');
      if(req.method==='POST'&&url.pathname==='/api/auth/login') {
        const data=await body(req);fields(data,['email','password']);
        const key=`${req.socket.remoteAddress}:${String(data.email).toLowerCase()}`;
        const now=Date.now();
        for(const [k,v]of attempts)if(v.until<=now)attempts.delete(k);
        const ipKey=`ip:${req.socket.remoteAddress}`;
        const bucket=attempts.get(key)||{count:0,until:now+15*60*1000};
        const ipBucket=attempts.get(ipKey)||{count:0,until:now+15*60*1000};
        if(bucket.count>=10||ipBucket.count>=30){res.setHeader('Retry-After','900');fail(429,'Too many login attempts; try later');}
        const user=typeof data.email==='string'?get('SELECT * FROM users WHERE email=?',data.email.trim()):null;
        const valid=verifyPassword(data.password,user?.passwordHash||dummyHash);
        if(!user||!user.active||!valid){bucket.count++;ipBucket.count++;attempts.set(key,bucket);attempts.set(ipKey,ipBucket);fail(401,'Invalid email or password');}
        attempts.delete(key);
        const raw=token(),csrfToken=token();run('INSERT INTO sessions VALUES(?,?,?,?)',digest(raw),user.id,csrfToken,Date.now()+8*60*60*1000);
        res.setHeader('Set-Cookie',`lab_session=${raw}; Path=/; HttpOnly; SameSite=Strict${secureCookies?'; Secure':''}; Max-Age=28800`);
        return send(res,200,{user:userView(user),csrfToken});
      }
      const session=sessionFor(req);
      if(!session)fail(401,'Authentication required');
      if(!['GET','HEAD'].includes(req.method)&&req.headers['x-csrf-token']!==session.csrfToken)fail(403,'Invalid CSRF token');
      if(req.method==='POST'&&url.pathname==='/api/auth/logout') {
        run('DELETE FROM sessions WHERE tokenHash=?',session.tokenHash);
        res.setHeader('Set-Cookie',`lab_session=; Path=/; HttpOnly; SameSite=Strict${secureCookies?'; Secure':''}; Max-Age=0`);
        return send(res,200,{ok:true});
      }
      if(req.method==='POST'&&url.pathname==='/api/requests') {
        const data=await body(req);fields(data,['itemId','newItemName','qty','reason']);
        const existing=data.itemId!==undefined&&data.itemId!==null;
        const newName=data.newItemName===undefined?'':text(data.newItemName,'newItemName',200,true);
        if(existing===Boolean(newName))fail(400,'Select an existing item OR specify a new item');
        const itemId=existing?integer(data.itemId,'itemId',1):null;
        const item=itemId?get('SELECT name FROM items WHERE id=?',itemId):null;
        if(itemId&&!item)fail(404,'Item not found');
        const qty=integer(data.qty,'qty',1),reason=text(data.reason,'reason',4000);
        const result=run('INSERT INTO requests(itemId,newItemName,qty,reason,requestedBy,createdAt) VALUES(?,?,?,?,?,?)',itemId,item?.name||newName,qty,reason,session.user.id,new Date().toISOString());
        return send(res,201,get(`${requestSelect} WHERE r.id=?`,Number(result.lastInsertRowid)));
      }
      const decision=url.pathname.match(/^\/api\/requests\/(\d+)\/decision$/);
      if(req.method==='PATCH'&&decision) {
        if(session.user.role==='Student Worker')fail(403,'Reviewer access required');
        const id=integer(Number(decision[1]),'id',1),data=await body(req);fields(data,['status','decisionNotes']);
        if(!['Approved','Rejected'].includes(data.status))fail(400,'Invalid decision status');
        const notes=text(data.decisionNotes??'','decisionNotes',4000,true);
        if(!get('SELECT id FROM requests WHERE id=?',id))fail(404,'Request not found');
        if(!run("UPDATE requests SET status=?,decidedBy=?,decisionNotes=?,decidedAt=? WHERE id=? AND status='Pending'",data.status,session.user.id,notes,new Date().toISOString(),id).changes)fail(409,'Request has already been decided');
        return send(res,200,get(`${requestSelect} WHERE r.id=?`,id));
      }
      const itemRoute=url.pathname.match(/^\/api\/items(?:\/(\d+))?(?:\/(quantity))?$/);
      if(itemRoute) {
        const id=itemRoute[1]?integer(Number(itemRoute[1]),'id',1):null;
        if(itemRoute[2]&&!id)fail(404,'Not found');
        const current=id?get('SELECT * FROM items WHERE id=?',id):null;
        if(id&&!current)fail(404,'Item not found');
        const audit=(itemId,type,quantity,notes)=>run('INSERT INTO logs(itemId,userId,type,quantity,notes,createdAt) VALUES(?,?,?,?,?,?)',itemId,session.user.id,type,quantity,notes,new Date().toISOString());
        if(req.method==='GET'&&!itemRoute[2])return send(res,200,id?current:all('SELECT * FROM items ORDER BY id'));
        if(req.method==='POST'&&itemRoute[2]==='quantity'&&id) {
          const data=await body(req);fields(data,['delta','version','notes']);
          const delta=integer(data.delta,'delta',-MAX),version=integer(data.version,'version',1),notes=text(data.notes??'','notes',4000,true);
          if(current.version!==version)fail(409,'Item changed; refresh and retry');
          const qty=integer(current.qty+delta,'resulting quantity');
          transaction(()=>{if(!run('UPDATE items SET qty=?,version=version+1 WHERE id=? AND version=?',qty,id,version).changes)fail(409,'Item changed; refresh and retry');audit(id,'Quantity',delta,notes);});
          return send(res,200,get('SELECT * FROM items WHERE id=?',id));
        }
        if(req.method==='POST'&&!id) {
          const data=await body(req);const u=itemData(data);
          const result=transaction(()=>{const inserted=run('INSERT INTO items(name,groupId,locationId,qty,reorderLevel,notes,trackingType,status,assetTag) VALUES(?,?,?,?,?,?,?,?,?)',u.name,u.groupId,u.locationId,u.qty,u.reorderLevel,u.notes,u.trackingType,u.status,u.assetTag);const newId=Number(inserted.lastInsertRowid);audit(newId,'Created',u.qty,u.notes);return newId;});
          return send(res,201,get('SELECT * FROM items WHERE id=?',result));
        }
        if(req.method==='PUT'&&id&&!itemRoute[2]) {
          const data=await body(req),version=integer(data.version,'version',1),u=itemData(data,current);
          transaction(()=>{if(!run('UPDATE items SET name=?,groupId=?,locationId=?,qty=?,reorderLevel=?,notes=?,trackingType=?,status=?,assetTag=?,version=version+1 WHERE id=? AND version=?',u.name,u.groupId,u.locationId,u.qty,u.reorderLevel,u.notes,u.trackingType,u.status,u.assetTag,id,version).changes)fail(409,'Item changed; refresh and retry');audit(id,'Updated',u.qty-current.qty,u.notes);});
          return send(res,200,get('SELECT * FROM items WHERE id=?',id));
        }
        if(req.method==='DELETE'&&id&&!itemRoute[2]) {
          const data=await body(req);fields(data,['version']);
          const version=integer(data.version,'version',1);
          transaction(()=>{
            if(current.version!==version)fail(409,'Item changed; refresh and retry');
            audit(id,'Deleted',-current.qty,`Deleted ${current.name}`);
            if(!run('DELETE FROM items WHERE id=? AND version=?',id,version).changes)fail(409,'Item changed; refresh and retry');
          });
          return send(res,200,{ok:true});
        }
        fail(404,'Not found');
      }
      const structure=url.pathname.match(/^\/api\/(locations|groups)(?:\/(\d+))?$/);
      if(structure) {
        const table=structure[1],id=structure[2]?integer(Number(structure[2]),'id',1):null;
        const current=id?get(`SELECT * FROM ${table} WHERE id=?`,id):null;
        if(id&&!current)fail(404,'Record not found');
        if(req.method==='GET')return send(res,200,id?current:all(`SELECT * FROM ${table} ORDER BY id`));
        if(req.method==='DELETE'&&id){run(`DELETE FROM ${table} WHERE id=?`,id);return send(res,200,{ok:true});}
        if((req.method==='POST'&&!id)||(req.method==='PUT'&&id)) {
          const data=await body(req);fields(data,table==='groups'?['name','parentId']:['name','spaceId']);
          const u={...current,...data},name=text(u.name,'name');
          const ref=table==='groups'?(u.parentId===undefined||u.parentId===null?null:integer(u.parentId,'parentId',1)):integer(u.spaceId,'spaceId',1);
          if(table==='groups'&&id&&ref!==null){let ancestor=ref;const visited=new Set();while(ancestor!==null){if(ancestor===id||visited.has(ancestor))fail(409,'Group cycle is not allowed');visited.add(ancestor);ancestor=get('SELECT parentId FROM groups WHERE id=?',ancestor)?.parentId??null;}}
          const column=table==='groups'?'parentId':'spaceId';
          const result=id?run(`UPDATE ${table} SET name=?,${column}=? WHERE id=?`,name,ref,id):run(`INSERT INTO ${table}(name,${column}) VALUES(?,?)`,name,ref);
          return send(res,id?200:201,get(`SELECT * FROM ${table} WHERE id=?`,id||Number(result.lastInsertRowid)));
        }
        fail(404,'Not found');
      }
      if(url.pathname==='/api/users'||/^\/api\/users\/[^/]+$/.test(url.pathname)) {
        if(session.user.role!=='Admin')fail(403,'Admin access required');
        if(url.pathname!=='/api/users'&&!/^\/api\/users\/[1-9]\d*$/.test(url.pathname))fail(400,'Invalid id');
        const id=url.pathname==='/api/users'?null:integer(Number(url.pathname.split('/').pop()),'id',1);
        if(req.method==='GET'&&!id)return send(res,200,all(`SELECT ${publicColumns} FROM users ORDER BY id`).map(userView));
        if(req.method==='POST'&&!id) {
          const data=await body(req),u=userData(data,{},true),hash=hashPassword(data.password);
          const result=run('INSERT INTO users(firstName,lastName,email,phone,role,active,passwordHash) VALUES(?,?,?,?,?,?,?)',u.firstName,u.lastName,u.email,u.phone,u.role,Number(u.active),hash);
          return send(res,201,userView(get('SELECT * FROM users WHERE id=?',Number(result.lastInsertRowid))));
        }
        if(id&&['PUT','DELETE'].includes(req.method)) {
          const current=get('SELECT * FROM users WHERE id=?',id);if(!current)fail(404,'User not found');
          const data=req.method==='DELETE'?{active:false}:await body(req);
          const u=userData(data,{...current,active:Boolean(current.active)},true);
          transaction(()=>{
            if(current.role==='Admin'&&current.active&&(!u.active||u.role!=='Admin')&&get("SELECT count(*) n FROM users WHERE active=1 AND role='Admin'").n<=1)fail(409,'Cannot remove the last active Admin');
            run('UPDATE users SET firstName=?,lastName=?,email=?,phone=?,role=?,active=?,passwordHash=? WHERE id=?',u.firstName,u.lastName,u.email,u.phone,u.role,Number(u.active),data.password===undefined?current.passwordHash:hashPassword(data.password),id);
            if(!u.active||data.password!==undefined)run('DELETE FROM sessions WHERE userId=?',id);
          });
          return send(res,200,userView(get('SELECT * FROM users WHERE id=?',id)));
        }
        fail(404,'Not found');
      }
      if(req.method==='PUT'&&url.pathname==='/api/profile') {
        const u=userData(await body(req),session.user);
        run('UPDATE users SET firstName=?,lastName=?,email=?,phone=? WHERE id=?',u.firstName,u.lastName,u.email,u.phone,session.user.id);
        return send(res,200,userView(get('SELECT * FROM users WHERE id=?',session.user.id)));
      }
      if(req.method==='POST'&&url.pathname==='/api/profile/password') {
        const data=await body(req);fields(data,['currentPassword','newPassword']);
        if(!verifyPassword(data.currentPassword,session.user.passwordHash))fail(400,'Current password is incorrect');
        const hash=hashPassword(data.newPassword);
        transaction(()=>{run('UPDATE users SET passwordHash=? WHERE id=?',hash,session.user.id);run('DELETE FROM sessions WHERE userId=?',session.user.id);});
        return send(res,200,{ok:true});
      }
      if(req.method==='GET'&&url.pathname==='/api/auth/me')return send(res,200,{user:userView(session.user),csrfToken:session.csrfToken});
      if(req.method==='GET'&&url.pathname==='/api/bootstrap') {
        const items=all('SELECT * FROM items');
        const requests=session.user.role==='Student Worker'?all(`${requestSelect} WHERE r.requestedBy=? ORDER BY r.id`,session.user.id):all(`${requestSelect} ORDER BY r.id`);
        return send(res,200,{user:userView(session.user),spaces:all('SELECT * FROM spaces'),locations:all('SELECT * FROM locations'),groups:all('SELECT * FROM groups'),items,requests,users:session.user.role==='Admin'?all(`SELECT ${publicColumns} FROM users`).map(userView):undefined,logs:all('SELECT * FROM logs'),dashboard:{totalItems:items.length,lowStock:items.filter(x=>x.qty>0&&x.qty<=x.reorderLevel).length,outOfStock:items.filter(x=>x.qty===0).length,pending:requests.filter(x=>x.status==='Pending').length,approved:requests.filter(x=>x.status==='Approved').length,rejected:requests.filter(x=>x.status==='Rejected').length}});
      }
      fail(404,'Not found');
    }catch(e){const constraint=String(e.code).startsWith('ERR_SQLITE')&&/constraint/i.test(e.message);send(res,e.status||(constraint?409:500),{error:e.status?e.message:constraint?'Conflicting record or invalid reference':'Internal server error'});}
  });
  let closed=false;
  // close() stops HTTP first, then closes SQLite; safe to await or call repeatedly.
  async function close(){if(closed)return;closed=true;await new Promise((resolve,reject)=>{if(!server.listening)return resolve();server.close(e=>e?reject(e):resolve());server.closeIdleConnections();});db.close();}
  return {server,close};
}
