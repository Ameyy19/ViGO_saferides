import { esc, icon, api, toast, $, $$, fmtDT, fmtTime, dur, coord, statusBadge, riskBadge, avatar, modal, levelBadge, copy } from '../util.js';
import { on, store } from '../live.js';
import { makeMap, drawZones, gmaps, safeRemove } from '../map.js';
import { startListening, stopListening, drawMeter, unlockAudio } from '../audio.js';

export default function incidentDetail(el, [id], ctx) {
  ctx.setTitle(`Incident #${id}`, '<a href="#/incidents">Incidents</a> / detail');
  let map = null, inc = null, listening = false, stopMeter = null;
  const canAct = store.user.role !== 'viewer';

  async function load() {
    try { inc = await api(`/incidents/${id}`); } catch (e) { el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    render();
  }

  function render() {
    const i = inc;
    const end = i.resolved_at || Date.now();
    const steps = [
      ['Triggered', i.triggered_at, 'crit'], ['Acknowledged', i.acknowledged_at], ['Device reset', i.device_cleared_at],
      ['Investigating', i.status === 'investigating' || i.resolved_at ? (i.resolved_at || 1) : null], ['Closed', i.resolved_at],
    ];
    const dev = store.devices.get(i.device_id);
    const liveNow = dev && dev.incident && dev.incident.id === i.id;
    ctx.actions(`<button class="btn" id="print">${icon('print', 'sm')} Print report</button>`).querySelector('#print').onclick = () => window.print();
    if (stopMeter) { stopMeter(); stopMeter = null; }
    if (map) { safeRemove(map); map = null; }
    el.innerHTML = `
    <div class="card" style="margin-bottom:16px"><div class="card-b">
      <div class="row wrap" style="gap:16px">
        <div class="grow"><div class="row" style="gap:10px"><h2 style="margin:0;font-size:22px">${i.silent ? 'Silent SOS' : 'SOS'} · ${esc(i.device ? i.device.name : i.device_id)}</h2>${statusBadge(i.status)}${i.silent ? '<span class="badge track">SILENT · DRIVER NOT ALERTED</span>' : ''}${i.zone_risk ? riskBadge(i.zone_risk) : ''}</div>
          <div class="muted" style="margin-top:4px">Triggered ${fmtDT(i.triggered_at)} by ${esc(i.trigger)} · ${esc(i.vehicle_reg || '')}</div></div>
        <div class="col no-print" style="gap:8px;align-items:flex-end">
          <div class="row wrap" style="gap:8px">
            ${!i.acknowledged_at && canAct ? `<button class="btn danger" data-a="ack">${icon('check', 'sm')} Acknowledge &amp; reset device</button>` : ''}
            ${canAct && ['acknowledged', 'active'].includes(i.status) ? `<button class="btn" data-a="investigating">${icon('eye', 'sm')} Mark investigating</button>` : ''}
            ${canAct && !i.resolved_at ? `<button class="btn primary" data-a="resolve">${icon('check', 'sm')} Resolve</button><button class="btn ghost" data-a="false">False alarm</button>` : ''}
          </div>
        </div>
      </div>
      <div class="steps" style="margin-top:16px">${steps.map((s) => `<div class="${s[1] ? (s[2] || 'on') : ''}"></div>`).join('')}</div>
      <div class="row between tiny muted" style="margin-top:6px">${steps.map((s) => `<span>${s[0]}${s[1] && s[1] > 1 ? ` · ${fmtTime(s[1])}` : ''}</span>`).join('')}</div>
    </div></div>

    <div class="split">
      <div class="col" style="gap:16px">
        <div class="card"><div class="card-h"><h3>${icon('route', 'sm')} Route around the incident</h3><span class="grow"></span>
          <span class="small muted">grey: before · red: SOS active · teal: after reset</span></div>
          <div id="imap" style="height:380px"></div>
          <div class="card-b row wrap between small">
            <span>Start: <span class="mono">${coord(i.start_lat)}, ${coord(i.start_lng)}</span> ${i.start_lat != null ? `<a href="${gmaps(i.start_lat, i.start_lng)}" target="_blank" rel="noopener">${icon('ext', 'sm')}</a>` : ''}</span>
            <span>Zone: ${esc(i.zone_name || 'none')}</span>
            <span>Points: ${i.track.length}</span>
          </div></div>

        <div class="card"><div class="card-h"><h3>${icon('mic', 'sm')} Audio evidence</h3><span class="grow"></span>
          ${liveNow ? `<button class="btn sm danger no-print" id="live">${icon('vol', 'sm')} ${listening ? 'Stop live audio' : 'Listen live'}</button>` : ''}</div>
          ${liveNow ? `<div class="card-b" style="padding-bottom:0"><div class="meter"><span class="tag">LIVE</span><canvas id="imeter"></canvas></div></div>` : ''}
          <div class="card-b">${i.recordings.length ? `<table class="tbl"><thead><tr><th>Recording</th><th>Started</th><th>Length</th><th>Play</th><th></th></tr></thead><tbody>
            ${i.recordings.map((r) => `<tr><td class="small"><b>#${r.id}</b> · ${esc(r.kind)}<div class="tiny muted mono" title="SHA-256 integrity hash">${r.sha256 ? 'sha256 ' + esc(r.sha256.slice(0, 16)) + '…' : 'recording…'}</div></td>
              <td class="small nowrap">${fmtTime(r.started_at)}</td><td class="mono">${r.ended_at ? dur(r.duration_s) : '<span class="badge crit">LIVE</span>'}</td>
              <td>${r.ended_at ? `<audio controls preload="none" src="/api/recordings/${r.id}/file"></audio>` : ''}</td>
              <td>${r.ended_at ? `<a class="btn sm icon" href="/api/recordings/${r.id}/file?download=1" title="Download WAV">${icon('download', 'sm')}</a>` : ''}</td></tr>`).join('')}
            </tbody></table>` : '<div class="muted small">No audio recorded for this incident yet.</div>'}</div></div>

        <div class="card"><div class="card-h"><h3>${icon('list', 'sm')} Device events</h3></div>
          <div style="max-height:320px;overflow:auto"><table class="tbl"><tbody>
          ${i.events.map((e) => `<tr><td class="mono small nowrap">${fmtTime(e.ts)}</td><td>${levelBadge(e.level)}</td><td class="small">${esc(e.message)}</td></tr>`).join('') || '<tr><td class="muted">No events.</td></tr>'}
          </tbody></table></div></div>
      </div>

      <div class="col" style="gap:16px">
        <div class="card"><div class="card-h"><h3>${icon('idcard', 'sm')} Driver &amp; vehicle</h3></div><div class="card-b">
          ${i.driver ? `<div class="driver-card" style="margin-bottom:14px">${avatar(i.driver, 'lg')}<div><div style="font-weight:700;font-size:15px">${esc(i.driver.name)}</div>
            <div class="small muted">${esc(i.driver.vehicle_type || '')} · ${esc(i.vehicle_reg || i.driver.vehicle_reg || '')}</div></div></div>
          <dl class="kv"><dt>Phone</dt><dd>${i.driver.phone ? `<a href="tel:${esc(i.driver.phone)}">${esc(i.driver.phone)}</a>` : '—'}</dd>
            <dt>Licence</dt><dd class="mono">${esc(i.driver.license_no || '—')}</dd><dt>Badge</dt><dd>${esc(i.driver.badge_no || '—')}</dd>
            <dt>Emergency</dt><dd>${esc(i.driver.emergency_name || '—')} ${i.driver.emergency_phone ? `· <a href="tel:${esc(i.driver.emergency_phone)}">${esc(i.driver.emergency_phone)}</a>` : ''}</dd>
            <dt>Device</dt><dd>${esc(i.device_id)}</dd></dl>` : `<div class="muted">${esc(i.driver_name || 'No driver was assigned at the time.')}</div>`}
        </div></div>

        ${i.rider ? `<div class="card"><div class="card-h"><h3>${icon('user', 'sm')} Passenger (app)</h3>${i.rider_safe_at ? '<span class="grow"></span><span class="badge ok">SAYS SAFE</span>' : ''}</div><div class="card-b">
          <dl class="kv"><dt>Name</dt><dd>${esc(i.rider.name)}</dd><dt>Phone</dt><dd>${i.silent ? `${esc(i.rider.phone)} <span class="tiny" style="color:#fbbf24">(silent: avoid calling)</span>` : `<a href="tel:${esc(i.rider.phone)}">${esc(i.rider.phone)}</a>`}</dd>
          <dt>Blood group</dt><dd>${esc(i.rider.blood_group || '—')}</dd><dt>Medical</dt><dd>${esc(i.rider.medical_notes || '—')}</dd>
          <dt>Phone GPS</dt><dd class="mono">${i.phone_lat != null ? `${coord(i.phone_lat)}, ${coord(i.phone_lng)} · ${fmtTime(i.phone_at)}` : '—'}</dd></dl></div></div>
        <div class="card"><div class="card-h"><h3>${icon('bell', 'sm')} Safety circle</h3><span class="grow"></span>${canAct ? `<button class="btn sm no-print" data-a="realert">Alert again</button>` : ''}</div><div class="card-b col" style="gap:8px">
          ${i.contacts.map((c) => { const n = i.notifications.filter((x) => x.contact_name === c.name); const ok = n.some((x) => x.status === 'sent');
            return `<div class="row"><div class="grow"><b>${esc(c.name)}</b> <span class="muted small">${esc(c.relation || '')}</span><div class="tiny muted">${n.map((x) => `${esc(x.channel)}: ${esc(x.status)}`).join(' · ') || 'not alerted yet'}</div></div>${ok ? '<span class="badge ok">ALERTED</span>' : c.push || c.telegram ? '<span class="badge warn">PENDING</span>' : '<span class="badge off">NOT JOINED</span>'}</div>`; }).join('') || '<div class="small muted">The passenger has no emergency contacts.</div>'}
        </div></div>` : ''}
        <div class="card"><div class="card-h"><h3>${icon('share', 'sm')} Tracking links</h3><span class="grow"></span>${canAct ? `<button class="btn sm no-print" data-a="link">${icon('plus', 'sm')} Family link</button>` : ''}</div><div class="card-b col" style="gap:8px">
          ${i.links.map((l) => `<div class="row"><span class="badge ${l.kind === 'police' ? 'crit' : 'info'}">${l.kind.toUpperCase()}</span><span class="mono tiny grow" style="overflow:hidden;text-overflow:ellipsis">${esc(l.url)}</span><span class="tiny muted">${l.views} views</span><button class="btn sm icon no-print" data-copy="${esc(l.url)}">${icon('copy', 'sm')}</button></div>`).join('') || '<div class="small muted">No links yet.</div>'}
        </div></div>
        ${i.police_requests.length ? `<div class="card" style="border-color:rgba(239,68,68,.5)"><div class="card-h"><h3>${icon('shield', 'sm')} Police requests</h3><span class="grow"></span><span class="badge warn">DEMO</span></div><div class="card-b col">
          ${i.police_requests.map((r) => `<div><div class="row between"><b>${esc(r.family_name)}</b><span class="badge ${r.status === 'new' ? 'crit' : r.status === 'forwarded' ? 'info' : 'off'}">${r.status.toUpperCase()}</span></div>
            <div class="small muted">${esc(r.relation || '')} · ${esc(r.family_phone)} · ${fmtTime(r.created_at)}</div>${r.note ? `<div class="small" style="margin-top:4px">${esc(r.note)}</div>` : ''}
            <div class="row" style="margin-top:8px"><a class="btn sm" href="#/police">Open police desk</a>${r.police_url ? `<button class="btn sm" data-copy="${esc(r.police_url)}">${icon('copy', 'sm')} Police link</button>` : ''}</div></div>`).join('')}
        </div></div>` : ''}

        <div class="card"><div class="card-h"><h3>${icon('clock', 'sm')} Response</h3></div><div class="card-b">
          <div class="timeline">
            <div class="tl crit"><b>SOS triggered</b><span>${fmtDT(i.triggered_at)} · ${esc(i.trigger)}</span></div>
            <div class="tl ${i.acknowledged_at ? 'done' : ''}"><b>Acknowledged</b><span>${i.acknowledged_at ? `${fmtTime(i.acknowledged_at)} by ${esc(i.acknowledged_by)} · after ${dur((i.acknowledged_at - i.triggered_at) / 1000)}` : 'waiting'}</span></div>
            <div class="tl ${i.device_cleared_at ? 'done' : ''}"><b>Device back to normal</b><span>${i.device_cleared_at ? fmtTime(i.device_cleared_at) : 'not yet'}</span></div>
            <div class="tl ${i.resolved_at ? 'done' : ''}"><b>${i.status === 'false_alarm' ? 'Closed as false alarm' : 'Resolved'}</b><span>${i.resolved_at ? `${fmtTime(i.resolved_at)} by ${esc(i.resolved_by)}` : 'open'}</span></div>
          </div>
          ${i.outcome ? `<div class="small" style="margin-top:6px;padding:10px;border-radius:8px;background:var(--panel-2)"><b>Outcome:</b> ${esc(i.outcome)}</div>` : ''}
          <div class="small muted" style="margin-top:10px">Total duration: ${dur((end - i.triggered_at) / 1000)}</div>
        </div></div>

        <div class="card"><div class="card-h"><h3>${icon('edit', 'sm')} Operator notes</h3></div><div class="card-b col">
          ${i.notes.map((n) => `<div style="padding:10px;border-radius:8px;background:var(--panel-2)"><div class="small" style="white-space:pre-wrap">${esc(n.text)}</div>
            <div class="tiny muted" style="margin-top:4px">${esc(n.author)} · ${fmtDT(n.created_at)}</div></div>`).join('') || '<div class="muted small">No notes yet.</div>'}
          ${canAct ? `<textarea class="input no-print" id="note" placeholder="e.g. Called driver, passenger confirmed safe. Patrol unit 14 dispatched…"></textarea>
          <button class="btn no-print" id="addnote" style="align-self:flex-end">${icon('plus', 'sm')} Add note</button>` : ''}
        </div></div>
      </div>
    </div>`;

    map = makeMap($('#imap'), { zoom: 15, center: i.start_lat != null ? [i.start_lat, i.start_lng] : undefined });
    api('/zones').then((z) => map && drawZones(map, z)).catch(() => {});
    const before = i.track.filter((p) => p.ts < i.triggered_at && p.lat != null).map((p) => [p.lat, p.lng]);
    const clr = i.device_cleared_at || Date.now();
    const during = i.track.filter((p) => p.ts >= i.triggered_at && p.ts <= clr && p.lat != null).map((p) => [p.lat, p.lng]);
    const after = i.track.filter((p) => p.ts > clr && p.lat != null).map((p) => [p.lat, p.lng]);
    if (after.length) L.polyline(after, { color: '#2dd4bf', weight: 3, opacity: 0.6 }).addTo(map);
    if (before.length) L.polyline(before, { color: '#7d8b9d', weight: 3, opacity: 0.7, dashArray: '5 5' }).addTo(map);
    if (during.length) L.polyline(during, { color: '#ef4444', weight: 4 }).addTo(map);
    if (i.start_lat != null) L.circleMarker([i.start_lat, i.start_lng], { radius: 9, color: '#fff', weight: 2, fillColor: '#ef4444', fillOpacity: 1 }).addTo(map).bindTooltip('SOS triggered here', { permanent: false });
    const all = before.concat(during, after);
    if (all.length > 1) map.fitBounds(all, { padding: [30, 30], maxZoom: 17 });
    setTimeout(() => map && map.invalidateSize(), 60);

    $$('[data-a]', el).forEach((b) => b.onclick = () => action(b.dataset.a));
    $$('[data-copy]', el).forEach((b) => b.onclick = () => copy(b.dataset.copy));
    const addBtn = $('#addnote');
    if (addBtn) addBtn.onclick = async () => {
      const text = $('#note').value.trim(); if (!text) return;
      try { await api(`/incidents/${id}/notes`, { method: 'POST', body: { text } }); load(); } catch (e) { toast(esc(e.message), 'crit'); }
    };
    const lb = $('#live');
    if (lb) lb.onclick = async () => {
      await unlockAudio();
      if (listening) { stopListening(i.device_id); listening = false; } else { startListening(i.device_id); listening = true; }
      lb.innerHTML = `${icon('vol', 'sm')} ${listening ? 'Stop live audio' : 'Listen live'}`;
    };
    if ($('#imeter')) stopMeter = drawMeter($('#imeter'), i.device_id);
  }

  async function action(a) {
    try {
      if (a === 'ack') { const r = await api(`/incidents/${id}/ack`, { method: 'POST' }); toast(r.command.delivered ? 'Acknowledged — device reset sent' : 'Acknowledged — device offline, reset queued', 'ok'); }
      if (a === 'link') { const r = await api(`/incidents/${id}/share`, { method: 'POST' }); copy(r.url); load(); return; }
      if (a === 'realert') { const r = await api(`/incidents/${id}/alert-circle`, { method: 'POST' }); toast(`${r.filter((x) => x.ok).length} of ${r.length} alerts delivered`, 'ok'); load(); return; }
      if (a === 'investigating') await api(`/incidents/${id}/status`, { method: 'POST', body: { status: 'investigating' } });
      if (a === 'resolve' || a === 'false') {
        modal({
          title: a === 'resolve' ? 'Resolve incident' : 'Close as false alarm',
          body: `<div class="field"><label>Outcome / summary</label><textarea class="input" id="oc" placeholder="${a === 'resolve' ? 'What happened and what was done' : 'Why this was a false alarm'}"></textarea></div>`,
          actions: [{ label: 'Cancel' }, { label: a === 'resolve' ? 'Resolve' : 'Close', cls: 'primary', onClick: async (m) => {
            await api(`/incidents/${id}/status`, { method: 'POST', body: { status: a === 'resolve' ? 'resolved' : 'false_alarm', outcome: $('#oc', m).value } });
            toast('Incident closed', 'ok');
          } }],
        });
        return;
      }
    } catch (e) { toast(esc(e.message), 'crit'); }
  }

  load();
  const offs = [
    on('incident', (m) => { if (m.incident && String(m.incident.id) === String(id)) load(); }),
    on('incident_note', (m) => { if (String(m.incident_id) === String(id)) load(); }),
    on('police', (m) => { if (String(m.incident_id) === String(id)) load(); }),
    on('recording', (m) => { if (inc && m.device_id === inc.device_id) load(); }),
  ];
  return () => { offs.forEach((f) => f()); if (listening) stopListening(inc.device_id); if (stopMeter) stopMeter(); if (map) safeRemove(map); };
}
