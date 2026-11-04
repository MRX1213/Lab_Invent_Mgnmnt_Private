'use strict';

  function createApi(fetcher, token) {
    return async function api(url, method = 'GET', body) {
      const headers = { Accept: 'application/json' };
      if (method !== 'GET') {
        headers['Content-Type'] = 'application/json';
        if (token()) headers['X-CSRF-Token'] = token();
      }
      const response = await fetcher(url, { method, headers, credentials: 'same-origin', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) { const error = new Error(result.error || 'The request could not be completed.'); error.status = response.status; throw error; }
      return result;
    };
  }
  function descendants(groups, id) {
    const ids = new Set([Number(id)]);
    let size;
    do { size = ids.size; groups.forEach(g => { if (g.parentId !== null && ids.has(Number(g.parentId))) ids.add(Number(g.id)); }); } while (size !== ids.size);
    return ids;
  }
  const canReview = user => ['Admin', 'Full-time Lab Worker'].includes(user?.role);
  const canDeleteGroup = (data, id) => descendants(data.groups, id).size === 1 && !data.items.some(item => Number(item.groupId) === Number(id));
  function filterItems(data, filters = {}) {
    const group = filters.group ? descendants(data.groups, filters.group) : null;
    const subgroup = filters.subgroup ? descendants(data.groups, filters.subgroup) : null;
    const query = (filters.search || '').trim().toLowerCase();
    return data.items.filter(item => {
      const location = data.locations.find(l => Number(l.id) === Number(item.locationId));
      return (!query || String(item.id).includes(query) || item.name.toLowerCase().includes(query)) &&
        (!filters.space || String(location?.spaceId) === String(filters.space)) &&
        (!filters.location || String(item.locationId) === String(filters.location)) &&
        (!group || group.has(Number(item.groupId))) && (!subgroup || subgroup.has(Number(item.groupId))) &&
        (!filters.stock || (filters.stock === 'out' ? item.qty === 0 : item.qty > 0 && item.qty <= item.reorderLevel));
    });
  }
  export { createApi, descendants, canReview, canDeleteGroup, filterItems };

if (typeof document !== 'undefined') startApp();

function startApp() {
  const root = document.getElementById('app');
  let token = '', data = null, page = 'dashboard';
  const api = createApi(fetch, () => token);
  const el = (tag, text, props = {}) => {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    Object.entries(props).forEach(([key,value]) => {
      if (key === 'testid') node.dataset.testid = value;
      else if (key.startsWith('aria-') || key === 'role') node.setAttribute(key,value);
      else node[key] = value;
    });
    return node;
  };
  const button = (text, action, id, className = '') => { const node=el('button',text,{type:'button',className,testid:id}); node.addEventListener('click',action); return node; };
  const status = el('p','',{role:'status','aria-live':'polite',className:'notice',testid:'notification'});
  let content;
  function notify(message, error = false) { status.textContent=message; status.className=error?'notice error':'notice'; }
  function fail(error) { if(error.status===401) {data=null;token='';login();} notify(error.message,true); }
  async function refresh() { data=await api('/api/bootstrap'); shell(); }
  async function mutate(url,method,body) { await api(url,method,body); await refresh(); notify('Changes saved.'); }
  function field(name,label,type='text',value='',options={}) {
    const wrap=el('label',label,{className:'field'});
    const input=el(type==='textarea'?'textarea':type==='select'?'select':'input',undefined,{name,id:name,testid:name,...(type==='select'||type==='textarea'?{}:{type}),...options});
    if(type==='select') (options.choices||[]).forEach(([v,t])=>input.append(el('option',t,{value:String(v)})));
    input.value=String(value??''); wrap.append(input); return {wrap,input};
  }
  function login() {
    root.replaceChildren();
    const box=el('main',undefined,{className:'login'});
    box.append(el('p','LAB / INVENTORY',{className:'eyebrow'}),el('h1','Sign in'),el('p','Use your lab account to manage inventory and supply requests.'));
    const form=el('form',undefined,{testid:'login-form'});
    const email=field('login-email','Email','email','',{required:true,autocomplete:'username'});
    const password=field('login-password','Password','password','',{required:true,autocomplete:'current-password'});
    const submit=el('button','Sign in',{type:'submit',testid:'login-submit'});
    form.append(email.wrap,password.wrap,submit);
    form.addEventListener('submit',async event=>{event.preventDefault(); if(!form.reportValidity())return; submit.disabled=true;notify('Signing in…');try{const auth=await api('/api/auth/login','POST',{email:email.input.value,password:password.input.value});token=auth.csrfToken;await refresh();notify('Signed in.');}catch(error){fail(error);}finally{submit.disabled=false;}});
    box.append(form,el('p','Need a password reset? Contact your administrator. Self-service reset is not available yet.',{className:'muted'}),status);root.append(box);
  }
  function shell() {
    root.replaceChildren();
    const header=el('header',undefined,{className:'topbar'});
    header.append(el('div','LAB / INVENTORY',{className:'brand'}),el('span',`${data.user.firstName} ${data.user.lastName} · ${data.user.role}`,{className:'identity'}),button('Sign out',async()=>{try{await api('/api/auth/logout','POST',{});token='';data=null;login();notify('Signed out.');}catch(error){fail(error);}},'logout','secondary'));
    header.append(button('Refresh',async()=>{notify('Refreshing…');try{await refresh();notify('Workspace is up to date.');}catch(error){fail(error);}},'refresh','secondary'));
    const nav=el('nav',undefined,{'aria-label':'Main navigation',className:'navigation'});
    const pages=[['dashboard','Dashboard'],['inventory','Inventory'],['groups','Groups'],['locations','Locations'],['requests','Supply requests'],...(data.user.role==='Admin'?[['users','User management']]:[]),['profile','Profile']];
    if(!pages.some(([id])=>id===page))page='dashboard';
    pages.forEach(([id,label])=>{const b=button(label,()=>{page=id;shell();content.focus();},`nav-${id}`);if(id===page)b.setAttribute('aria-current','page');nav.append(b);});
    content=el('main',undefined,{id:'main',tabIndex:-1,className:'main'});
    root.append(header,nav,status,content);
    renderPage();
  }
  function heading(title,description,action) { const row=el('div',undefined,{className:'page-heading'});const copy=el('div');copy.append(el('h1',title),el('p',description,{className:'muted'}));row.append(copy);if(action)row.append(action);content.append(row); }
  function table(headers,rows) {
    const wrap=el('div',undefined,{className:'table-wrap'}), t=el('table'),head=el('thead'),tr=el('tr');headers.forEach(h=>tr.append(el('th',h,{scope:'col'})));head.append(tr);t.append(head);const body=el('tbody');
    rows.forEach(cells=>{const row=el('tr');cells.forEach(cell=>{const td=el('td');if(cell && typeof cell==='object')td.append(cell);else td.textContent=String(cell??'—');row.append(td);});body.append(row);});
    t.append(body);wrap.append(t);if(!rows.length)wrap.append(el('p','No matching records.',{className:'empty'}));return wrap;
  }
  const actions = (...buttons) => { const wrap=el('div',undefined,{className:'actions'});wrap.append(...buttons);return wrap; };
  const name = (list,id) => list.find(x=>String(x.id)===String(id))?.name || '—';
  function formDialog(title, specs, save, submitLabel='Save changes', description='') {
    const previous=document.activeElement;
    const dialog=el('dialog',undefined,{testid:'form-dialog','aria-labelledby':'dialog-title'});
    const form=el('form',undefined,{testid:'dialog-form'});
    form.append(el('h2',title,{id:'dialog-title'}));if(description)form.append(el('p',description));
    const controls={};
    specs.forEach(spec=>{const f=field(spec.name,spec.label,spec.type||'text',spec.value??'',{required:spec.required!==false,...spec.options});controls[spec.name]=f.input;form.append(f.wrap);});
    const error=el('p','',{role:'alert',className:'error',testid:'dialog-error'});
    const submit=el('button',submitLabel,{type:'submit',testid:'dialog-submit'});
    const cancel=button('Cancel',()=>dialog.close(),'dialog-cancel','secondary');
    form.append(error,actions(submit,cancel));dialog.append(form);root.append(dialog);
    dialog.addEventListener('close',()=>{dialog.remove();previous?.focus();});
    form.addEventListener('submit',async event=>{event.preventDefault();if(!form.reportValidity())return;submit.disabled=true;cancel.disabled=true;dialog.setAttribute('aria-busy','true');error.textContent='Saving…';
      try { const values={};specs.forEach(spec=>{const value=controls[spec.name].value;values[spec.name]=spec.type==='number'?Number(value):value;});await save(values);dialog.close(); }
      catch(err){if(err.status===401){dialog.close();fail(err);}else {error.textContent=err.message;error.focus();}}
      finally {submit.disabled=false;cancel.disabled=false;dialog.setAttribute('aria-busy','false');}
    });
    dialog.showModal();(Object.values(controls)[0]||cancel).focus();return dialog;
  }
  function confirmDelete(label,url,body) { formDialog(`Delete ${label}?`,[],()=>mutate(url,'DELETE',body),'Delete permanently','This action cannot be undone. Items linked to this record may prevent deletion.'); }
  const choices=list=>list.map(x=>[x.id,x.name]);
  const selectSpec=(name,label,list,value,optional=false)=>({name,label,type:'select',value:value??(optional?'':list[0]?.[0]??''),required:!optional,options:{choices:optional?[['','None'],...list]:list}});
  const numberSpec=(name,label,value,min=0)=>({name,label,type:'number',value,options:{min,step:1}});
  function groupLabel(id) { const names=[],visited=new Set();let current=data.groups.find(g=>g.id===id);while(current&&!visited.has(current.id)){visited.add(current.id);names.unshift(current.name);current=data.groups.find(g=>g.id===current.parentId);}return names.join(' / ')||'—'; }
  function itemForm(item,move=false) {
    const specs=move?[]:[{name:'name',label:'Item name',value:item?.name},selectSpec('groupId','Group / subgroup',data.groups.map(g=>[g.id,groupLabel(g.id)]),item?.groupId),numberSpec('qty','Quantity',item?.qty??0),numberSpec('reorderLevel','Low-stock threshold',item?.reorderLevel??0),{name:'notes',label:'Description / notes',type:'textarea',value:item?.notes,required:false},selectSpec('trackingType','Tracking type',[['Bulk','Bulk quantity'],['Unit','Individual unit']],item?.trackingType),selectSpec('status','Status',['Available','CheckedOut','Broken','Lost','Retired'].map(s=>[s,s]),item?.status||'Available'), {name:'assetTag',label:'Asset tag (optional)',value:item?.assetTag,required:false}];
    specs.push(selectSpec('locationId','Location',data.locations.map(l=>[l.id,`${name(data.spaces,l.spaceId)} / ${l.name}`]),item?.locationId));
    formDialog(move?'Move item':item?'Edit item':'Add item',specs,values=>mutate(item?`/api/items/${item.id}`:'/api/items',item?'PUT':'POST',{...(item?{name:item.name,groupId:item.groupId,locationId:item.locationId,qty:item.qty,reorderLevel:item.reorderLevel,notes:item.notes||'',trackingType:item.trackingType||'Bulk',status:item.status||'Available',assetTag:item.assetTag||'',version:item.version}:{}),...values,groupId:Number(values.groupId??item?.groupId),locationId:Number(values.locationId)}));
  }
  function inventory() {
    heading('Inventory','Find, count and move the supplies your lab depends on.',button('Add item',()=>itemForm(),'add-item'));
    const filters=el('div',undefined,{className:'filters'}),list=el('div'),values={};
    const specs=[{name:'search',label:'Search by item name or ID',type:'search'},selectSpec('space','Space',[['','All spaces'],...choices(data.spaces)],''),selectSpec('location','Location',[['','All locations'],...choices(data.locations)],''),selectSpec('group','Group',[['','All groups'],...choices(data.groups.filter(g=>!g.parentId))],''),selectSpec('subgroup','Subgroup',[['','All subgroups'],...data.groups.filter(g=>g.parentId).map(g=>[g.id,groupLabel(g.id)])],''),selectSpec('stock','Stock',[['','All stock'],['low','Low stock'],['out','Out of stock']],'')];
    const draw=()=>{const items=filterItems(data,values);list.replaceChildren(el('p',`${items.length} matching items`,{className:'muted'}),table(['ID / item','Group / subgroup','Location','Quantity','Notes','Actions'],items.map(item=>[`${item.id} · ${item.name}`,groupLabel(item.groupId),`${name(data.spaces,data.locations.find(l=>l.id===item.locationId)?.spaceId)} / ${name(data.locations,item.locationId)}`,`${item.qty}${item.qty===0?' · Out of stock':item.qty<=item.reorderLevel?' · Low stock':''}`,item.notes||'—',actions(button('Edit',()=>itemForm(item),`edit-item-${item.id}`,'secondary'),button('Adjust quantity',()=>formDialog(`Adjust ${item.name}`,[numberSpec('delta','Quantity change (negative to remove)',1, -item.qty),{name:'notes',label:'Reason / notes',type:'textarea',required:false}],v=>{if(!Number.isInteger(v.delta)||v.delta===0)throw new Error('Enter a non-zero whole-number change.');return mutate(`/api/items/${item.id}/quantity`,'POST',{...v,version:item.version});}),`quantity-${item.id}`,'secondary'),button('Move',()=>itemForm(item,true),`move-${item.id}`,'secondary'),button('Delete',()=>confirmDelete(item.name,`/api/items/${item.id}`,{version:item.version}),`delete-item-${item.id}`,'danger'))])));};
    specs.forEach(spec=>{const f=field(`filter-${spec.name}`,spec.label,spec.type||'text','',spec.options||{});f.input.addEventListener(spec.type==='select'?'change':'input',()=>{values[spec.name]=f.input.value;draw();});filters.append(f.wrap);});content.append(filters,list);draw();
  }
  function groupsPage() {
    const edit = group => {
      const excluded=group?descendants(data.groups,group.id):new Set();
      formDialog(group?'Edit group':'Add group',[{name:'name',label:'Group name',value:group?.name},selectSpec('parentId','Parent group (none for top level)',data.groups.filter(g=>!excluded.has(g.id)).map(g=>[g.id,groupLabel(g.id)]),group?.parentId,true)],v=>mutate(group?`/api/groups/${group.id}`:'/api/groups',group?'PUT':'POST',{name:v.name,parentId:v.parentId?Number(v.parentId):null}));
    };
    heading('Groups & subgroups','Organize inventory into a clear hierarchy. Remove items and child groups before deleting a group.',button('Add group',()=>edit(),'add-group'));
    content.append(table(['Hierarchy','Items','Actions'],data.groups.map(group=>{
      const remove=button('Delete',()=>confirmDelete(group.name,`/api/groups/${group.id}`),`delete-group-${group.id}`,'danger');remove.disabled=!canDeleteGroup(data,group.id);if(remove.disabled)remove.title='Move items and remove child groups first.';
      return [groupLabel(group.id),data.items.filter(i=>i.groupId===group.id).length,actions(button('Edit',()=>edit(group),`edit-group-${group.id}`,'secondary'),remove)];
    })));
  }
  function locationsPage() {
    const edit=location=>formDialog(location?'Edit location':'Add location',[{name:'name',label:'Location name',value:location?.name},selectSpec('spaceId','Space',choices(data.spaces),location?.spaceId)],v=>mutate(location?`/api/locations/${location.id}`:'/api/locations',location?'PUT':'POST',{...v,spaceId:Number(v.spaceId)}));
    heading('Locations','Storage locations across the Makerspace and Project room.',button('Add location',()=>edit(),'add-location'));
    content.append(table(['Space','Location','Items','Actions'],data.locations.map(location=>[name(data.spaces,location.spaceId),location.name,data.items.filter(i=>i.locationId===location.id).length,actions(button('Edit',()=>edit(location),`edit-location-${location.id}`,'secondary'),button('Delete',()=>confirmDelete(location.name,`/api/locations/${location.id}`),`delete-location-${location.id}`,'danger'))])));
  }
  function requestsPage() {
    const create=()=>formDialog('New supply request',[selectSpec('itemId','Existing item (leave blank for a new item)',choices(data.items),'',true),{name:'newItemName',label:'New item name (only if not selecting an existing item)',required:false},numberSpec('qty','Requested quantity',1,1),{name:'reason',label:'Reason / notes',type:'textarea'}],v=>{if(Boolean(v.itemId)===Boolean(v.newItemName.trim()))throw new Error('Select an existing item OR enter a new item name, not both.');return mutate('/api/requests','POST',{...(v.itemId?{itemId:Number(v.itemId)}:{newItemName:v.newItemName.trim()}),qty:v.qty,reason:v.reason});},'Submit request');
    heading('Supply requests','Request supplies and follow each decision.',button('New request',create,'add-request'));
    const filters=el('div',undefined,{className:'filters'}),query=field('request-search','Search item, requester, reason or ID','search'),statusFilter=field('request-status','Status','select','',{choices:[['','All statuses'],['Pending','Pending'],['Approved','Approved'],['Rejected','Rejected']]}),list=el('div');filters.append(query.wrap,statusFilter.wrap);content.append(filters,list);
    const decide=(request,status)=>formDialog(`${status==='Approved'?'Approve':'Reject'} request #${request.id}`,[{name:'decisionNotes',label:'Decision notes (optional)',type:'textarea',required:false}],v=>mutate(`/api/requests/${request.id}/decision`,'PATCH',{status,decisionNotes:v.decisionNotes}),status==='Approved'?'Approve request':'Reject request');
    const draw=()=>{const q=query.input.value.toLowerCase().trim();const requests=data.requests.filter(r=>(!statusFilter.input.value||r.status===statusFilter.input.value)&&(!q||[r.id,r.newItemName,name(data.items,r.itemId),r.requestedByName,r.reason].join(' ').toLowerCase().includes(q)));list.replaceChildren(table(['Request / item','Qty','Requested by / date','Reason','Status / decision','Actions'],requests.map(r=>[`${r.id} · ${r.itemId?name(data.items,r.itemId):r.newItemName}`,r.qty,`${r.requestedByName||'—'} · ${r.createdAt||'—'}`,r.reason,`${r.status}${r.decidedByName?' · '+r.decidedByName:''}${r.decidedAt?' · '+r.decidedAt:''}${r.decisionNotes?' · '+r.decisionNotes:''}`,canReview(data.user)&&r.status==='Pending'?actions(button('Approve',()=>decide(r,'Approved'),`approve-request-${r.id}`),button('Reject',()=>decide(r,'Rejected'),`reject-request-${r.id}`,'danger')):'—'])));};
    query.input.addEventListener('input',draw);statusFilter.input.addEventListener('change',draw);draw();
  }
  function accountSpecs(user) { return [{name:'firstName',label:'First name',value:user?.firstName},{name:'lastName',label:'Last name',value:user?.lastName},{name:'email',label:'Email',type:'email',value:user?.email},{name:'phone',label:'Phone',type:'tel',value:user?.phone,required:false}]; }
  const roles=['Admin','Full-time Lab Worker','Student Worker'];
  function usersPage() {
    if(data.user.role!=='Admin')return;
    const edit=user=>formDialog(user?'Edit account':'Create account',[...accountSpecs(user),selectSpec('role','Role',roles.map(r=>[r,r]),user?.role||'Student Worker'),selectSpec('active','Account status',[['true','Active'],['false','Blocked']],String(user?.active??true)),{name:'password',label:user?'New password (leave blank to keep current)':'Password (at least 12 characters)',type:'password',required:!user,options:{minLength:12,autocomplete:'new-password'}}],v=>{const payload={...v,active:v.active==='true'};if(!payload.password)delete payload.password;return mutate(user?`/api/users/${user.id}`:'/api/users',user?'PUT':'POST',payload);});
    heading('User management','Manage lab access and account roles.',button('Create account',()=>edit(),'add-user'));
    const filters=el('div',undefined,{className:'filters'}),q=field('user-search','Search name or email','search'),role=field('user-role','Role','select','',{choices:[['','All roles'],...roles.map(r=>[r,r])]}),state=field('user-status','Status','select','',{choices:[['','All statuses'],['true','Active'],['false','Blocked']]}),list=el('div');filters.append(q.wrap,role.wrap,state.wrap);content.append(filters,list);
    const draw=()=>list.replaceChildren(table(['Name','Email / phone','Role','Status','Actions'],(data.users||[]).filter(u=>(!q.input.value||`${u.firstName} ${u.lastName} ${u.email}`.toLowerCase().includes(q.input.value.toLowerCase()))&&(!role.input.value||u.role===role.input.value)&&(!state.input.value||String(u.active)===state.input.value)).map(u=>[`${u.firstName} ${u.lastName}`,`${u.email} / ${u.phone||'—'}`,u.role,u.active?'Active':'Blocked',actions(button('Edit',()=>edit(u),`edit-user-${u.id}`,'secondary'),button(u.active?'Block':'Unblock',()=>formDialog(`${u.active?'Block':'Unblock'} ${u.firstName}?`,[],()=>mutate(`/api/users/${u.id}`,'PUT',{firstName:u.firstName,lastName:u.lastName,email:u.email,phone:u.phone||'',role:u.role,active:!u.active}),u.active?'Block account':'Unblock account'),`toggle-user-${u.id}`,'secondary'),button('Delete',()=>confirmDelete(`${u.firstName} ${u.lastName}`,`/api/users/${u.id}`),`delete-user-${u.id}`,'danger'))])));
    q.input.addEventListener('input',draw);role.input.addEventListener('change',draw);state.input.addEventListener('change',draw);draw();
  }
  function requestAfterPasswordChange(values) {
    return api('/api/profile/password','POST',values).then(()=>{
      token='';data=null;login();notify('Password changed. Sign in again.');
    });
  }
  function profilePage() {
    heading('Your profile','Keep your contact information and password up to date.');const user=data.user;
    const panel=el('section',undefined,{className:'profile-card'});panel.append(el('h2',`${user.firstName} ${user.lastName}`),el('p',user.role),el('p',user.email),el('p',user.phone||'No phone number'),actions(button('Edit profile',()=>formDialog('Edit profile',accountSpecs(user),v=>mutate('/api/profile','PUT',v)),'edit-profile'),button('Change password',()=>formDialog('Change password',[{name:'currentPassword',label:'Current password',type:'password',options:{autocomplete:'current-password'}},{name:'newPassword',label:'New password (at least 12 characters)',type:'password',options:{minLength:12,autocomplete:'new-password'}}],v=>requestAfterPasswordChange(v)),'change-password','secondary')));content.append(panel);
  }
  function renderPage() {
    if(page==='users')return usersPage();
    if(page==='profile')return profilePage();
    if(page==='requests')return requestsPage();
    if(page==='groups')return groupsPage();
    if(page==='locations')return locationsPage();
    if(page==='inventory')return inventory();
    heading('Dashboard','A live overview of your lab.');
    const cards=el('div',undefined,{className:'metrics'});
    [['totalItems','Total items'],['lowStock','Low stock'],['outOfStock','Out of stock'],['pending','Pending requests'],['approved','Approved requests'],['rejected','Rejected requests']].forEach(([key,label])=>{const card=el('section',undefined,{className:'metric'});card.append(el('h2',label),el('p',data.dashboard?.[key]??0));cards.append(card);});content.append(cards,el('h2','Recent inventory changes'));
    content.append(table(['When','Change','By'],(data.logs||[]).slice(-12).reverse().map(log=>[log.createdAt,[log.type||log.message||log.action,log.quantity,log.notes].filter(v=>v!==undefined&&v!=='').join(' · '),log.userName||log.actorName||(log.userId===data.user.id?`${data.user.firstName} ${data.user.lastName}`:`User #${log.userId}`)])));
  }
  root.append(status);notify('Loading your workspace…');
  api('/api/auth/me').then(auth=>{token=auth.csrfToken;return refresh();}).then(()=>notify('')).catch(fail);
}

