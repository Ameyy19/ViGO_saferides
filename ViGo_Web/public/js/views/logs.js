import { esc, icon, api, $, $$, fmtDT, levelBadge, downloadCSV } from '../util.js';
import { on, devices, store } from '../live.js';

export default function logs(el, params, ctx) {
  ctx.setTitle('Logs & audit', 'Device events and operator actions');
  const isAdmin = store.user.role === 'admin';
  let tab = 'events', level = '', device = '', q = '', hours = '24', rows = [];
  el.innerHTML = `
  <div class="tabs"><button data-t="events" class="on">${icon('activity', 'sm')} Device events</button>${isAdmin ? `<button data-t="audit">${icon('shield', 'sm')} Audit trail</button>` : ''}</div>
  <div class="toolbar">
    <div class="search">${icon('search', 'sm')}<input class="input" id="q" placeholder="Search…"></div>
    <div class="seg" id="lv"><button data-l="" class="on">All</button><button data-l="warn,critical">Warnings</button><button data-l="critical">Critical</button></div>
    <select class="input" id="dev" style="width:180px"><option value="">All devices</option>${devices().map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')}</select>
    <select class="input" id="hrs" style="width:140px"><option value="1">Last hour</option><option value="24" selected>Last 24 h</option><option value="168">Last 7 days</option><option value="720">Last 30 days</option><option value="">Everything</option></select>
    <span class="grow"></span><button class="btn" id="csv">${icon('download', 'sm')} Export CSV</button></div>
  <div class="card" style="overflow:auto;max-height:calc(100vh - 250px)"><table class="tbl"><thead id="th"></thead><tbody id="tb"></tbody></table></div>`;

  $$('.tabs button').forEach((b) => b.onclick = () => { tab = b.dataset.t; $$('.tabs button').forEach((x) => x.classList.toggle('on', x === b)); $('#lv').style.display = $('#dev').style.display = tab === 'events' ? '' : 'none'; load(); });
  $$('#lv button').forEach((b) => b.onclick = () => { level = b.dataset.l; $$('#lv button').forEach((x) => x.classList.toggle('on', x === b)); load(); });
  $('#dev').onchange = (e) => { device = e.target.value; load(); };
  $('#hrs').onchange = (e) => { hours = e.target.value; load(); };
  let qt; $('#q').oninput = (e) => { clearTimeout(qt); qt = setTimeout(() => { q = e.target.value; load(); }, 250); };

  const devName = (id) => (store.devices.get(id) || {}).name || id || '—';
  async function load() {
    const p = new URLSearchParams({ limit: 1000 });
    if (q) p.set('q', q);
    if (hours) p.set('from', Date.now() - Number(hours) * 3600000);
    if (tab === 'events') {
      if (level) p.set('level', level);
      if (device) p.set('device', device);
      rows = await api(`/events?${p}`);
      $('#th').innerHTML = '<tr><th>Time</th><th>Level</th><th>Device</th><th>Type</th><th>Message</th></tr>';
      $('#tb').innerHTML = rows.map((e) => `<tr><td class="mono small nowrap">${fmtDT(e.ts)}</td><td>${levelBadge(e.level)}</td><td class="small">${esc(devName(e.device_id))}</td>
        <td class="small mono muted">${esc(e.kind)}</td><td>${esc(e.message)}</td></tr>`).join('') || '<tr><td colspan="5"><div class="empty">No events.</div></td></tr>';
    } else {
      rows = await api(`/audit?${p}`);
      $('#th').innerHTML = '<tr><th>Time</th><th>User</th><th>Action</th><th>Target</th><th>Details</th><th>IP</th></tr>';
      $('#tb').innerHTML = rows.map((a) => `<tr><td class="mono small nowrap">${fmtDT(a.ts)}</td><td><b>${esc(a.username || '—')}</b></td>
        <td><span class="badge ${/failed|deleted/.test(a.action) ? 'warn' : /sos|incident/.test(a.action) ? 'crit' : 'info'}">${esc(a.action.replace(/_/g, ' '))}</span></td>
        <td class="small">${esc(a.target || '—')}</td><td class="small muted" style="max-width:360px;overflow-wrap:anywhere">${esc(a.details || '')}</td><td class="mono tiny muted">${esc(a.ip || '')}</td></tr>`).join('') || '<tr><td colspan="6"><div class="empty">No entries.</div></td></tr>';
    }
  }
  $('#csv').onclick = () => tab === 'events'
    ? downloadCSV(`vigo-events-${Date.now()}.csv`, rows, [['time', (e) => new Date(e.ts).toISOString()], ['level', (e) => e.level], ['device', (e) => e.device_id], ['type', (e) => e.kind], ['message', (e) => e.message], ['data', (e) => e.data]])
    : downloadCSV(`vigo-audit-${Date.now()}.csv`, rows, [['time', (a) => new Date(a.ts).toISOString()], ['user', (a) => a.username], ['action', (a) => a.action], ['target', (a) => a.target], ['details', (a) => a.details], ['ip', (a) => a.ip]]);

  load();
  let t;
  const off = on('event', () => { if (tab === 'events') { clearTimeout(t); t = setTimeout(load, 600); } });
  return () => off();
}
