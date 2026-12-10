import { esc, icon, api, $, $$, fmtDT, ago, modal } from '../util.js';
import { store } from '../live.js';

export default function riders(el, params, ctx) {
  ctx.setTitle('Passengers', 'People using the ViGo SafeRide app');
  el.innerHTML = `<div class="toolbar"><div class="search">${icon('search', 'sm')}<input class="input" id="q" placeholder="Search name or phone…"></div><span class="grow"></span>
    <a class="btn" href="/app" target="_blank">${icon('ext', 'sm')} Open passenger app</a></div>
    <div class="card" style="overflow:auto"><table class="tbl"><thead><tr><th>Passenger</th><th>On board</th><th>Safety circle</th><th>Rides</th><th>SOS</th><th>Last active</th></tr></thead><tbody id="tb"></tbody></table></div>
    <div class="small muted" style="margin-top:12px">${icon('lock', 'sm')} Opening a passenger's details is written to the audit log.</div>`;
  let list = [], q = '';
  $('#q').oninput = (e) => { q = e.target.value.toLowerCase(); paint(); };
  function paint() {
    const rows = list.filter((r) => !q || `${r.name} ${r.phone}`.toLowerCase().includes(q));
    $('#tb').innerHTML = rows.map((r) => `<tr class="click" data-id="${r.id}"><td><b>${esc(r.name)}</b><div class="small muted mono">${esc(r.phone)}</div></td>
      <td>${r.on_device ? `<span class="badge ok">${esc((store.devices.get(r.on_device) || {}).name || r.on_device)}</span>` : '<span class="muted">—</span>'}</td>
      <td>${r.contacts ? `${r.joined}/${r.contacts} joined` : '<span class="badge warn">NO CONTACTS</span>'}</td><td>${r.rides}</td><td>${r.sos ? `<span class="badge crit">${r.sos}</span>` : '0'}</td>
      <td class="small">${esc(ago(r.last_seen))}</td></tr>`).join('') || `<tr><td colspan="6"><div class="empty">${icon('users')}<div>No passengers yet. Open /app on a phone to register.</div></div></td></tr>`;
    $$('#tb tr[data-id]').forEach((tr) => tr.onclick = () => open(tr.dataset.id));
  }
  async function open(id) {
    const p = await api(`/riders/${id}`);
    modal({ title: esc(p.name), wide: true, body: `<div class="grid2">
      <dl class="kv"><dt>Phone</dt><dd>${esc(p.phone)}</dd><dt>Blood group</dt><dd>${esc(p.blood_group || '—')}</dd><dt>Medical</dt><dd>${esc(p.medical_notes || '—')}</dd><dt>Joined</dt><dd>${fmtDT(p.created_at)}</dd></dl>
      <div><div class="section-title">Safety circle</div>${p.contacts.map((c) => `<div class="row" style="padding:4px 0"><b class="grow">${esc(c.name)} <span class="muted small">${esc(c.relation || '')}</span></b>
        ${c.push ? '<span class="badge ok">PUSH</span>' : ''}${c.telegram ? '<span class="badge info">TELEGRAM</span>' : ''}${!c.push && !c.telegram ? '<span class="badge off">NOT JOINED</span>' : ''}</div>`).join('') || '<div class="muted small">None</div>'}</div></div>
      <div class="section-title" style="margin-top:18px">Recent rides</div>
      <table class="tbl"><tbody>${p.rides.map((r) => `<tr><td class="small">${fmtDT(r.started_at)}</td><td>${esc(r.vehicle_reg || r.device_id)}</td><td class="small">${esc(r.driver_name || '')}</td><td class="small">${r.ended_at ? 'ended' : '<span class="badge ok">ON BOARD</span>'}</td></tr>`).join('') || '<tr><td class="muted">No rides</td></tr>'}</tbody></table>` });
  }
  api('/riders').then((r) => { list = r; paint(); });
}
