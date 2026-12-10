import { esc, icon, api, $, $$, fmtDT, dur, statusBadge, riskBadge, downloadCSV } from '../util.js';
import { on, devices } from '../live.js';

export default function incidents(el, params, ctx) {
  ctx.setTitle('Incidents', 'Every SOS, from trigger to resolution');
  let filter = sessionStorage.getItem('vigo.incf') || 'open';
  let device = '';
  let rows = [];
  el.innerHTML = `
  <div class="toolbar">
    <div class="seg" id="f">${[['open', 'Open'], ['active', 'Unacknowledged'], ['resolved', 'Resolved'], ['false_alarm', 'False alarms'], ['', 'All']]
      .map(([k, l]) => `<button data-f="${k}">${l}</button>`).join('')}</div>
    <select class="input" id="dev" style="width:200px"><option value="">All devices</option>${devices().map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')}</select>
    <span class="grow"></span>
    <button class="btn" id="csv">${icon('download', 'sm')} Export CSV</button>
  </div>
  <div class="card" style="overflow:auto"><table class="tbl"><thead><tr>
    <th>#</th><th>Status</th><th>Triggered</th><th>Device / vehicle</th><th>Driver</th><th>Zone</th><th>Response</th><th>Audio</th><th></th>
  </tr></thead><tbody id="tb"></tbody></table></div>`;

  const paint = () => $$('#f button').forEach((b) => b.classList.toggle('on', b.dataset.f === filter));
  $$('#f button').forEach((b) => b.onclick = () => { filter = b.dataset.f; sessionStorage.setItem('vigo.incf', filter); paint(); load(); });
  $('#dev').onchange = (e) => { device = e.target.value; load(); };
  paint();

  async function load() {
    const q = new URLSearchParams({ limit: 500 });
    if (filter) q.set('status', filter);
    if (device) q.set('device', device);
    rows = await api(`/incidents?${q}`);
    $('#tb').innerHTML = rows.length ? rows.map((r) => `
      <tr class="click" data-id="${r.id}">
        <td class="mono">#${r.id}</td>
        <td>${statusBadge(r.status)}</td>
        <td class="nowrap">${fmtDT(r.triggered_at)}<div class="tiny muted">${esc(r.trigger)}</div></td>
        <td><b>${esc(r.device_id)}</b><div class="small muted">${esc(r.vehicle_reg || '—')}</div></td>
        <td>${esc(r.driver_name || '—')}</td>
        <td>${r.zone_risk ? riskBadge(r.zone_risk) + `<div class="tiny muted">${esc(r.zone_name)}</div>` : '<span class="muted">—</span>'}</td>
        <td class="mono">${r.acknowledged_at ? dur((r.acknowledged_at - r.triggered_at) / 1000) : '<span style="color:#f87171">waiting</span>'}</td>
        <td>${r.recordings ? `<span class="badge info">${icon('mic', 'sm')} ${r.recordings}</span>` : '<span class="muted">—</span>'}</td>
        <td>${icon('chev')}</td></tr>`).join('')
      : `<tr><td colspan="9"><div class="empty">${icon('shield')}<div>No incidents in this view.</div></div></td></tr>`;
    $$('#tb tr[data-id]').forEach((tr) => tr.onclick = () => { location.hash = `#/incidents/${tr.dataset.id}`; });
  }
  $('#csv').onclick = () => downloadCSV(`vigo-incidents-${Date.now()}.csv`, rows, [
    ['id', (r) => r.id], ['status', (r) => r.status], ['device', (r) => r.device_id], ['vehicle', (r) => r.vehicle_reg], ['driver', (r) => r.driver_name],
    ['trigger', (r) => r.trigger], ['triggered_at', (r) => new Date(r.triggered_at).toISOString()],
    ['acknowledged_at', (r) => r.acknowledged_at ? new Date(r.acknowledged_at).toISOString() : ''], ['acknowledged_by', (r) => r.acknowledged_by],
    ['response_s', (r) => r.acknowledged_at ? Math.round((r.acknowledged_at - r.triggered_at) / 1000) : ''],
    ['resolved_at', (r) => r.resolved_at ? new Date(r.resolved_at).toISOString() : ''], ['outcome', (r) => r.outcome],
    ['lat', (r) => r.start_lat], ['lng', (r) => r.start_lng], ['zone', (r) => r.zone_name], ['zone_risk', (r) => r.zone_risk],
  ]);
  load();
  const off = on('incidents', load);
  return () => off();
}
