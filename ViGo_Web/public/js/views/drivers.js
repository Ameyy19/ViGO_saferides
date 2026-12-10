import { esc, icon, api, toast, $, $$, modal, formData, avatar, fmtDate, statusBadge, confirmBox } from '../util.js';
import { devices, store, on } from '../live.js';

function resizePhoto(file) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const s = 256, c = document.createElement('canvas'); c.width = s; c.height = s;
      const g = c.getContext('2d');
      const k = Math.max(s / img.width, s / img.height);
      const w = img.width * k, h = img.height * k;
      g.drawImage(img, (s - w) / 2, (s - h) / 2, w, h);
      res(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = rej;
    img.src = URL.createObjectURL(file);
  });
}

const expiring = (d) => {
  if (!d.license_expiry) return '';
  const days = (new Date(d.license_expiry) - Date.now()) / 86400000;
  if (days < 0) return '<span class="badge crit">LICENCE EXPIRED</span>';
  if (days < 60) return '<span class="badge warn">LICENCE EXPIRES SOON</span>';
  return '';
};

export default function drivers(el, params, ctx) {
  ctx.setTitle('Drivers', 'Registered drivers and their hubs');
  const canOp = store.user.role !== 'viewer';
  if (canOp) ctx.actions(`<button class="btn primary" id="add">${icon('plus', 'sm')} Register driver</button>`).querySelector('#add').onclick = () => edit(null);
  let list = [], q = '', st = '';
  el.innerHTML = `<div class="toolbar">
    <div class="search">${icon('search', 'sm')}<input class="input" id="q" placeholder="Search name, phone, vehicle, licence…"></div>
    <div class="seg" id="st"><button data-s="" class="on">All</button><button data-s="active">Active</button><button data-s="suspended">Suspended</button><button data-s="inactive">Inactive</button></div>
    <span class="grow"></span><span class="small muted" id="cnt"></span></div><div class="cards" id="grid"></div>`;
  $('#q').oninput = (e) => { q = e.target.value.toLowerCase(); render(); };
  $$('#st button').forEach((b) => b.onclick = () => { st = b.dataset.s; $$('#st button').forEach((x) => x.classList.toggle('on', x === b)); render(); });

  async function load() { list = await api('/drivers'); render(); }
  function render() {
    const rows = list.filter((d) => (!st || d.status === st) && (!q || [d.name, d.phone, d.vehicle_reg, d.license_no, d.badge_no].join(' ').toLowerCase().includes(q)));
    $('#cnt').textContent = `${rows.length} of ${list.length}`;
    $('#grid').innerHTML = rows.map((d) => {
      const dev = d.device_id && store.devices.get(d.device_id);
      return `<div class="card drv" data-id="${d.id}">
        <div class="row">${avatar(d, 'lg')}<div class="grow" style="min-width:0"><div style="font-weight:800;font-size:15px">${esc(d.name)}</div>
          <div class="small muted">${esc(d.vehicle_type || '')} · ${esc(d.vehicle_reg || 'no vehicle')}</div></div>
          ${d.status !== 'active' ? `<span class="badge ${d.status === 'suspended' ? 'crit' : 'off'}">${esc(d.status.toUpperCase())}</span>` : ''}</div>
        <dl class="kv small"><dt>Phone</dt><dd>${esc(d.phone || '—')}</dd><dt>Licence</dt><dd class="mono">${esc(d.license_no || '—')}</dd>
          <dt>Hub</dt><dd>${dev ? `${esc(dev.name)} <span class="dot ${dev.online ? 'ok' : ''}" style="display:inline-block;margin-left:4px"></span>` : '<span class="muted">not assigned</span>'}</dd>
          <dt>Incidents</dt><dd>${d.incidents}</dd></dl>
        <div class="row wrap" style="gap:6px">${expiring(d)}</div></div>`;
    }).join('') || `<div class="empty card" style="grid-column:1/-1">${icon('idcard')}<div>No drivers match.</div></div>`;
    $$('#grid .drv').forEach((c) => c.onclick = () => edit(list.find((d) => String(d.id) === c.dataset.id)));
  }

  async function edit(d) {
    const full = d ? await api(`/drivers/${d.id}`) : null;
    let photo = full ? full.photo : null;
    const v = (k) => esc(full ? full[k] || '' : '');
    const ds = devices();
    const m = modal({
      title: full ? `Driver · ${esc(full.name)}` : 'Register driver', wide: true,
      body: `
      <form class="grid3" id="df" onsubmit="return false">
        <div class="span3 photo-pick"><div id="ph">${avatar(full || { name: '?' }, 'xl')}</div>
          <div class="col" style="gap:6px"><label class="btn sm" style="width:max-content">${icon('plus', 'sm')} Photo<input type="file" accept="image/*" id="pf" hidden></label>
          <button class="btn sm ghost" id="prm" type="button" style="width:max-content">Remove photo</button></div>
          <span class="grow"></span>
          ${full ? `<div class="col" style="gap:4px;align-items:flex-end"><span class="tiny muted">Registered ${fmtDate(full.created_at)}</span>${expiring(full)}</div>` : ''}</div>
        <div class="field span2"><label>Full name *</label><input class="input" name="name" value="${v('name')}" required></div>
        <div class="field"><label>Status</label><select class="input" name="status">${['active', 'suspended', 'inactive'].map((s) => `<option ${full && full.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
        <div class="field"><label>Mobile</label><input class="input" name="phone" value="${v('phone')}" placeholder="+91 …"></div>
        <div class="field"><label>Email</label><input class="input" name="email" value="${v('email')}"></div>
        <div class="field"><label>Badge / permit no.</label><input class="input" name="badge_no" value="${v('badge_no')}"></div>
        <div class="field"><label>Driving licence no.</label><input class="input mono" name="license_no" value="${v('license_no')}"></div>
        <div class="field"><label>Licence valid until</label><input class="input" type="date" name="license_expiry" value="${v('license_expiry')}"></div>
        <div class="field"><label>Vehicle type</label><select class="input" name="vehicle_type">${['Auto-rickshaw', 'Cab (sedan)', 'Cab (hatchback)', 'SUV', 'E-rickshaw', 'Other'].map((s) => `<option ${full && full.vehicle_type === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
        <div class="field"><label>Vehicle registration</label><input class="input mono" name="vehicle_reg" value="${v('vehicle_reg')}" placeholder="MH 12 AB 1234"></div>
        <div class="field span2"><label>Assigned ViGo hub</label><select class="input" name="device_id"><option value="">— none —</option>
          ${ds.map((x) => `<option value="${esc(x.id)}" ${full && full.device && full.device.id === x.id ? 'selected' : ''}>${esc(x.name)} (${esc(x.id)})${x.driver && (!full || x.driver.id !== full.id) ? ` · now ${esc(x.driver.name)}` : ''}</option>`).join('')}</select>
          <span class="hint">Assigning moves the hub to this driver and updates its screen.</span></div>
        <div class="field span3"><label>Address</label><input class="input" name="address" value="${v('address')}"></div>
        <div class="field"><label>Emergency contact</label><input class="input" name="emergency_name" value="${v('emergency_name')}"></div>
        <div class="field"><label>Emergency phone</label><input class="input" name="emergency_phone" value="${v('emergency_phone')}"></div>
        <div class="field span3"><label>Notes</label><textarea class="input" name="notes">${v('notes')}</textarea></div>
        ${full && full.incident_list.length ? `<div class="span3"><div class="section-title">Incident history</div>${full.incident_list.map((i) => `<a class="row small" style="padding:6px 0" href="#/incidents/${i.id}">#${i.id} ${statusBadge(i.status)} <span class="muted">${fmtDate(i.triggered_at)} · ${esc(i.device_id)}</span></a>`).join('')}</div>` : ''}
      </form>`,
      actions: [
        ...(full && store.user.role === 'admin' ? [{ label: `${icon('trash', 'sm')} Delete`, cls: 'ghost', onClick: async (mm) => {
          if (!await confirmBox(`Delete ${esc(full.name)}?`, 'Their past incidents keep the name on record.', 'Delete')) return false;
          await api(`/drivers/${full.id}`, { method: 'DELETE' }); toast('Driver deleted', 'ok'); load();
        } }] : []),
        { label: 'Cancel' },
        ...(canOp ? [{ label: full ? 'Save changes' : 'Register', cls: 'primary', onClick: async (mm) => {
          const b = formData($('#df', mm));
          b.photo = photo;
          if (!b.name.trim()) throw new Error('Name is required');
          if (full) await api(`/drivers/${full.id}`, { method: 'PUT', body: b });
          else await api('/drivers', { method: 'POST', body: b });
          toast(full ? 'Driver updated' : 'Driver registered', 'ok'); load();
        } }] : []),
      ],
    });
    $('#pf', m.el).onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { photo = await resizePhoto(f); $('#ph', m.el).innerHTML = avatar({ photo, name: '' }, 'xl'); } catch { toast('Could not read that image', 'warn'); }
    };
    $('#prm', m.el).onclick = () => { photo = null; $('#ph', m.el).innerHTML = avatar({ name: $('[name=name]', m.el).value || '?' }, 'xl'); };
  }

  load();
  const off = on('devices', render);
  return () => off();
}
