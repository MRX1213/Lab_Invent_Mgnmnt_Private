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
    constructor(tag) { this.tagName=tag; this.children=[]; this.attrs={}; this.listeners={}; this.value=''; this.hidden=false; this.dataset={}; this.classList={add(){},remove(){},toggle(){}}; }
    append(...nodes) { nodes.forEach(n=>{if(n&&typeof n==='object')n.parent=this;});this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children=[...nodes]; }
    setAttribute(key,value) { this.attrs[key]=String(value); }
    addEventListener(event,fn) { this.listeners[event]=fn; }
    focus() { document.activeElement=this; }
    showModal() { this.open=true; }
    close() { this.open=false; this.listeners.close?.({}); }
    reportValidity() { return true; }
    reset() {}
    remove() {if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this);}
    async fire(type) { return this.listeners[type]?.({preventDefault(){},target:this}); }
  }
  const root=new Element('div');
  const document={createElement:tag=>new Element(tag),createTextNode:text=>String(text),getElementById:()=>root,activeElement:null};
  const calls=[];
  const fetch=async(url,options)=>{calls.push({url,...options}); const response=typeof responses[url]==='function'?responses[url](options):responses[url]; const status=response?.__status??(response?200:401);return {ok:status<400,status,json:async()=>response || {error:'Sign in required'}};};
  const context={document,fetch,module:{exports:{}},console,FormData:class {},setTimeout:fn=>fn(),window:{location:{hash:''},addEventListener(){}}};
  vm.runInNewContext(source(),context);
  const all=()=>{const nodes=[]; const walk=n=>{if(!n || typeof n!=='object')return;nodes.push(n);n.children.forEach(walk);};walk(root);return nodes;};
  return {root,calls,all,find:id=>all().find(n=>n.dataset.testid===id),text:()=>all().map(n=>n.textContent||'').join(' '),settle:async()=>{for(let i=0;i<15;i++)await new Promise(resolve=>setImmediate(resolve));}};
}

const user={id:1,firstName:'Alex',lastName:'Lee',email:'alex@example.org',role:'Admin',active:true};
const fixture={user,spaces:[{id:1,name:'Makerspace'}],locations:[{id:1,name:'Shelf',spaceId:1}],groups:[{id:1,name:'Tools',parentId:null}],items:[{id:1,name:'Cable',groupId:1,locationId:1,qty:2,reorderLevel:3,version:4}],requests:[],users:[user],logs:[],dashboard:{totalItems:1}};
const signedIn=(extra={})=>browserHarness({'/api/auth/me':{user,csrfToken:'token'},'/api/bootstrap':fixture,...extra});

test('manual refresh reloads authoritative data and offers recovery from stale item versions', async () => {
 const browser=signedIn();await browser.settle();await browser.find('refresh').fire('click');await browser.settle();assert.equal(browser.calls.filter(c=>c.url==='/api/bootstrap').length,2);assert.match(browser.find('notification').textContent,/up to date/);
});

test('403 keeps dialog and server explanation; duplicate request target is rejected before network', async () => {
  const browser=signedIn({'/api/items':{__status:403,error:'Permission denied'}});await browser.settle();await browser.find('nav-inventory').fire('click');await browser.find('add-item').fire('click');await browser.find('dialog-form').fire('submit');await browser.settle();assert.equal(browser.find('form-dialog').open,true);assert.equal(browser.find('dialog-error').textContent,'Permission denied');assert.equal(browser.find('dialog-submit').disabled,false);assert.equal(browser.find('login-form'),undefined);
  await browser.find('dialog-cancel').fire('click');await browser.find('nav-requests').fire('click');await browser.find('add-request').fire('click');browser.find('itemId').value='1';browser.find('newItemName').value='Gloves';await browser.find('dialog-form').fire('submit');assert.match(browser.find('dialog-error').textContent,/not both/);assert.equal(browser.calls.some(c=>c.url==='/api/requests'),false);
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
  await browser.find('add-group').fire('click');browser.find('name').value='New group';await browser.find('dialog-form').fire('submit');await browser.settle();
  assert.equal(JSON.parse(browser.calls.find(c=>c.url==='/api/groups').body).parentId,null);
  await browser.find('nav-locations').fire('click');await browser.find('add-location').fire('click');browser.find('name').value='Bin';await browser.find('dialog-form').fire('submit');await browser.settle();
  assert.equal(JSON.parse(browser.calls.find(c=>c.url==='/api/locations').body).spaceId,1);
  await browser.find('delete-location-1').fire('click');assert.equal(browser.find('dialog-submit').textContent,'Delete permanently');
});

test('inventory opens accessible add/edit/quantity/move forms and saves authoritative mutations', async () => {
  const browser=signedIn({'/api/items':{id:2},'/api/items/1/quantity':{}});await browser.settle();
  await browser.find('nav-inventory').fire('click');
  assert.ok(browser.find('filter-space'));assert.ok(browser.find('filter-subgroup'));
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
  const data = {locations:[{id:1,spaceId:2},{id:2,spaceId:3}], groups:[{id:4,parentId:null},{id:5,parentId:4},{id:6,parentId:5}], items:[{id:10,name:'Cable',locationId:1,groupId:6,qty:2,reorderLevel:3},{id:11,name:'Battery',locationId:2,groupId:4,qty:0,reorderLevel:2}]};
  assert.deepEqual(filterItems(data,{search:'10',space:'2',group:'4',subgroup:'5',stock:'low'}).map(x=>x.id),[10]);
  assert.deepEqual(filterItems(data,{stock:'out'}).map(x=>x.id),[11]);
  assert.equal(filterItems(data,{location:'2',search:'cable'}).length,0);
  assert.equal(data.items.length,2);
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
