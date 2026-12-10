import { esc, icon, api, toast, $, $$, fmtDT, copy } from '../util.js';
import { on, store } from '../live.js';

export default function policeDesk(el, params, ctx) {
  ctx.setTitle('Police desk', 'Family requests for police help (demonstration)');
  el.innerHTML = `<div class="card card-b" style="margin-bottom:16px;border-color:rgba(245,158,11,.5);background:rgba(245,158,11,.06)"><div class="row" style="align-items:flex-start">${icon('alert')}
    <div class="small" style="line-height:1.6"><b>Demo mode: ViGo is not connected to 112 / ERSS.</b> When a family member taps "Get police help" on a tracking link, the request lands here with a secure police link (passenger, family contact, driver, vehicle, live map, cabin audio, evidence).
    In production, the operator would forward that link to the 112 or police control room. Here, "Mark forwarded" only records the step.</div></div></div>
    <div class="toolbar"><div class="seg" id="f"><button data-f="open" class="on">Open</button><button data-f="">All</button></div></div>
    <div class="col" id="list"></div>`;
  let filter = 'open';
  $$('#f button').forEach((b) => b.onclick = () => { filter = b.dataset.f; $$('#f button').forEach((x) => x.classList.toggle('on', x === b)); load(); });
  async function load() {
    const rows = await api(`/police-requests${filter ? '?status=open' : ''}`);
    $('#list').innerHTML = rows.map((r) => `<div class="card"><div class="card-h"><span class="badge ${r.status === 'new' ? 'crit' : r.status === 'forwarded' ? 'info' : 'off'}">${r.status.toUpperCase()}</span>
        <h3>Request #${r.id} · incident <a href="#/incidents/${r.incident_id}">#${r.incident_id}</a></h3>${r.silent ? '<span class="badge track">SILENT SOS</span>' : ''}<span class="grow"></span><span class="small muted">${fmtDT(r.created_at)}</span></div>
      <div class="card-b grid3">
        <dl class="kv"><dt>Requested by</dt><dd>${esc(r.family_name)}</dd><dt>Relation</dt><dd>${esc(r.relation || '—')}</dd><dt>Phone</dt><dd>${esc(r.family_phone)}</dd></dl>
        <dl class="kv"><dt>Passenger</dt><dd>${esc(r.rider_name || '—')}</dd><dt>Phone</dt><dd>${esc(r.rider_phone || '—')}</dd><dt>SOS status</dt><dd>${esc(r.incident_status || '—')}</dd></dl>
        <dl class="kv"><dt>Vehicle</dt><dd class="mono">${esc(r.vehicle_reg || '—')}</dd><dt>Driver</dt><dd>${esc(r.driver_name || '—')}</dd><dt>Note</dt><dd>${esc(r.note || '—')}</dd></dl>
      </div>
      <div class="card-b row wrap" style="border-top:1px solid var(--line);gap:8px">
        ${r.police_url ? `<a class="btn" href="${esc(r.police_url)}" target="_blank">${icon('ext', 'sm')} Open police packet</a><button class="btn" data-copy="${esc(r.police_url)}">${icon('copy', 'sm')} Copy police link</button>` : ''}
        <button class="btn" data-demo="1">${icon('phone', 'sm')} Call 112 (demo)</button>
        <span class="grow"></span>
        ${store.user.role !== 'viewer' && r.status !== 'forwarded' && r.status !== 'closed' ? `<button class="btn primary" data-st="forwarded" data-id="${r.id}">${icon('send', 'sm')} Mark forwarded</button>` : ''}
        ${store.user.role !== 'viewer' && r.status !== 'closed' ? `<button class="btn ghost" data-st="closed" data-id="${r.id}">Close</button>` : ''}
      </div></div>`).join('') || `<div class="card empty">${icon('shield')}<div>No police requests.</div></div>`;
    $$('[data-copy]', el).forEach((b) => b.onclick = () => copy(b.dataset.copy));
    $$('[data-demo]', el).forEach((b) => b.onclick = () => toast('Demo only: no call is placed. In production this would open the 112 hand-off.', 'warn'));
    $$('[data-st]', el).forEach((b) => b.onclick = async () => { try { await api(`/police-requests/${b.dataset.id}`, { method: 'POST', body: { status: b.dataset.st } }); load(); } catch (e) { toast(esc(e.message), 'crit'); } });
  }
  load();
  const off = on('police', load);
  return () => off();
}
