'use strict';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as appModule from '../web/app.js';
const appPath = new URL('../web/app.js', import.meta.url);
const source = () => fs.readFileSync(appPath,'utf8').replace(/export \{([^}]+)\};/, 'module.exports = {$1};');
const load = () => appModule;

function browserHarness(responses = {}) {
  class Element {
    constructor(tag) { this.tagName=tag; this.children=[]; this.attrs={}; this.listeners={}; this.value=''; this.hidden=false; this.dataset={}; this.style={}; this.classList={add(){},remove(){},toggle(){}}; }
    append(...nodes) { nodes.forEach(n=>{if(n&&typeof n==='object')n.parent=this;});this.children.push(...nodes); }
    prepend(...nodes) { nodes.reverse().forEach(n=>{if(n&&typeof n==='object')n.parent=this;});this.children.unshift(...nodes); }
    replaceChildren(...nodes) { this.children=[...nodes]; }
    setAttribute(key,value) { this.attrs[key]=String(value); }
    getAttribute(key) { return this.attrs[key]; }
    addEventListener(event,fn) { this.listeners[event]=fn; }
    focus() { document.activeElement=this; }
    showModal() { this.open=true; }
    close() { this.open=false; this.listeners.close?.({}); }
    reportValidity() { return true; }
    reset() {}
    remove() {if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this);}
    async fire(type) { return this.listeners[type]?.({preventDefault(){},target:this}); }
  }
  function svgElement(tag) {
    const node = new Element(tag);
    Object.defineProperty(node, 'className', {
      configurable: true,
      get() { return node.attrs.class || ''; },
      set() { throw new TypeError('Cannot set property className of #<SVGElement> which has only a getter'); }
    });
    return node;
  }
  const root=new Element('div');
  const document={createElement:tag=>new Element(tag),createElementNS:(ns,tag)=>ns==='http://www.w3.org/2000/svg'?svgElement(tag):new Element(tag),createTextNode:text=>String(text),getElementById:()=>root,activeElement:null};
  const calls=[];
  const fetch=async(url,options)=>{calls.push({url,...options}); const response=typeof responses[url]==='function'?responses[url](options):responses[url]; const status=response?.__status??(response?200:401);return {ok:status<400,status,json:async()=>response || {error:'Sign in required'}};};
  const context={document,fetch,module:{exports:{}},console,FormData:class {},setTimeout:fn=>fn(),window:{location:{hash:''},addEventListener(){}}};
  vm.runInNewContext(source(),context);
  const all=()=>{const nodes=[]; const walk=n=>{if(!n || typeof n!=='object')return;nodes.push(n);n.children.forEach(walk);};walk(root);return nodes;};
  return {root,calls,all,find:id=>all().find(n=>n.dataset.testid===id),text:()=>all().map(n=>n.textContent||'').join(' '),settle:async()=>{for(let i=0;i<15;i++)await new Promise(resolve=>setImmediate(resolve));}};
}

function usageChartDescendants(browser) {
  const nodes = [];
  const walk = n => {
    if (!n || typeof n !== 'object') return;
    nodes.push(n);
    for (const child of n.children || []) walk(child);
  };
  walk(browser.find('usage-activity-chart'));
  return nodes;
}

function chartNodesByClass(browser, className) {
  return usageChartDescendants(browser).filter(n => n.getAttribute('class') === className);
}

const user={id:1,firstName:'Alex',lastName:'Lee',email:'alex@example.org',role:'Admin',active:true};
const fixture={user,spaces:[{id:1,name:'Makerspace'},{id:2,name:'Project Room'}],locations:[{id:1,name:'Shelf',spaceId:1},{id:5,name:'Side Shelves (Project Room)',spaceId:2}],groups:[{id:1,name:'Tools',parentId:null,spaceId:1},{id:10,name:'Side Shelves (Project Room)',parentId:null,spaceId:2},{id:11,name:'Filament',parentId:1,spaceId:null}],items:[{id:1,name:'Cable',groupId:1,locationId:1,qty:2,reorderLevel:3,version:4,status:'Available'},{id:2,name:'Drill',groupId:1,locationId:1,qty:0,reorderLevel:1,version:1,status:'Available'}],requests:[],usageRecords:[],usageTracker:{rankings:[],returnHistory:[],lowStockIntervals:[],activityEvents:[],activityMeta:{timezone:'UTC',windows:{day:14,week:8,month:6},unit:'items'}},users:[user],logs:[],dashboard:{totalItems:1}};
const signedIn=(extra={})=>browserHarness({'/api/auth/me':{user,csrfToken:'token'},'/api/bootstrap':fixture,...extra});

test('manual refresh reloads authoritative data and offers recovery from stale item versions', async () => {
 const browser=signedIn();await browser.settle();await browser.find('refresh').fire('click');await browser.settle();assert.equal(browser.calls.filter(c=>c.url==='/api/bootstrap').length,2);assert.match(browser.find('notification').textContent,/up to date/);
});

test('403 keeps dialog and server explanation; duplicate request target is rejected before network', async () => {
  const browser=signedIn({'/api/items':{__status:403,error:'Permission denied'}});await browser.settle();await browser.find('nav-inventory').fire('click');await browser.find('add-item').fire('click');await browser.find('dialog-form').fire('submit');await browser.settle();assert.equal(browser.find('form-dialog').open,true);assert.equal(browser.find('dialog-error').textContent,'Permission denied');assert.equal(browser.find('dialog-submit').disabled,false);assert.equal(browser.find('login-form'),undefined);
  await browser.find('dialog-cancel').fire('click');await browser.find('nav-requests').fire('click');await browser.find('add-request').fire('click');browser.find('itemId').value='1';browser.find('newItemName').value='Gloves';await browser.find('dialog-form').fire('submit');assert.match(browser.find('dialog-error').textContent,/not both/);assert.equal(browser.calls.some(c=>c.url==='/api/requests'),false);
});

test('navigation omits redundant Locations section but keeps inventory storage fields', async () => {
  const browser=signedIn();await browser.settle();
  assert.equal(browser.find('nav-locations'),undefined);
  await browser.find('nav-groups').fire('click');
  assert.ok(browser.find('add-location'));
  await browser.find('nav-inventory').fire('click');
  await browser.find('add-item').fire('click');
  assert.ok(browser.find('locationId'));
});

test('inventory low-stock state follows its reorder threshold without styling healthy items', () => {
  const { stockState } = load();
  assert.equal(stockState({qty:4,reorderLevel:4}), 'low');
  assert.equal(stockState({qty:0,reorderLevel:4}), 'out');
  assert.equal(stockState({qty:7,reorderLevel:4}), 'ok');
});

test('low and out of stock inventory quantities show red, textual warning badges', async () => {
  const browser=signedIn({'/api/bootstrap':{...fixture,items:[
    {...fixture.items[0],id:1,name:'Low item',qty:2,reorderLevel:3},
    {...fixture.items[0],id:2,name:'Out item',qty:0,reorderLevel:3},
    {...fixture.items[0],id:3,name:'Healthy item',qty:4,reorderLevel:3}
  ]}});
  await browser.settle();await browser.find('nav-inventory').fire('click');
  const low=browser.find('stock-status-1'),out=browser.find('stock-status-2'),healthy=browser.find('stock-status-3');
  assert.match(low.textContent,/2.*Low stock/);
  assert.match(out.textContent,/0.*Out of stock/);
  assert.match(low.className,/stock-warning/);
  assert.match(out.className,/stock-warning/);
  assert.ok(!healthy || !/stock-warning/.test(healthy.className));
  const css=fs.readFileSync(new URL('../web/styles.css',import.meta.url),'utf8');
  assert.match(css,/\.stock-warning\s*\{[^}]*color:\s*#[a-f\d]{6}/i);
});

test('dashboard shows actual audit change types and actor IDs; item status uses allowed choices', async () => {
  const browser=signedIn({'/api/bootstrap':{...fixture,logs:[{createdAt:'2026-01-01',type:'QuantityChanged',userId:1,quantity:-1,notes:'Used in class'}]}});await browser.settle();assert.match(browser.text(),/QuantityChanged/);assert.match(browser.text(),/Used in class/);await browser.find('nav-inventory').fire('click');await browser.find('add-item').fire('click');assert.equal(browser.find('status').tagName,'select');
});

test('item create and moves obey backend Bulk/Unit contract and exclude server-owned fields', async () => {
  const browser=signedIn({'/api/items/1':{}});await browser.settle();await browser.find('nav-inventory').fire('click');await browser.find('add-item').fire('click');
  assert.equal(browser.find('trackingType').value,'Bulk');await browser.find('dialog-cancel').fire('click');
  await browser.find('move-1').fire('click');await browser.find('dialog-form').fire('submit');await browser.settle();
  const payload=JSON.parse(browser.calls.find(c=>c.url==='/api/items/1').body);assert.equal(payload.id,undefined);assert.equal(payload.version,4);assert.equal(payload.name,'Cable');
});

test('document loads only local external assets under strict CSP and provides a skip link', () => {
  const html=fs.readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  assert.match(html,/Content-Security-Policy/);assert.match(html,/script-src 'self'/);assert.match(html,/style-src 'self'/);
  assert.match(html,/<script[^>]+src="\/app.js"[^>]*type="module"/);assert.match(html,/href="\/styles.css"/);assert.match(html,/href="#main"/);
  assert.doesNotMatch(html,/<script[^>]*>[^<\s]|https?:\/\/|\son\w+=/);
  const css=fs.readFileSync(new URL('../web/styles.css',import.meta.url),'utf8');assert.match(css,/@media/);assert.match(css,/:focus-visible/);
});

test('server forbidden errors stay visible in form and prevent fake success', async () => {
  const browser=signedIn();await browser.settle();await browser.find('nav-inventory').fire('click');await browser.find('add-item').fire('click');await browser.find('dialog-form').fire('submit');await browser.settle();
  assert.ok(browser.find('login-form'));
  assert.match(browser.find('notification').textContent,/Sign in required/);
});

test('admin manages users with role/status filters and profile updates/passwords use dedicated endpoints', async () => {
  const browser=signedIn({'/api/users':{},'/api/users/1':{},'/api/profile':{},'/api/profile/password':{}});await browser.settle();await browser.find('nav-users').fire('click');
  assert.ok(browser.find('user-role'));assert.ok(browser.find('user-status'));await browser.find('add-user').fire('click');assert.equal(browser.find('password').minLength,12);browser.find('firstName').value='Sam';browser.find('password').value='long-password-123';await browser.find('dialog-form').fire('submit');await browser.settle();assert.equal(JSON.parse(browser.calls.find(c=>c.url==='/api/users').body).active,true);
  await browser.find('toggle-user-1').fire('click');await browser.find('dialog-form').fire('submit');await browser.settle();assert.equal(JSON.parse(browser.calls.find(c=>c.url==='/api/users/1').body).active,false);
  await browser.find('nav-profile').fire('click');await browser.find('edit-profile').fire('click');browser.find('firstName').value='Edited';await browser.find('dialog-form').fire('submit');await browser.settle();assert.equal(JSON.parse(browser.calls.find(c=>c.url==='/api/profile').body).firstName,'Edited');
  await browser.find('change-password').fire('click');assert.equal(browser.find('newPassword').minLength,12);browser.find('currentPassword').value='old-password';browser.find('newPassword').value='new-password-123';await browser.find('dialog-form').fire('submit');await browser.settle();assert.equal(JSON.parse(browser.calls.find(c=>c.url==='/api/profile/password').body).newPassword,'new-password-123');
});

test('changing password ends the revoked session and returns to sign in', async () => {
  const browser=signedIn({'/api/profile/password':{ok:true},'/api/bootstrap':fixture});
  await browser.settle();await browser.find('nav-profile').fire('click');
  await browser.find('change-password').fire('click');
  browser.find('currentPassword').value='old-password';
  browser.find('newPassword').value='new-password-123';
  await browser.find('dialog-form').fire('submit');await browser.settle();
  assert.ok(browser.find('login-form'));
  assert.equal(browser.find('nav-dashboard'),undefined);
  assert.equal(browser.find('notification').textContent,'Password changed. Sign in again.');
});

test('deleted inventory retains the request snapshot name',async()=>{
  const browser=signedIn({'/api/bootstrap':{...fixture,items:[],requests:[{id:2,itemId:null,newItemName:'Cable',qty:2,reason:'Replacement',status:'Pending',requestedByName:'Alex Lee'}]}});
  await browser.settle();await browser.find('nav-requests').fire('click');
  assert.match(browser.text(),/2 · Cable/);
});

test('requests support new/existing supply, decision notes and hide review actions from students', async () => {
  const request={id:2,itemId:1,qty:3,status:'Pending',reason:'Class',requestedByName:'Alex Lee'};
  const browser=signedIn({'/api/bootstrap':{...fixture,requests:[request]},'/api/requests':{},'/api/requests/2/decision':{}});await browser.settle();await browser.find('nav-requests').fire('click');
  assert.ok(browser.find('request-search'));assert.ok(browser.find('request-status'));
  await browser.find('add-request').fire('click');browser.find('newItemName').value='Gloves';browser.find('qty').value='3';browser.find('reason').value='Safety';await browser.find('dialog-form').fire('submit');await browser.settle();
  const body=JSON.parse(browser.calls.find(c=>c.url==='/api/requests').body);assert.equal(body.newItemName,'Gloves');assert.equal(body.itemId,undefined);
  await browser.find('approve-request-2').fire('click');browser.find('decisionNotes').value='Budget ready';await browser.find('dialog-form').fire('submit');await browser.settle();
  assert.deepEqual(JSON.parse(browser.calls.find(c=>c.url==='/api/requests/2/decision').body),{status:'Approved',decisionNotes:'Budget ready'});
  const student=signedIn({'/api/bootstrap':{...fixture,user:{...user,role:'Student Worker'},requests:[request]}});await student.settle();await student.find('nav-requests').fire('click');assert.equal(student.find('approve-request-2'),undefined);assert.equal(student.find('nav-users'),undefined);
});

test('groups guard occupied deletion, locations CRUD uses space IDs and shared confirmations', async () => {
  const browser=signedIn({'/api/groups':{},'/api/locations':{}});await browser.settle();
  await browser.find('nav-groups').fire('click');
  assert.equal(browser.find('delete-group-1').disabled,true);
  await browser.find('add-group').fire('click');browser.find('name').value='New group';browser.find('spaceId').value='1';await browser.find('dialog-form').fire('submit');await browser.settle();
  assert.equal(JSON.parse(browser.calls.find(c=>c.url==='/api/groups').body).parentId,null);
  assert.equal(JSON.parse(browser.calls.find(c=>c.url==='/api/groups').body).spaceId,1);
  await browser.find('add-location').fire('click');browser.find('name').value='Bin';await browser.find('dialog-form').fire('submit');await browser.settle();
  assert.equal(JSON.parse(browser.calls.find(c=>c.url==='/api/locations').body).spaceId,1);
  await browser.find('delete-location-1').fire('click');assert.equal(browser.find('dialog-submit').textContent,'Delete permanently');
});

test('inventory opens accessible add/edit/quantity/move forms and saves authoritative mutations', async () => {
  const browser=signedIn({'/api/items':{id:2},'/api/items/1/quantity':{}});await browser.settle();
  await browser.find('nav-inventory').fire('click');
  assert.equal(browser.find('filter-location'),undefined);
  assert.ok(browser.find('filter-space'));
  assert.ok(browser.find('filter-group'));
  assert.ok(browser.find('filter-subgroup'));
  await browser.find('add-item').fire('click');
  assert.equal(browser.find('form-dialog').open,true);
  browser.find('name').value='Battery';browser.find('qty').value='4';
  await browser.find('dialog-form').fire('submit');await browser.settle();
  const request=browser.calls.find(c=>c.url==='/api/items');assert.equal(request.method,'POST');assert.equal(JSON.parse(request.body).name,'Battery');
  assert.ok(browser.calls.filter(c=>c.url==='/api/bootstrap').length>=2);
  await browser.find('quantity-1').fire('click');browser.find('delta').value='-1';await browser.find('dialog-form').fire('submit');await browser.settle();
  const quantity=JSON.parse(browser.calls.find(c=>c.url==='/api/items/1/quantity').body);assert.equal(quantity.version,4);assert.equal(quantity.delta,-1);
  await browser.find('move-1').fire('click');assert.ok(browser.find('locationId'));
});

test('expired sessions present labeled email/password login, authenticated session loads dashboard and logout', async () => {
  const unauth=browserHarness(); await unauth.settle();
  assert.ok(unauth.find('login-form'));
  assert.equal(unauth.find('login-email').type,'email');
  assert.equal(unauth.find('login-password').type,'password');
  const user={id:1,firstName:'Alex',lastName:'Lee',role:'Admin'};
  const browser=browserHarness({'/api/auth/me':{user,csrfToken:'token'},'/api/bootstrap':{user,items:[],groups:[],locations:[],spaces:[],requests:[],users:[],logs:[],dashboard:{totalItems:5}}});
  await browser.settle();
  assert.ok(browser.find('nav-inventory'));
  assert.match(browser.text(),/Dashboard/);
  assert.match(browser.text(),/5/);
  assert.ok(browser.find('logout'));
});

test('inventory filters compose name/id, space, location, hierarchy and stock without mutating data', () => {
  const { filterItems } = load();
  const data = {locations:[{id:1,spaceId:2},{id:2,spaceId:3}], groups:[{id:4,parentId:null,spaceId:2},{id:5,parentId:4,spaceId:null},{id:6,parentId:5,spaceId:null}], items:[{id:10,name:'Cable',locationId:1,groupId:6,qty:2,reorderLevel:3},{id:11,name:'Battery',locationId:2,groupId:4,qty:0,reorderLevel:2}]};
  assert.deepEqual(filterItems(data,{search:'10',space:'2',group:'4',subgroup:'5',stock:'low'}).map(x=>x.id),[10]);
  assert.deepEqual(filterItems(data,{stock:'out'}).map(x=>x.id),[11]);
  assert.equal(filterItems(data,{location:'2',search:'cable'}).length,0);
  assert.equal(data.items.length,2);
});

test('inventory filter options cascade across space, group, and subgroup in any order', () => {
  const { reconcileInventoryFilters, inventoryFilterOptions, filterItems } = load();
  const data = {
    spaces:[{id:1,name:'Makerspace'},{id:2,name:'Project Room'}],
    locations:[{id:1,name:'3D Printer Area',spaceId:1},{id:5,name:'Side Shelves (Project Room)',spaceId:2}],
    groups:[{id:1,name:'3D Printer Area',parentId:null,spaceId:1},{id:2,name:'Filament',parentId:1,spaceId:null},{id:25,name:'Side Shelves (Project Room)',parentId:null,spaceId:2},{id:26,name:'Pressure measurement sets',parentId:25,spaceId:null}],
    items:[{id:1,name:'PLA',groupId:2,locationId:1,qty:3,reorderLevel:1},{id:2,name:'Gauge',groupId:26,locationId:5,qty:1,reorderLevel:0}]
  };
  const makersGroups=inventoryFilterOptions(data,{space:'1'}).group.map(x=>String(x[0])).filter(Boolean);
  assert.ok(makersGroups.includes('1'));
  assert.ok(!makersGroups.includes('25'));
  const projectOnly=inventoryFilterOptions(data,reconcileInventoryFilters(data,{space:'1',group:'25'}));
  assert.equal(projectOnly.values.group,'');
  assert.deepEqual(filterItems(data,{space:'1',group:'25'}).map(x=>x.id),[]);
  const fromSubgroup=reconcileInventoryFilters(data,{subgroup:'26'});
  assert.equal(fromSubgroup.space,'2');
  assert.equal(fromSubgroup.group,'25');
  assert.deepEqual(filterItems(data,fromSubgroup).map(x=>x.id),[2]);
  const impossible=reconcileInventoryFilters(data,{space:'1',subgroup:'2'});
  assert.equal(impossible.space,'1');
  assert.equal(impossible.group,'1');
  assert.deepEqual(filterItems(data,{space:'1',group:'25',subgroup:'2'}).map(x=>x.id),[]);
});

test('inventory filter controls reconcile space, group, and subgroup selections in the UI', async () => {
  const filterFixture = {
    ...fixture,
    items: [
      { id: 1, name: 'PLA', groupId: 11, locationId: 1, qty: 3, reorderLevel: 1, version: 1 },
      { id: 2, name: 'Gauge', groupId: 12, locationId: 5, qty: 1, reorderLevel: 0, version: 1 }
    ],
    groups: [
      { id: 1, name: '3D Printer Area', parentId: null, spaceId: 1 },
      { id: 11, name: 'Filament', parentId: 1, spaceId: null },
      { id: 10, name: 'Side Shelves (Project Room)', parentId: null, spaceId: 2 },
      { id: 12, name: 'Pressure measurement sets', parentId: 10, spaceId: null }
    ],
    locations: [
      { id: 1, name: '3D Printer Area', spaceId: 1 },
      { id: 5, name: 'Side Shelves (Project Room)', spaceId: 2 }
    ]
  };
  const browser = signedIn({ '/api/bootstrap': filterFixture });
  await browser.settle();
  await browser.find('nav-inventory').fire('click');
  await browser.settle();
  const space = browser.find('filter-space');
  const group = browser.find('filter-group');
  const subgroup = browser.find('filter-subgroup');
  space.value = '1';
  await space.fire('change');
  await browser.settle();
  assert.ok(!group.children.some(o => String(o.value) === '10'));
  group.value = '1';
  subgroup.value = '11';
  await subgroup.fire('change');
  await browser.settle();
  assert.equal(space.value, '1');
  assert.equal(group.value, '1');
  assert.match(browser.text(), /1 matching items/);
  subgroup.value = '12';
  await subgroup.fire('change');
  await browser.settle();
  assert.equal(space.value, '2');
  assert.equal(group.value, '10');
  assert.match(browser.text(), /1 matching items/);
  assert.match(browser.text(), /Gauge/);
  space.value = '1';
  await space.fire('change');
  await browser.settle();
  assert.equal(group.value, '');
  assert.equal(subgroup.value, '');
  assert.match(browser.text(), /1 matching items/);
  assert.match(browser.text(), /PLA/);
  assert.doesNotMatch(browser.text(), /Gauge/);
});

test('add group dialog defaults to a valid space choice', async () => {
  const browser = signedIn({ '/api/groups': {} });
  await browser.settle();
  await browser.find('nav-groups').fire('click');
  await browser.find('add-group').fire('click');
  const space = browser.find('spaceId');
  assert.ok(space.children.some(o => String(o.value) === '1'));
  assert.equal(space.value, '1');
  assert.ok(!space.children.some(o => String(o.value) === ''));
});

test('groups and locations UI show Side Shelves with Project Room label from bootstrap data', async () => {
  const browser=signedIn();await browser.settle();
  await browser.find('nav-groups').fire('click');
  assert.match(browser.text(),/Side Shelves \(Project Room\)/);
});

test('role boundaries and occupied hierarchy guards do not rely on local role selection', () => {
  const { canReview, canDeleteGroup, descendants } = load();
  assert.equal(canReview({role:'Student Worker'}),false);
  assert.equal(canReview({role:'Full-time Lab Worker'}),true);
  assert.equal(canReview({role:'Admin'}),true);
  const groups=[{id:1,parentId:null},{id:2,parentId:1},{id:3,parentId:2}];
  assert.deepEqual([...descendants(groups,1)],[1,2,3]);
  assert.equal(canDeleteGroup({groups,items:[{groupId:3}]},1),false);
  assert.equal(canDeleteGroup({groups,items:[]},1),false);
  assert.equal(canDeleteGroup({groups,items:[]},3),true);
});

test('API sends same-origin credentials and CSRF for mutations, not reads', async () => {
  const { createApi } = load();
  const calls = [];
  const api = createApi(async (url, options) => { calls.push({url, ...options}); return {ok:true, status:200, json:async()=>({ok:true})}; }, () => 'csrf-123');
  await api('/api/bootstrap');
  await api('/api/items', 'POST', {name:'Cable'});
  assert.equal(calls[0].credentials, 'same-origin');
  assert.equal(calls[0].headers['X-CSRF-Token'], undefined);
  assert.equal(calls[1].headers['X-CSRF-Token'], 'csrf-123');
  assert.deepEqual(JSON.parse(calls[1].body), {name:'Cable'});
});

test('API preserves server errors and status for forbidden or expired sessions', async () => {
  const { createApi } = load();
  for (const status of [401,403,409]) {
    const api = createApi(async()=>({ok:false,status,json:async()=>({error:'Server explanation'})}),()=>null);
    await assert.rejects(api('/api/items'), error => error.message === 'Server explanation' && error.status === status);
  }
});

test('formatDateTime renders dd/mm/yyyy HH:mm for supply request timestamps', () => {
  const { formatDateTime } = load();
  assert.match(formatDateTime('2026-06-15T14:30:00.000Z'),/^\d{2}\/\d{2}\/2026 \d{2}:\d{2}$/);
  assert.equal(formatDateTime(''), '—');
});

test('supply requests show formatted createdAt and decidedAt timestamps', async () => {
  const browser = signedIn({
    '/api/bootstrap': {
      ...fixture,
      requests: [{
        id: 2, itemId: 1, qty: 2, status: 'Approved', reason: 'Class',
        requestedByName: 'Alex Lee', createdAt: '2026-01-10T09:15:00.000Z',
        decidedByName: 'Alex Lee', decidedAt: '2026-01-12T16:45:00.000Z', decisionNotes: 'OK'
      }]
    }
  });
  await browser.settle();
  await browser.find('nav-requests').fire('click');
  assert.match(browser.text(), /10\/01\/2026/);
  assert.match(browser.text(), /12\/01\/2026/);
});

test('item use form limits quantity to on-hand stock and posts usage mutations', async () => {
  const browser = signedIn({ '/api/usage': { id: 9 } });
  await browser.settle();
  await browser.find('nav-usage').fire('click');
  await browser.find('add-usage').fire('click');
  const qty = browser.find('qty');
  assert.equal(Number(qty.max), 2);
  browser.find('itemId').value = '1';
  await browser.find('itemId').fire('change');
  browser.find('usageType').value = 'tool';
  browser.find('givenAt').value = '2026-03-01T10:00';
  browser.find('expectedReturnAt').value = '2026-03-08T10:00';
  browser.find('compensation').value = 'N/A';
  browser.find('qty').value = '2';
  await browser.find('dialog-form').fire('submit');
  await browser.settle();
  const body = JSON.parse(browser.calls.find(c => c.url === '/api/usage').body);
  assert.equal(body.itemId, 1);
  assert.equal(body.qty, 2);
  assert.equal(body.usageType, 'tool');
  assert.ok(body.givenAt.includes('2026-03-01'));
});

test('usage tracker page renders rankings, return history and low-stock intervals', async () => {
  const browser = signedIn({
    '/api/bootstrap': {
      ...fixture,
      usageTracker: {
        rankings: [{ itemId: 1, itemName: 'Cable', totalQty: 7 }],
        returnHistory: [{ id: 3, itemName: 'Drill', givenAt: '2026-02-01T08:00:00.000Z', actualReturnAt: '2026-02-03T08:00:00.000Z', durationMs: 172800000 }],
        lowStockIntervals: [{ id: 1, itemId: 1, itemName: 'Cable', startedAt: '2026-02-10T12:00:00.000Z', endedAt: null, durationMs: 3600000 }]
      }
    }
  });
  await browser.settle();
  await browser.find('nav-usage-tracker').fire('click');
  assert.match(browser.text(), /Cable/);
  assert.match(browser.text(), /7/);
  assert.match(browser.text(), /Drill/);
  assert.match(browser.text(), /ongoing/i);
});

test('students see usage records without reviewer return or paid controls', async () => {
  const record = { id: 4, itemId: 1, itemName: 'Cable', qty: 1, usageType: 'tool', status: 'Open', submittedBy: 2, submittedByName: 'Sam Student', givenAt: '2026-03-01T10:00:00.000Z', expectedReturnAt: '2026-03-08T10:00:00.000Z' };
  const student = signedIn({
    '/api/bootstrap': {
      ...fixture,
      user: { ...user, id: 2, role: 'Student Worker' },
      usageRecords: [record]
    }
  });
  await student.settle();
  await student.find('nav-usage').fire('click');
  assert.equal(student.find('mark-returned-4'), undefined);
  assert.equal(student.find('mark-paid-4'), undefined);
  const staff = signedIn({ '/api/bootstrap': { ...fixture, usageRecords: [record] }, '/api/usage/4/return': {} });
  await staff.settle();
  await staff.find('nav-usage').fire('click');
  assert.ok(staff.find('mark-returned-4'));
});

test('item use form toggles compensation amount visibility, enablement, and requiredness by use type', async () => {
  const css = fs.readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\[hidden\]\s*\{[^}]*display\s*:\s*none/i);

  const browser = signedIn();
  await browser.settle();
  await browser.find('nav-usage').fire('click');
  await browser.find('add-usage').fire('click');

  const wrap = name => browser.find(name).parent;
  const syncComp = async value => {
    browser.find('compensation').value = value;
    await browser.find('compensation').fire('change');
  };
  const syncType = async value => {
    browser.find('usageType').value = value;
    await browser.find('usageType').fire('change');
  };

  assert.equal(wrap('expectedReturnAt').hidden, true);
  assert.equal(browser.find('expectedReturnAt').disabled, true);
  assert.equal(browser.find('expectedReturnAt').required, false);
  assert.equal(wrap('compensation').hidden, false);
  assert.equal(browser.find('compensation').disabled, false);
  assert.equal(wrap('compensationAmount').hidden, true);
  assert.equal(browser.find('compensationAmount').disabled, true);
  assert.equal(browser.find('compensationAmount').required, false);

  await syncComp('Yes');
  assert.equal(wrap('compensationAmount').hidden, false);
  assert.equal(browser.find('compensationAmount').disabled, false);
  assert.equal(browser.find('compensationAmount').required, true);
  assert.equal(browser.find('compensationAmount').step, 0.01);
  assert.equal(browser.find('compensationAmount').min, 0.01);

  await syncComp('No');
  assert.equal(wrap('compensationAmount').hidden, true);
  assert.equal(browser.find('compensationAmount').disabled, true);
  assert.equal(browser.find('compensationAmount').required, false);
  assert.equal(browser.find('compensationAmount').value, '');

  await syncType('tool');
  assert.equal(wrap('expectedReturnAt').hidden, false);
  assert.equal(browser.find('expectedReturnAt').disabled, false);
  assert.equal(browser.find('expectedReturnAt').required, true);
  assert.equal(wrap('compensation').hidden, true);
  assert.equal(browser.find('compensation').disabled, true);
  assert.equal(wrap('compensationAmount').hidden, true);
  assert.equal(browser.find('compensationAmount').disabled, true);
  assert.equal(browser.find('compensationAmount').required, false);
});

test('item use form posts compensation amount for material Yes and omits it for No', async () => {
  const browser = signedIn({ '/api/usage': { id: 11 } });
  await browser.settle();
  await browser.find('nav-usage').fire('click');
  await browser.find('add-usage').fire('click');
  browser.find('itemId').value = '1';
  await browser.find('itemId').fire('change');
  browser.find('givenAt').value = '2026-04-01T09:00';

  browser.find('compensation').value = 'Yes';
  await browser.find('compensation').fire('change');
  browser.find('compensationAmount').value = '12.50';
  browser.find('qty').value = '1';
  await browser.find('dialog-form').fire('submit');
  await browser.settle();
  let body = JSON.parse(browser.calls.find(c => c.url === '/api/usage').body);
  assert.equal(body.compensation, 'Yes');
  assert.equal(body.compensationAmount, 12.5);
  assert.equal(body.expectedReturnAt, undefined);

  await browser.find('add-usage').fire('click');
  browser.find('itemId').value = '1';
  await browser.find('itemId').fire('change');
  browser.find('givenAt').value = '2026-04-02T09:00';
  browser.find('compensation').value = 'Yes';
  await browser.find('compensation').fire('change');
  browser.find('compensationAmount').value = '9.99';
  browser.find('compensation').value = 'No';
  await browser.find('compensation').fire('change');
  browser.find('qty').value = '1';
  await browser.find('dialog-form').fire('submit');
  await browser.settle();
  body = JSON.parse(browser.calls.filter(c => c.url === '/api/usage').pop().body);
  assert.equal(body.compensation, 'No');
  assert.equal(body.compensationAmount, undefined);
});

test('usage activity aggregation uses UTC day week and month keys with zero-filled windows', () => {
  const { USAGE_CHART_TIMEZONE, usagePeriodKey, aggregateUsageActivity } = load();
  assert.equal(USAGE_CHART_TIMEZONE, 'UTC');
  assert.equal(usagePeriodKey('2026-04-05T23:59:00.000Z', 'day'), '2026-04-05');
  assert.equal(usagePeriodKey('2026-04-06T00:30:00.000Z', 'week'), '2026-W15');
  assert.equal(usagePeriodKey('2026-04-05T12:00:00.000Z', 'week'), '2026-W14');
  assert.equal(usagePeriodKey('2026-03-31T12:00:00.000Z', 'month'), '2026-03');

  const now = Date.parse('2026-04-15T12:00:00.000Z');
  const records = [
    { qty: 3, status: 'Closed', givenAt: '2026-04-10T10:00:00.000Z' },
    { qty: 2, status: 'Returned', givenAt: '2026-04-10T14:00:00.000Z', actualReturnAt: '2026-04-12T10:00:00.000Z' },
    { qty: 1, status: 'Paid', givenAt: '2026-04-10T11:00:00.000Z', paidAt: '2026-04-13T09:00:00.000Z' }
  ];
  const daily = aggregateUsageActivity(records, 'day', now);
  assert.equal(daily.timezone, 'UTC');
  assert.equal(daily.unit, 'items');
  assert.ok(daily.rows.length >= 14);
  const apr10 = daily.rows.find(r => r.period === '2026-04-10');
  assert.equal(apr10.given, 6);
  assert.equal(apr10.returned, 0);
  assert.equal(apr10.paid, 0);
  const apr12 = daily.rows.find(r => r.period === '2026-04-12');
  assert.equal(apr12.given, 0);
  assert.equal(apr12.returned, 2);
  const apr13 = daily.rows.find(r => r.period === '2026-04-13');
  assert.equal(apr13.paid, 1);
  assert.equal(apr13.given, 0);
  const idle = daily.rows.find(r => r.period === '2026-04-14');
  assert.equal(idle.given + idle.returned + idle.paid, 0);
});

test('usage tracker graph renders accessible chart, data table, and grouping control', async () => {
  const browser = signedIn({
    '/api/bootstrap': {
      ...fixture,
      usageRecords: [
        { id: 1, qty: 2, status: 'Returned', givenAt: '2026-04-01T10:00:00.000Z', actualReturnAt: '2026-04-08T10:00:00.000Z', usageType: 'tool', itemName: 'Drill' },
        { id: 2, qty: 1, status: 'Paid', givenAt: '2026-04-01T11:00:00.000Z', paidAt: '2026-04-10T09:00:00.000Z', usageType: 'material', itemName: 'Filament' }
      ]
    }
  });
  await browser.settle();
  await browser.find('nav-usage-tracker').fire('click');
  assert.ok(browser.find('usage-activity-chart'));
  assert.equal(browser.find('usage-activity-chart').getAttribute('role'), 'img');
  assert.match(browser.find('usage-activity-chart').getAttribute('aria-label'), /UTC/i);
  assert.ok(browser.find('usage-activity-table'));
  assert.ok(browser.find('usage-activity-grouping'));
  assert.match(browser.text(), /Given out/i);
  assert.match(browser.text(), /Reimbursed/i);
  assert.match(browser.text(), /items/);
  const css = fs.readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.usage-activity-chart/);
});

test('usage tracker graph switches daily weekly and monthly rendering', async () => {
  const browser = signedIn({
    '/api/bootstrap': {
      ...fixture,
      usageRecords: [{ id: 1, qty: 1, status: 'Closed', givenAt: '2026-04-01T10:00:00.000Z', usageType: 'material', itemName: 'Cable' }]
    }
  });
  await browser.settle();
  await browser.find('nav-usage-tracker').fire('click');
  const before = browser.find('usage-activity-chart').attrs['aria-label'];
  browser.find('usage-activity-grouping').value = 'week';
  await browser.find('usage-activity-grouping').fire('change');
  await browser.settle();
  const after = browser.find('usage-activity-chart').attrs['aria-label'];
  assert.notEqual(before, after);
  browser.find('usage-activity-grouping').value = 'month';
  await browser.find('usage-activity-grouping').fire('change');
  await browser.settle();
  assert.match(browser.find('usage-activity-chart').attrs['aria-label'], /month/i);
});

test('usage tracker graph empty state shows zero-filled UTC periods without errors', async () => {
  const browser = signedIn({ '/api/bootstrap': { ...fixture, usageRecords: [] } });
  await browser.settle();
  await browser.find('nav-usage-tracker').fire('click');
  assert.ok(browser.find('usage-activity-chart'));
  assert.match(browser.find('usage-activity-empty').textContent, /no activity/i);
  assert.ok(browser.find('usage-activity-table'));
});

test('usage tracker chart uses SVG class attribute without throwing like Chromium', async () => {
  const browser = signedIn();
  await browser.settle();
  await browser.find('nav-usage-tracker').fire('click');
  const chart = browser.find('usage-activity-chart');
  assert.ok(chart);
  assert.equal(chart.getAttribute('class'), 'usage-activity-chart');
  assert.match(browser.text(), /Most used items/);
  assert.match(browser.text(), /Return history/);
});

test('usage tracker chart renders vertical Items axis with ticks, grid lines, and bar heights aligned to scale', async () => {
  const day = offset => new Date(Date.now() - offset * 86400000).toISOString();
  const browser = signedIn({
    '/api/bootstrap': {
      ...fixture,
      usageRecords: [
        { id: 1, qty: 2, status: 'Closed', givenAt: day(5), usageType: 'tool', itemName: 'Drill' },
        { id: 2, qty: 1, status: 'Returned', givenAt: day(8), actualReturnAt: day(2), usageType: 'material', itemName: 'Filament' }
      ]
    }
  });
  await browser.settle();
  await browser.find('nav-usage-tracker').fire('click');

  assert.ok(chartNodesByClass(browser, 'usage-activity-y-axis-label').some(n => n.tagName === 'text' && n.textContent === 'Items'));
  const tickTexts = chartNodesByClass(browser, 'usage-activity-y-tick').filter(n => n.tagName === 'text');
  const tickValues = tickTexts.map(n => Number(n.textContent)).sort((a, b) => a - b);
  assert.deepEqual(tickValues, [0, 1, 2]);

  const gridLines = chartNodesByClass(browser, 'usage-activity-y-grid').filter(n => n.tagName === 'line');
  assert.equal(gridLines.length, tickValues.length);

  const innerH = 220 - 16 - 42;
  const axisMax = 2;
  const scaleY = v => innerH - (v / axisMax) * innerH;
  const ticksByValue = Object.fromEntries(tickTexts.map(n => [Number(n.textContent), Number(n.getAttribute('y'))]));
  assert.equal(ticksByValue[2], scaleY(2) + 3);
  assert.equal(ticksByValue[0], scaleY(0) + 3);

  const bars = usageChartDescendants(browser).filter(n => n.tagName === 'rect');
  const tallest = bars.reduce((best, bar) => Math.max(best, Number(bar.getAttribute('height'))), 0);
  assert.equal(tallest, innerH);
  const peakBar = bars.find(bar => Number(bar.getAttribute('height')) === innerH);
  assert.ok(peakBar);
  assert.equal(Number(peakBar.getAttribute('y')), scaleY(2));
  const topGrid = gridLines.find(line => Number(line.getAttribute('y1')) === scaleY(2));
  assert.ok(topGrid);
  const xAxis = chartNodesByClass(browser, 'usage-activity-x-axis')[0];
  assert.equal(topGrid.getAttribute('x2'), xAxis.getAttribute('x2'));
});

test('usage tracker chart y-axis shows 0 and 1 ticks when window is all zeros', async () => {
  const browser = signedIn({ '/api/bootstrap': { ...fixture, usageRecords: [] } });
  await browser.settle();
  await browser.find('nav-usage-tracker').fire('click');

  const tickValues = chartNodesByClass(browser, 'usage-activity-y-tick')
    .filter(n => n.tagName === 'text')
    .map(n => Number(n.textContent))
    .sort((a, b) => a - b);
  assert.deepEqual(tickValues, [0, 1]);
  assert.ok(chartNodesByClass(browser, 'usage-activity-y-axis-label').length >= 1);
});

test('usage tracker chart y-axis uses rounded ticks for larger counts', async () => {
  const day = offset => new Date(Date.now() - offset * 86400000).toISOString();
  const browser = signedIn({
    '/api/bootstrap': {
      ...fixture,
      usageRecords: [
        { id: 1, qty: 12, status: 'Closed', givenAt: day(2), usageType: 'material', itemName: 'Bulk filament' }
      ]
    }
  });
  await browser.settle();
  await browser.find('nav-usage-tracker').fire('click');

  const tickValues = chartNodesByClass(browser, 'usage-activity-y-tick')
    .filter(n => n.tagName === 'text')
    .map(n => Number(n.textContent))
    .sort((a, b) => a - b);
  assert.deepEqual(tickValues, [0, 5, 10, 15]);
});

test('usage tracker chart y-axis renders for daily weekly and monthly groupings', async () => {
  const browser = signedIn({
    '/api/bootstrap': {
      ...fixture,
      usageRecords: [{ id: 1, qty: 1, status: 'Closed', givenAt: '2026-04-01T10:00:00.000Z', usageType: 'material', itemName: 'Cable' }]
    }
  });
  await browser.settle();
  await browser.find('nav-usage-tracker').fire('click');

  const assertYAxis = () => {
    assert.ok(chartNodesByClass(browser, 'usage-activity-y-axis-label').some(n => n.textContent === 'Items'));
    assert.ok(chartNodesByClass(browser, 'usage-activity-y-tick').length >= 2);
    assert.ok(chartNodesByClass(browser, 'usage-activity-y-grid').length >= 2);
    assert.ok(chartNodesByClass(browser, 'usage-activity-y-axis').length >= 1);
  };
  assertYAxis();

  browser.find('usage-activity-grouping').value = 'week';
  await browser.find('usage-activity-grouping').fire('change');
  await browser.settle();
  assertYAxis();

  browser.find('usage-activity-grouping').value = 'month';
  await browser.find('usage-activity-grouping').fire('change');
  await browser.settle();
  assertYAxis();
});
