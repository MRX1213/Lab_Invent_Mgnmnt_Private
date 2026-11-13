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
  function rootGroupId(groups, id) {
    let current = groups.find(g => Number(g.id) === Number(id));
    const visited = new Set();
    while (current?.parentId != null && !visited.has(Number(current.id))) {
      visited.add(Number(current.id));
      current = groups.find(g => Number(g.id) === Number(current.parentId));
    }
    return current ? Number(current.id) : null;
  }
  function groupSpaceId(groups, id) {
    const root = groups.find(g => Number(g.id) === rootGroupId(groups, id));
    return root?.spaceId ?? null;
  }
  function groupLabelFor(data, id) {
    const names = [], visited = new Set();
    let current = data.groups.find(g => Number(g.id) === Number(id));
    while (current && !visited.has(Number(current.id))) {
      visited.add(Number(current.id));
      names.unshift(current.name);
      current = data.groups.find(g => Number(g.id) === Number(current.parentId));
    }
    return names.join(' / ') || '—';
  }
  function reconcileInventoryFilters(data, values = {}) {
    const v = { search: values.search || '', stock: values.stock || '', space: values.space ? String(values.space) : '', group: values.group ? String(values.group) : '', subgroup: values.subgroup ? String(values.subgroup) : '' };
    if (v.subgroup) {
      const root = rootGroupId(data.groups, v.subgroup), space = groupSpaceId(data.groups, v.subgroup);
      if (root) v.group = String(root);
      if (space) v.space = String(space);
    }
    if (v.group) {
      const space = groupSpaceId(data.groups, v.group);
      if (space) {
        if (v.space && v.space !== String(space)) v.group = '';
        else v.space = String(space);
      }
    }
    if (v.group && v.subgroup && String(rootGroupId(data.groups, v.subgroup)) !== v.group) v.subgroup = '';
    if (v.space && v.group && String(groupSpaceId(data.groups, v.group)) !== v.space) v.group = '';
    if (v.space && v.subgroup && String(groupSpaceId(data.groups, v.subgroup)) !== v.space) v.subgroup = '';
    return v;
  }
  function inventoryFilterOptions(data, values = {}) {
    const v = reconcileInventoryFilters(data, values);
    const rootGroups = data.groups.filter(g => g.parentId == null);
    const spaceChoices = [['', 'All spaces'], ...data.spaces.map(s => [s.id, s.name])];
    let groups = rootGroups;
    if (v.space) groups = groups.filter(g => String(groupSpaceId(data.groups, g.id)) === v.space);
    const groupChoices = [['', 'All groups'], ...groups.map(g => [g.id, g.name])];
    let subgroups = data.groups.filter(g => g.parentId != null);
    if (v.group) {
      const set = descendants(data.groups, v.group);
      subgroups = subgroups.filter(g => set.has(Number(g.id)));
    } else if (v.space) subgroups = subgroups.filter(g => String(groupSpaceId(data.groups, g.id)) === v.space);
    const subgroupChoices = [['', 'All subgroups'], ...subgroups.map(g => [g.id, groupLabelFor(data, g.id)])];
    return { values: v, space: spaceChoices, group: groupChoices, subgroup: subgroupChoices };
  }
  function filterItems(data, filters = {}) {
    const values = reconcileInventoryFilters(data, filters);
    for (const key of ['space', 'group', 'subgroup']) {
      if (filters[key] && String(filters[key]) !== String(values[key] ?? '')) return [];
    }
    const group = values.group ? descendants(data.groups, values.group) : null;
    const subgroup = values.subgroup ? descendants(data.groups, values.subgroup) : null;
    const query = (values.search || '').trim().toLowerCase();
    return data.items.filter(item => {
      const location = data.locations.find(l => Number(l.id) === Number(item.locationId));
      return (!query || String(item.id).includes(query) || item.name.toLowerCase().includes(query)) &&
        (!values.space || String(location?.spaceId) === String(values.space)) &&
        (!filters.location || String(item.locationId) === String(filters.location)) &&
        (!group || group.has(Number(item.groupId))) && (!subgroup || subgroup.has(Number(item.groupId))) &&
        (!values.stock || (values.stock === 'out' ? item.qty === 0 : item.qty > 0 && item.qty <= item.reorderLevel));
    });
  }
  function stockState(item) { return item.qty === 0 ? 'out' : item.qty <= item.reorderLevel ? 'low' : 'ok'; }
  function formatDateTime(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    const pad = n => String(n).padStart(2, '0');
    return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '—';
    const hours = Math.floor(ms / 3600000);
    const days = Math.floor(hours / 24);
    if (days >= 1) return `${days} day${days === 1 ? '' : 's'}`;
    if (hours >= 1) return `${hours} hour${hours === 1 ? '' : 's'}`;
    return `${Math.max(1, Math.round(ms / 60000))} min`;
  }
  function toIsoFromLocal(value) {
    if (!value) throw new Error('Date and time are required.');
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error('Invalid date and time.');
    return date.toISOString();
  }
  function availableUsageItems(items) {
    return items.filter(item => item.status === 'Available' && item.qty > 0);
  }
  const USAGE_CHART_TIMEZONE = 'UTC';
  const USAGE_CHART_WINDOWS = { day: 14, week: 8, month: 6 };
  function usagePeriodKey(iso, grouping) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return null;
    if (grouping === 'day') {
      const y = date.getUTCFullYear();
      const m = String(date.getUTCMonth() + 1).padStart(2, '0');
      const d = String(date.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    if (grouping === 'month') {
      return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
    }
    const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const dow = utc.getUTCDay() || 7;
    utc.setUTCDate(utc.getUTCDate() + 4 - dow);
    const year = utc.getUTCFullYear();
    const yearStart = new Date(Date.UTC(year, 0, 1));
    const week = Math.floor((utc - yearStart) / 604800000) + 1;
    return `${year}-W${String(week).padStart(2, '0')}`;
  }
  function usageChartPeriods(grouping, now = Date.now()) {
    const count = USAGE_CHART_WINDOWS[grouping] || USAGE_CHART_WINDOWS.day;
    const periods = [];
    const cursor = new Date(now);
    if (grouping === 'day') {
      cursor.setUTCHours(0, 0, 0, 0);
      for (let i = count - 1; i >= 0; i--) {
        const d = new Date(cursor);
        d.setUTCDate(d.getUTCDate() - i);
        periods.push(usagePeriodKey(d.toISOString(), 'day'));
      }
      return periods;
    }
    if (grouping === 'week') {
      const seen = new Set();
      for (let i = count - 1; i >= 0; i--) {
        const d = new Date(now - i * 7 * 86400000);
        const key = usagePeriodKey(d.toISOString(), 'week');
        if (!seen.has(key)) {
          seen.add(key);
          periods.push(key);
        }
      }
      while (periods.length < count) {
        const d = new Date(now - periods.length * 7 * 86400000);
        const key = usagePeriodKey(d.toISOString(), 'week');
        if (!seen.has(key)) {
          seen.add(key);
          periods.unshift(key);
        } else break;
      }
      return periods;
    }
    cursor.setUTCDate(1);
    cursor.setUTCHours(0, 0, 0, 0);
    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() - i, 1));
      periods.push(usagePeriodKey(d.toISOString(), 'month'));
    }
    return periods;
  }
  function aggregateUsageActivity(records, grouping, now = Date.now()) {
    const periods = usageChartPeriods(grouping, now);
    const rows = new Map(periods.map(period => [period, { period, given: 0, returned: 0, paid: 0 }]));
    for (const record of records || []) {
      const qty = Number(record.qty) || 0;
      if (record.givenAt) {
        const key = usagePeriodKey(record.givenAt, grouping);
        if (rows.has(key)) rows.get(key).given += qty;
      }
      if (record.status === 'Returned' && record.actualReturnAt) {
        const key = usagePeriodKey(record.actualReturnAt, grouping);
        if (rows.has(key)) rows.get(key).returned += qty;
      }
      if (record.status === 'Paid' && record.paidAt) {
        const key = usagePeriodKey(record.paidAt, grouping);
        if (rows.has(key)) rows.get(key).paid += qty;
      }
    }
    return { timezone: USAGE_CHART_TIMEZONE, grouping, unit: 'items', rows: [...rows.values()] };
  }
  function formatUsagePeriodLabel(period, grouping) {
    if (grouping === 'day') return period;
    if (grouping === 'month') return period;
    return period.replace('-W', ' week ');
  }
  function usageChartYAxisScale(dataMax) {
    const max = Math.max(0, Number(dataMax) || 0);
    if (max <= 0) return { axisMax: 1, ticks: [0, 1] };
    if (max <= 2) {
      const axisMax = Math.max(1, Math.ceil(max));
      const ticks = [];
      for (let i = 0; i <= axisMax; i++) ticks.push(i);
      return { axisMax, ticks };
    }
    const raw = Math.ceil(max);
    const roughStep = raw / 3;
    const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
    const norm = roughStep / magnitude;
    let nice = 1;
    if (norm > 5) nice = 10;
    else if (norm > 2) nice = 5;
    else if (norm > 1) nice = 2;
    let step = nice * magnitude;
    if (!Number.isFinite(step) || step <= 0) step = 1;
    let axisMax = Math.ceil(raw / step) * step;
    if (axisMax < raw) axisMax += step;
    const ticks = [];
    for (let t = 0; t <= axisMax; t += step) ticks.push(t);
    return { axisMax, ticks };
  }
  export { createApi, descendants, canReview, canDeleteGroup, filterItems, stockState, reconcileInventoryFilters, inventoryFilterOptions, rootGroupId, groupSpaceId, formatDateTime, formatDuration, toIsoFromLocal, availableUsageItems, USAGE_CHART_TIMEZONE, usagePeriodKey, aggregateUsageActivity, usageChartPeriods, formatUsagePeriodLabel, usageChartYAxisScale };

if (typeof document !== 'undefined') startApp();

function startApp() {
  const root = document.getElementById('app');
  let token = '', data = null, page = 'dashboard', usageChartGrouping = 'day';
  const api = createApi(fetch, () => token);
  const el = (tag, text, props = {}) => {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    Object.entries(props).forEach(([key,value]) => {
      if (key === 'testid') node.dataset.testid = value;
      else if (key.startsWith('aria-') || key === 'role') node.setAttribute(key,value);
      else if (key === 'style' && value && typeof value === 'object') node.style = { ...(node.style || {}), ...value };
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
    const pages=[['dashboard','Dashboard'],['inventory','Inventory'],['usage','Item use / lending'],['usage-tracker','Usage tracker'],['groups','Groups'],['requests','Supply requests'],...(data.user.role==='Admin'?[['users','User management']]:[]),['profile','Profile']];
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
  const numberSpec=(name,label,value,min=0,step=1)=>({name,label,type:'number',value,options:{min,step}});
  function groupLabel(id) { const names=[],visited=new Set();let current=data.groups.find(g=>g.id===id);while(current&&!visited.has(current.id)){visited.add(current.id);names.unshift(current.name);current=data.groups.find(g=>g.id===current.parentId);}return names.join(' / ')||'—'; }
  function itemForm(item,move=false) {
    const specs=move?[]:[{name:'name',label:'Item name',value:item?.name},selectSpec('groupId','Group / subgroup',data.groups.map(g=>[g.id,groupLabel(g.id)]),item?.groupId),numberSpec('qty','Quantity',item?.qty??0),numberSpec('reorderLevel','Low-stock threshold',item?.reorderLevel??0),{name:'notes',label:'Description / notes',type:'textarea',value:item?.notes,required:false},selectSpec('trackingType','Tracking type',[['Bulk','Bulk quantity'],['Unit','Individual unit']],item?.trackingType),selectSpec('status','Status',['Available','CheckedOut','Broken','Lost','Retired'].map(s=>[s,s]),item?.status||'Available'), {name:'assetTag',label:'Asset tag (optional)',value:item?.assetTag,required:false}];
    specs.push(selectSpec('locationId','Location',data.locations.map(l=>[l.id,`${name(data.spaces,l.spaceId)} / ${l.name}`]),item?.locationId));
    formDialog(move?'Move item':item?'Edit item':'Add item',specs,values=>mutate(item?`/api/items/${item.id}`:'/api/items',item?'PUT':'POST',{...(item?{name:item.name,groupId:item.groupId,locationId:item.locationId,qty:item.qty,reorderLevel:item.reorderLevel,notes:item.notes||'',trackingType:item.trackingType||'Bulk',status:item.status||'Available',assetTag:item.assetTag||'',version:item.version}:{}),...values,groupId:Number(values.groupId??item?.groupId),locationId:Number(values.locationId)}));
  }
  function stockBadge(item) {
    const state=stockState(item);
    return el('span',`${item.qty}${state==='out'?' · Out of stock':state==='low'?' · Low stock':''}`,{
      className:state==='ok'?'stock-ok':'stock-warning',testid:`stock-status-${item.id}`
    });
  }
  function inventory() {
    heading('Inventory','Find, count and move the supplies your lab depends on.',button('Add item',()=>itemForm(),'add-item'));
    const filters=el('div',undefined,{className:'filters'}),list=el('div'),values={},filterInputs={};
    const specs=[{name:'search',label:'Search by item name or ID',type:'search'},selectSpec('space','Space',[['','All spaces'],...choices(data.spaces)],''),selectSpec('group','Group',[['','All groups'],...choices(data.groups.filter(g=>!g.parentId))],''),selectSpec('subgroup','Subgroup',[['','All subgroups'],...data.groups.filter(g=>g.parentId).map(g=>[g.id,groupLabel(g.id)])],''),selectSpec('stock','Stock',[['','All stock'],['low','Low stock'],['out','Out of stock']],'')];
    const syncFilterChoices=()=>{const options=inventoryFilterOptions(data,values);Object.assign(values,options.values);['space','group','subgroup'].forEach(key=>{const input=filterInputs[key];if(!input)return;const listOptions=key==='space'?options.space:key==='group'?options.group:options.subgroup;const selected=values[key]??'';input.replaceChildren(...listOptions.map(([value,label])=>el('option',label,{value:String(value)})));input.value=listOptions.some(([value])=>String(value)===String(selected))?String(selected):'';values[key]=input.value;});};
    const draw=()=>{syncFilterChoices();const items=filterItems(data,values);list.replaceChildren(el('p',`${items.length} matching items`,{className:'muted'}),table(['ID / item','Group / subgroup','Location','Quantity','Notes','Actions'],items.map(item=>[`${item.id} · ${item.name}`,groupLabel(item.groupId),`${name(data.spaces,data.locations.find(l=>l.id===item.locationId)?.spaceId)} / ${name(data.locations,item.locationId)}`,stockBadge(item),item.notes||'—',actions(button('Edit',()=>itemForm(item),`edit-item-${item.id}`,'secondary'),button('Adjust quantity',()=>formDialog(`Adjust ${item.name}`,[numberSpec('delta','Quantity change (negative to remove)',1, -item.qty),{name:'notes',label:'Reason / notes',type:'textarea',required:false}],v=>{if(!Number.isInteger(v.delta)||v.delta===0)throw new Error('Enter a non-zero whole-number change.');return mutate(`/api/items/${item.id}/quantity`,'POST',{...v,version:item.version});}),`quantity-${item.id}`,'secondary'),button('Move',()=>itemForm(item,true),`move-${item.id}`,'secondary'),button('Delete',()=>confirmDelete(item.name,`/api/items/${item.id}`,{version:item.version}),`delete-item-${item.id}`,'danger'))])));};
    specs.forEach(spec=>{const f=field(`filter-${spec.name}`,spec.label,spec.type||'text','',spec.options||{});if(['space','group','subgroup'].includes(spec.name))filterInputs[spec.name]=f.input;f.input.addEventListener(spec.type==='select'?'change':'input',()=>{values[spec.name]=f.input.value;if(spec.name==='space'){values.group='';values.subgroup='';}draw();});filters.append(f.wrap);});content.append(filters,list);draw();
  }
  function groupsPage() {
    const edit = group => {
      const excluded=group?descendants(data.groups,group.id):new Set();
      formDialog(group?'Edit group':'Add group',[{name:'name',label:'Group name',value:group?.name},selectSpec('parentId','Parent group (none for top level)',data.groups.filter(g=>!excluded.has(g.id)).map(g=>[g.id,groupLabel(g.id)]),group?.parentId,true),selectSpec('spaceId','Space (required for top-level groups)',choices(data.spaces),group?.spaceId??data.spaces[0]?.id)],v=>{const parentId=v.parentId?Number(v.parentId):null;const payload={name:v.name,parentId};if(!parentId)payload.spaceId=Number(v.spaceId);return mutate(group?`/api/groups/${group.id}`:'/api/groups',group?'PUT':'POST',payload);});
    };
    heading('Groups & storage','Manage your category hierarchy and storage locations together.',button('Add group',()=>edit(),'add-group'));
    content.append(table(['Hierarchy','Items','Actions'],data.groups.map(group=>{
      const remove=button('Delete',()=>confirmDelete(group.name,`/api/groups/${group.id}`),`delete-group-${group.id}`,'danger');remove.disabled=!canDeleteGroup(data,group.id);if(remove.disabled)remove.title='Move items and remove child groups first.';
      return [groupLabel(group.id),data.items.filter(i=>i.groupId===group.id).length,actions(button('Edit',()=>edit(group),`edit-group-${group.id}`,'secondary'),remove)];
    })));
    const locationsHeading=el('div',undefined,{className:'section-heading'});
    locationsHeading.append(el('h2','Storage locations'),button('Add location',()=>locationForm(),'add-location'));
    content.append(locationsHeading,locationsTable());
  }
  function locationForm(location) {
    formDialog(location?'Edit location':'Add location',[{name:'name',label:'Location name',value:location?.name},selectSpec('spaceId','Space',choices(data.spaces),location?.spaceId)],v=>mutate(location?`/api/locations/${location.id}`:'/api/locations',location?'PUT':'POST',{...v,spaceId:Number(v.spaceId)}));
  }
  function locationsTable() {
    return table(['Space','Location','Items','Actions'],data.locations.map(location=>[name(data.spaces,location.spaceId),location.name,data.items.filter(i=>i.locationId===location.id).length,actions(button('Edit',()=>locationForm(location),`edit-location-${location.id}`,'secondary'),button('Delete',()=>confirmDelete(location.name,`/api/locations/${location.id}`),`delete-location-${location.id}`,'danger'))]));
  }
  function requestsPage() {
    const create=()=>formDialog('New supply request',[selectSpec('itemId','Existing item (leave blank for a new item)',choices(data.items),'',true),{name:'newItemName',label:'New item name (only if not selecting an existing item)',required:false},numberSpec('qty','Requested quantity',1,1),{name:'reason',label:'Reason / notes',type:'textarea'}],v=>{if(Boolean(v.itemId)===Boolean(v.newItemName.trim()))throw new Error('Select an existing item OR enter a new item name, not both.');return mutate('/api/requests','POST',{...(v.itemId?{itemId:Number(v.itemId)}:{newItemName:v.newItemName.trim()}),qty:v.qty,reason:v.reason});},'Submit request');
    heading('Supply requests','Request supplies and follow each decision.',button('New request',create,'add-request'));
    const filters=el('div',undefined,{className:'filters'}),query=field('request-search','Search item, requester, reason or ID','search'),statusFilter=field('request-status','Status','select','',{choices:[['','All statuses'],['Pending','Pending'],['Approved','Approved'],['Rejected','Rejected']]}),list=el('div');filters.append(query.wrap,statusFilter.wrap);content.append(filters,list);
    const decide=(request,status)=>formDialog(`${status==='Approved'?'Approve':'Reject'} request #${request.id}`,[{name:'decisionNotes',label:'Decision notes (optional)',type:'textarea',required:false}],v=>mutate(`/api/requests/${request.id}/decision`,'PATCH',{status,decisionNotes:v.decisionNotes}),status==='Approved'?'Approve request':'Reject request');
    const draw=()=>{const q=query.input.value.toLowerCase().trim();const requests=data.requests.filter(r=>(!statusFilter.input.value||r.status===statusFilter.input.value)&&(!q||[r.id,r.newItemName,name(data.items,r.itemId),r.requestedByName,r.reason].join(' ').toLowerCase().includes(q)));list.replaceChildren(table(['Request / item','Qty','Requested by / date','Reason','Status / decision','Actions'],requests.map(r=>[`${r.id} · ${r.itemId?name(data.items,r.itemId):r.newItemName}`,r.qty,`${r.requestedByName||'—'} · ${formatDateTime(r.createdAt)}`,r.reason,`${r.status}${r.decidedByName?' · '+r.decidedByName:''}${r.decidedAt?' · '+formatDateTime(r.decidedAt):''}${r.decisionNotes?' · '+r.decisionNotes:''}`,canReview(data.user)&&r.status==='Pending'?actions(button('Approve',()=>decide(r,'Approved'),`approve-request-${r.id}`),button('Reject',()=>decide(r,'Rejected'),`reject-request-${r.id}`,'danger')):'—'])));};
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
  function usagePage() {
    const usable = availableUsageItems(data.items);
    const create = () => {
      const dialogSpecs = [
        selectSpec('itemId', 'Available item', usable.map(item => [item.id, `${item.id} · ${item.name} (${item.qty} on hand)`]), usable[0]?.id),
        numberSpec('qty', 'Quantity', 1, 1),
        selectSpec('usageType', 'Use type', [['material', 'Material'], ['tool', 'Tool'], ['device', 'Device']], 'material'),
        { name: 'givenAt', label: 'Date / time given', type: 'datetime-local', value: '', required: true },
        { name: 'expectedReturnAt', label: 'Expected return (tools/devices)', type: 'datetime-local', value: '', required: false },
        selectSpec('compensation', 'Material compensation', [['Yes', 'Yes'], ['No', 'No'], ['N/A', 'N/A']], 'N/A'),
        { ...numberSpec('compensationAmount', 'Compensation amount (when Yes)', '', 0.01, 0.01), required: false }
      ];
      const previous = document.activeElement;
      const dialog = el('dialog', undefined, { testid: 'form-dialog', 'aria-labelledby': 'dialog-title' });
      const form = el('form', undefined, { testid: 'dialog-form' });
      form.append(el('h2', 'Record item use / lending', { id: 'dialog-title' }));
      const controls = {};
      const fieldWraps = {};
      dialogSpecs.forEach(spec => {
        const f = field(spec.name, spec.label, spec.type || 'text', spec.value ?? '', { required: spec.required !== false, ...spec.options });
        controls[spec.name] = f.input;
        fieldWraps[spec.name] = f.wrap;
        form.append(f.wrap);
      });
      const syncQtyMax = () => {
        const item = data.items.find(x => String(x.id) === String(controls.itemId.value));
        controls.qty.max = item ? String(item.qty) : '1';
        if (Number(controls.qty.value) > Number(controls.qty.max)) controls.qty.value = controls.qty.max;
      };
      const syncTypeFields = () => {
        const material = controls.usageType.value === 'material';
        const amountRequired = material && controls.compensation.value === 'Yes';
        fieldWraps.expectedReturnAt.hidden = material;
        controls.expectedReturnAt.required = !material;
        controls.expectedReturnAt.disabled = material;
        fieldWraps.compensation.hidden = !material;
        fieldWraps.compensationAmount.hidden = !amountRequired;
        controls.compensation.disabled = !material;
        controls.compensationAmount.disabled = !amountRequired;
        controls.compensationAmount.required = amountRequired;
        if (!amountRequired) controls.compensationAmount.value = '';
        if (!material) controls.compensation.value = 'N/A';
      };
      controls.itemId.addEventListener('change', syncQtyMax);
      controls.usageType.addEventListener('change', syncTypeFields);
      controls.compensation.addEventListener('change', syncTypeFields);
      syncQtyMax();
      syncTypeFields();
      const error = el('p', '', { role: 'alert', className: 'error', testid: 'dialog-error' });
      const submit = el('button', 'Submit use', { type: 'submit', testid: 'dialog-submit' });
      const cancel = button('Cancel', () => dialog.close(), 'dialog-cancel', 'secondary');
      form.append(error, actions(submit, cancel));
      dialog.append(form);
      root.append(dialog);
      dialog.addEventListener('close', () => { dialog.remove(); previous?.focus(); });
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        submit.disabled = true;
        cancel.disabled = true;
        error.textContent = 'Saving…';
        try {
          const payload = {
            itemId: Number(controls.itemId.value),
            qty: Number(controls.qty.value),
            usageType: controls.usageType.value,
            givenAt: toIsoFromLocal(controls.givenAt.value),
            compensation: controls.compensation.value
          };
          if (payload.usageType !== 'material') {
            payload.expectedReturnAt = toIsoFromLocal(controls.expectedReturnAt.value);
            payload.compensation = 'N/A';
          } else if (payload.compensation === 'Yes') payload.compensationAmount = Number(controls.compensationAmount.value);
          await mutate('/api/usage', 'POST', payload);
          dialog.close();
        } catch (err) {
          if (err.status === 401) { dialog.close(); fail(err); }
          else { error.textContent = err.message; error.focus(); }
        } finally {
          submit.disabled = false;
          cancel.disabled = false;
        }
      });
      dialog.showModal();
      controls.itemId.focus();
    };
    heading('Item use / lending', 'Record materials consumed or tools lent from live inventory.', button('Record use / lending', create, 'add-usage'));
    const records = data.usageRecords || [];
    content.append(table(['Item / qty', 'Type / status', 'Given / expected return', 'Compensation', 'Recorded by', 'Actions'], records.map(record => {
      const review = [];
      if (canReview(data.user) && record.status === 'Open' && record.usageType !== 'material') review.push(button('Mark returned', () => formDialog(`Return ${record.itemName}`, [{ name: 'actualReturnAt', label: 'Actual return date / time', type: 'datetime-local', required: true }], v => mutate(`/api/usage/${record.id}/return`, 'PATCH', { actualReturnAt: toIsoFromLocal(v.actualReturnAt) })), `mark-returned-${record.id}`));
      if (canReview(data.user) && record.status === 'Open' && record.usageType === 'material' && record.compensation === 'Yes') review.push(button('Mark paid', () => formDialog(`Mark ${record.itemName} paid?`, [], () => mutate(`/api/usage/${record.id}/paid`, 'PATCH', {})), `mark-paid-${record.id}`, 'secondary'));
      return [
        `${record.itemName} · ${record.qty}`,
        `${record.usageType} · ${record.status}`,
        `${formatDateTime(record.givenAt)}${record.expectedReturnAt ? ' → ' + formatDateTime(record.expectedReturnAt) : ''}${record.actualReturnAt ? ' · returned ' + formatDateTime(record.actualReturnAt) : ''}`,
        record.compensation === 'Yes' ? `Yes · ${record.compensationAmount ?? '—'}` : record.compensation,
        record.submittedByName || '—',
        review.length ? actions(...review) : '—'
      ];
    })));
  }
  function renderUsageActivityChart(series) {
    const dataMax = Math.max(0, ...series.rows.flatMap(r => [r.given, r.returned, r.paid]));
    const { axisMax, ticks } = usageChartYAxisScale(dataMax);
    const width = Math.min(900, Math.max(320, series.rows.length * 52));
    const height = 220;
    const padding = { top: 16, right: 12, bottom: 42, left: 48 };
    const innerW = width - padding.left - padding.right;
    const innerH = height - padding.top - padding.bottom;
    const slot = innerW / Math.max(series.rows.length, 1);
    const barW = Math.min(12, slot / 4.5);
    const colors = { given: '#145d66', returned: '#2f7a54', paid: '#ba6d14' };
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('role', 'img');
    const summary = series.rows.reduce((acc, r) => ({ given: acc.given + r.given, returned: acc.returned + r.returned, paid: acc.paid + r.paid }), { given: 0, returned: 0, paid: 0 });
    const groupingLabel = series.grouping === 'day' ? 'daily' : series.grouping === 'week' ? 'weekly' : 'monthly';
    svg.setAttribute('aria-label', `${groupingLabel} usage activity in ${series.timezone}: given out ${summary.given} items, returned ${summary.returned} items, reimbursed ${summary.paid} items`);
    svg.dataset.testid = 'usage-activity-chart';
    svg.setAttribute('class', 'usage-activity-chart');
    const plot = document.createElementNS(ns, 'g');
    plot.setAttribute('transform', `translate(${padding.left},${padding.top})`);
    const scaleY = v => innerH - (v / axisMax) * innerH;
    ticks.forEach(tick => {
      const y = scaleY(tick);
      const grid = document.createElementNS(ns, 'line');
      grid.setAttribute('class', 'usage-activity-y-grid');
      grid.setAttribute('x1', '0');
      grid.setAttribute('x2', String(innerW));
      grid.setAttribute('y1', String(y));
      grid.setAttribute('y2', String(y));
      grid.setAttribute('stroke', tick === 0 ? '#aabcc0' : '#dce4e5');
      grid.setAttribute('aria-hidden', 'true');
      plot.append(grid);
      const tickLabel = document.createElementNS(ns, 'text');
      tickLabel.setAttribute('class', 'usage-activity-y-tick');
      tickLabel.setAttribute('x', '-8');
      tickLabel.setAttribute('y', String(y + 3));
      tickLabel.setAttribute('text-anchor', 'end');
      tickLabel.setAttribute('font-size', '9');
      tickLabel.setAttribute('fill', '#53666c');
      tickLabel.textContent = String(tick);
      plot.append(tickLabel);
    });
    const yAxis = document.createElementNS(ns, 'line');
    yAxis.setAttribute('class', 'usage-activity-y-axis');
    yAxis.setAttribute('x1', '0');
    yAxis.setAttribute('y1', '0');
    yAxis.setAttribute('x2', '0');
    yAxis.setAttribute('y2', String(innerH));
    yAxis.setAttribute('stroke', '#aabcc0');
    yAxis.setAttribute('aria-hidden', 'true');
    plot.append(yAxis);
    const yTitleX = -36;
    const yTitleY = innerH / 2;
    const yTitle = document.createElementNS(ns, 'text');
    yTitle.setAttribute('class', 'usage-activity-y-axis-label');
    yTitle.setAttribute('x', String(yTitleX));
    yTitle.setAttribute('y', String(yTitleY));
    yTitle.setAttribute('text-anchor', 'middle');
    yTitle.setAttribute('font-size', '10');
    yTitle.setAttribute('font-weight', '600');
    yTitle.setAttribute('fill', '#53666c');
    yTitle.setAttribute('transform', `rotate(-90 ${yTitleX} ${yTitleY})`);
    yTitle.textContent = 'Items';
    plot.append(yTitle);
    const axis = document.createElementNS(ns, 'line');
    axis.setAttribute('class', 'usage-activity-x-axis');
    axis.setAttribute('x1', '0'); axis.setAttribute('y1', String(innerH)); axis.setAttribute('x2', String(innerW)); axis.setAttribute('y2', String(innerH));
    axis.setAttribute('stroke', '#aabcc0'); plot.append(axis);
    series.rows.forEach((row, index) => {
      const x = index * slot + slot / 2;
      [['given', -barW], ['returned', 0], ['paid', barW]].forEach(([key, offset]) => {
        const value = row[key];
        const bar = document.createElementNS(ns, 'rect');
        const h = (value / axisMax) * innerH;
        bar.setAttribute('x', String(x + offset - barW / 2));
        bar.setAttribute('y', String(scaleY(value)));
        bar.setAttribute('width', String(barW));
        bar.setAttribute('height', String(h));
        bar.setAttribute('fill', colors[key]);
        bar.setAttribute('aria-hidden', 'true');
        plot.append(bar);
      });
      if (series.rows.length <= 20) {
        const label = document.createElementNS(ns, 'text');
        label.setAttribute('x', String(x));
        label.setAttribute('y', String(innerH + 16));
        label.setAttribute('text-anchor', 'middle');
        label.setAttribute('font-size', '9');
        label.setAttribute('fill', '#53666c');
        label.textContent = formatUsagePeriodLabel(row.period, series.grouping).slice(-5);
        plot.append(label);
      }
    });
    svg.append(plot);
    const legend = el('div', undefined, { className: 'usage-activity-legend', role: 'list' });
    [['Given out (items)', colors.given], ['Returned (items)', colors.returned], ['Reimbursed (items paid)', colors.paid]].forEach(([text, color]) => {
      const item = el('span', text, { className: 'usage-activity-legend-item', role: 'listitem' });
      const swatch = el('span', '■', { className: 'usage-activity-swatch' });
      swatch.style.color = color;
      item.prepend(swatch);
      legend.append(item);
    });
    const wrap = el('section', undefined, { className: 'usage-activity-panel' });
    const controls = el('div', undefined, { className: 'section-heading' });
    controls.append(el('h2', 'Usage activity graph'));
    const groupingWrap = el('label', 'Group by', { className: 'field' });
    const grouping = el('select', undefined, { name: 'usage-activity-grouping', id: 'usage-activity-grouping', testid: 'usage-activity-grouping' });
    [['day', 'Daily (UTC)'], ['week', 'Weekly — ISO Monday (UTC)'], ['month', 'Monthly (UTC)']].forEach(([value, label]) => grouping.append(el('option', label, { value })));
    grouping.value = usageChartGrouping;
    grouping.addEventListener('change', () => {
      usageChartGrouping = grouping.value;
      page = 'usage-tracker';
      shell();
      content.focus();
    });
    groupingWrap.append(grouping);
    controls.append(groupingWrap);
    wrap.append(controls, el('p', `Quantities are item counts grouped in ${series.timezone}. Reimbursed counts compensated materials marked paid; returns use actual return timestamps (no double counting).`, { className: 'muted' }));
    const chartWrap = el('div', undefined, { className: 'usage-activity-chart-wrap' });
    chartWrap.append(svg);
    wrap.append(chartWrap, legend);
    const total = summary.given + summary.returned + summary.paid;
    if (!total) wrap.append(el('p', 'No activity in the selected UTC window yet; bars are zero-filled for recent periods.', { className: 'empty', testid: 'usage-activity-empty' }));
    const table = el('table', undefined, { testid: 'usage-activity-table' });
    const head = el('thead'), headRow = el('tr');
    ['Period (UTC)', 'Given out (items)', 'Returned (items)', 'Reimbursed (items paid)'].forEach(label => headRow.append(el('th', label, { scope: 'col' })));
    head.append(headRow);
    table.append(head);
    const body = el('tbody');
    series.rows.forEach(row => {
      const rowEl = el('tr');
      [formatUsagePeriodLabel(row.period, series.grouping), row.given, row.returned, row.paid].forEach(cell => rowEl.append(el('td', String(cell))));
      body.append(rowEl);
    });
    table.append(body);
    const tableWrap = el('div', undefined, { className: 'table-wrap' });
    tableWrap.append(table);
    wrap.append(tableWrap);
    return wrap;
  }
  function usageTrackerPage() {
    heading('Usage tracker', 'Quantities used, lending return history, and persisted low-stock intervals.');
    const tracker = data.usageTracker || { rankings: [], returnHistory: [], lowStockIntervals: [], activityEvents: [], activityMeta: { timezone: USAGE_CHART_TIMEZONE, windows: USAGE_CHART_WINDOWS, unit: 'items' } };
    const chartRecords = data.usageRecords || [];
    const fixedNow = chartRecords.reduce((max, row) => {
      for (const key of ['givenAt', 'actualReturnAt', 'paidAt']) {
        if (!row[key]) continue;
        const t = Date.parse(row[key]);
        if (Number.isFinite(t) && t > max) max = t;
      }
      return max;
    }, Date.now());
    content.append(renderUsageActivityChart(aggregateUsageActivity(chartRecords, usageChartGrouping, fixedNow)));
    content.append(el('h2', 'Most used items'));
    content.append(table(['Item', 'Total quantity used'], (tracker.rankings || []).map(row => [row.itemName, row.totalQty])));
    content.append(el('h2', 'Return history'));
    content.append(table(['Item', 'Given', 'Returned', 'Duration'], (tracker.returnHistory || []).map(row => [row.itemName, formatDateTime(row.givenAt), formatDateTime(row.actualReturnAt), formatDuration(row.durationMs)])));
    content.append(el('h2', 'Low-stock intervals'));
    content.append(table(['Item', 'Started', 'Ended', 'Duration'], (tracker.lowStockIntervals || []).map(row => [row.itemName, formatDateTime(row.startedAt), row.endedAt ? formatDateTime(row.endedAt) : 'Ongoing', formatDuration(row.durationMs)])));
  }
  function renderPage() {
    if(page==='users')return usersPage();
    if(page==='profile')return profilePage();
    if(page==='requests')return requestsPage();
    if(page==='groups')return groupsPage();
    if(page==='inventory')return inventory();
    if(page==='usage')return usagePage();
    if(page==='usage-tracker')return usageTrackerPage();
    heading('Dashboard','A live overview of your lab.');
    const cards=el('div',undefined,{className:'metrics'});
    [['totalItems','Total items'],['lowStock','Low stock'],['outOfStock','Out of stock'],['pending','Pending requests'],['approved','Approved requests'],['rejected','Rejected requests']].forEach(([key,label])=>{const card=el('section',undefined,{className:'metric'});card.append(el('h2',label),el('p',data.dashboard?.[key]??0));cards.append(card);});content.append(cards,el('h2','Recent inventory changes'));
    content.append(table(['When','Change','By'],(data.logs||[]).slice(-12).reverse().map(log=>[formatDateTime(log.createdAt),[log.type||log.message||log.action,log.quantity,log.notes].filter(v=>v!==undefined&&v!=='').join(' · '),log.userName||log.actorName||(log.userId===data.user.id?`${data.user.firstName} ${data.user.lastName}`:`User #${log.userId}`)])));
  }
  root.append(status);notify('Loading your workspace…');
  api('/api/auth/me').then(auth=>{token=auth.csrfToken;return refresh();}).then(()=>notify('')).catch(fail);
}

