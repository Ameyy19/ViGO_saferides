import { esc, icon, api, toast, $, $$, ago, dur, fmtTime, fmtDT, levelBadge, formData, copy, confirmBox, avatar, modal } from '../util.js';
import { on, store } from '../live.js';
import { modeOf, modeLabel, oledHTML } from './dashboard.js';
import { firmwareSnippet } from './devices.js';

export default function deviceDetail(el, [id], ctx) {
  ctx.setTitle(id, '<a href="#/devices">Devices</a> / detail');
  const isAdmin = store.user.role === 'admin';
  const canOp = store.user.role !== 'viewer';
  let row = null, info = null, drivers = [], showKey = false;

  async function load() {
    try {
      [row, info, drivers] = await Promise.all([api(`/devices/${encodeURIComponent(id)}`), api('/server-info'), api('/drivers')]);
    } catch (e) { el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    ctx.setTitle(row.name, `<a href="#/devices">Devices</a> / ${esc(row.id)}`);
    render();
    loadEvents();
  }

  function render() {
    const d = store.devices.get(id) || row.live;
    const m = modeOf(d);
    el.innerHTML = `
    <div class="split">
      <div class="col" style="gap:16px">
        <div class="card"><div class="card-h"><h3>${icon('hub', 'sm')} Status</h3><span class="grow"></span><button class="btn sm" id="qr">${icon('qr', 'sm')} QR sticker</button><span class="mode-pill ${m}">${modeLabel[m]}</span></div>
          <div class="card-b"><div class="row" style="gap:18px;align-items:flex-start">
            <div style="width:220px;flex:none" id="oled">${oledHTML(d)}</div>
            <div class="tiles grow" id="health"></div></div></div></div>

        <div class="card"><div class="card-h"><h3>${icon('zap', 'sm')} Remote commands</h3></div><div class="card-b">
          <div class="row wrap" style="gap:8px">
            ${d.mode === 'tracking' ? `<button class="btn violet" data-c="track_stop" ${canOp ? '' : 'disabled'}>${icon('x', 'sm')} Stop tracking</button>`
              : `<button class="btn violet" data-c="track_start" ${canOp && d.mode !== 'sos' ? '' : 'disabled'}>${icon('radio', 'sm')} Start tracking mode</button>`}
            <button class="btn" data-c="locate" ${canOp ? '' : 'disabled'}>${icon('bell', 'sm')} Locate beep</button>
            <button class="btn" data-c="buzzer_test" ${canOp ? '' : 'disabled'}>${icon('vol', 'sm')} Buzzer &amp; LED test</button>
            <button class="btn warn" data-c="reboot" ${isAdmin ? '' : 'disabled'}>${icon('power', 'sm')} Reboot hub</button>
            ${d.incident && !d.incident.acknowledged_at ? `<button class="btn danger" data-c="ack">${icon('check', 'sm')} Acknowledge SOS</button>` : ''}
          </div>
          <div class="small muted" style="margin-top:10px">Commands sent while the hub is offline are queued (tracking and SOS reset) and delivered when it reconnects.</div>
        </div></div>

        <div class="card"><div class="card-h"><h3>${icon('list', 'sm')} Recent events</h3><span class="grow"></span><a class="small" href="#/logs">Open logs</a></div>
          <div style="max-height:360px;overflow:auto"><table class="tbl"><tbody id="ev"></tbody></table></div></div>
      </div>

      <div class="col" style="gap:16px">
        <div class="card"><div class="card-h"><h3>${icon('edit', 'sm')} Assignment</h3></div><div class="card-b">
          <form id="f" class="col" style="gap:12px">
            <div class="field"><label>Display name</label><input class="input" name="name" value="${esc(row.name)}" ${canOp ? '' : 'disabled'}></div>
            <div class="field"><label>Vehicle registration</label><input class="input" name="vehicle_reg" value="${esc(row.vehicle_reg || '')}" ${canOp ? '' : 'disabled'}></div>
            <div class="field"><label>Driver</label><select class="input" name="driver_id" ${canOp ? '' : 'disabled'}><option value="">— none —</option>
              ${drivers.map((x) => `<option value="${x.id}" ${x.id === row.driver_id ? 'selected' : ''}>${esc(x.name)}${x.device_id && x.device_id !== row.id ? ` (on ${esc(x.device_id)})` : ''}</option>`).join('')}</select>
              <span class="hint">The driver's name and vehicle are pushed to the hub screen.</span></div>
            <div class="field"><label>Notes</label><textarea class="input" name="notes" ${canOp ? '' : 'disabled'}>${esc(row.notes || '')}</textarea></div>
            ${isAdmin ? `<label class="check"><input type="checkbox" name="enabled" ${row.enabled ? 'checked' : ''}> Device enabled (disabled hubs are refused)</label>` : ''}
            ${canOp ? `<button class="btn primary" type="submit">${icon('check', 'sm')} Save</button>` : ''}
          </form></div></div>

        ${isAdmin ? `<div class="card"><div class="card-h"><h3>${icon('key', 'sm')} Connection</h3></div><div class="card-b col" style="gap:12px">
          <div class="field"><label>Device key</label><div class="row"><input class="input mono" readonly value="${showKey ? esc(row.api_key) : '••••••••••••••••••••••••'}">
            <button class="btn icon" id="reveal" title="Show">${icon('eye', 'sm')}</button><button class="btn icon" id="ck" title="Copy">${icon('copy', 'sm')}</button></div></div>
          <div class="field"><label>Firmware config</label><div class="code">${esc(firmwareSnippet(showKey ? row : { ...row, api_key: '' }, info))}</div></div>
          <div class="small muted">Server addresses on this laptop: ${(info.ips || []).map((x) => `<span class="mono">${esc(x)}:${info.port}</span>`).join(', ') || 'none found'}</div>
          <div class="row"><button class="btn sm" id="cs">${icon('copy', 'sm')} Copy config</button><button class="btn sm warn" id="rot">${icon('refresh', 'sm')} Rotate key</button>
            <span class="grow"></span><button class="btn sm danger" id="del">${icon('trash', 'sm')} Delete</button></div>
        </div></div>` : ''}
      </div>
    </div>`;
    renderHealth();
    $('#qr').onclick = () => {
      const src = `/api/devices/${encodeURIComponent(id)}/qr.svg?ts=${Date.now()}`;
      const html = `<div class="qr-sticker" id="stk"><div style="font-weight:900;font-size:26px;letter-spacing:-.03em">Vi<span style="color:#0d9488">Go</span> SafeRide</div>
        <div style="font-size:13px;margin:4px 0 10px">Scan to ride safe · SOS · live tracking</div><img src="${src}" alt="QR"><div style="font-family:monospace;font-weight:700;font-size:20px;margin-top:8px">${esc(row.id)}</div>
        <div style="font-size:12px">${esc(row.vehicle_reg || '')}</div></div>`;
      modal({ title: 'Passenger QR sticker', body: `<div style="display:grid;place-items:center">${html}</div><p class="small muted" style="margin-bottom:0">Stick this inside the cab. Scanning it opens the ViGo app and boards the passenger on this vehicle. The link uses this server's public address, so print it after setting the Public URL in Settings.</p>`,
        actions: [{ label: 'Close' }, { label: `${icon('print', 'sm')} Print`, cls: 'primary', onClick: () => { const w = window.open('', '_blank'); w.document.write(`<html><head><title>${esc(row.id)}</title><style>body{font-family:Inter,Arial,sans-serif;display:grid;place-items:center;min-height:90vh}.qr-sticker{width:320px;border:2px dashed #94a3b8;border-radius:18px;padding:18px;text-align:center}.qr-sticker img{width:220px;height:220px}</style></head><body>${html.replace(src, location.origin + src)}<script>setTimeout(()=>print(),400)<\/script></body></html>`); w.document.close(); return false; } }] });
    };
    $$('[data-c]', el).forEach((b) => b.onclick = () => command(b.dataset.c));
    $('#f') && ($('#f').onsubmit = save);
    if (isAdmin) {
      $('#reveal').onclick = () => { showKey = !showKey; render(); };
      $('#ck').onclick = () => copy(row.api_key);
      $('#cs').onclick = () => copy(firmwareSnippet(row, info));
      $('#rot').onclick = async () => {
        if (!await confirmBox('Rotate device key?', 'The hub will be disconnected until you flash the new key into its firmware.', 'Rotate', 'warn')) return;
        const r = await api(`/devices/${encodeURIComponent(id)}/rotate-key`, { method: 'POST' });
        row.api_key = r.api_key; showKey = true; render(); toast('New key generated', 'ok');
      };
      $('#del').onclick = async () => {
        if (!await confirmBox(`Delete ${esc(row.name)}?`, 'The hub will be refused from now on. Incidents, recordings and logs are kept.', 'Delete')) return;
        await api(`/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast('Device deleted', 'ok'); location.hash = '#/devices';
      };
    }
  }

  function renderHealth() {
    const d = store.devices.get(id) || row.live;
    const t = d.tel || {}, hw = t.hw || {};
    const tile = (ic, k, v) => `<div class="tile"><div class="k">${icon(ic)} ${k}</div><div class="v">${v}</div></div>`;
    const ok = (v) => v == null ? '<small>—</small>' : v ? '<span style="color:#4ade80">OK</span>' : '<span style="color:#f87171">FAULT</span>';
    if (!$('#health')) return;
    $('#health').innerHTML =
      tile('wifi', 'Link', d.online ? `${t.rssi ?? '—'} <small>dBm</small>` : '<span style="color:#f87171">offline</span>') +
      tile('sat', 'GPS', t.fix ? `${t.sats} <small>sats</small>` : '<small>no fix</small>') +
      tile('battery', 'Backup batt', t.bat != null ? `${Math.round(t.bat)}%` : '—') +
      tile('power', 'Vehicle pwr', t.vin == null ? '—' : t.vin ? '<span style="color:#4ade80">ON</span>' : '<span style="color:#fbbf24">OFF</span>') +
      tile('clock', 'Uptime', t.uptime != null ? dur(t.uptime) : '—') +
      tile('cpu', 'Free heap', t.heap ? `${Math.round(t.heap / 1024)} <small>KB</small>` : '—') +
      tile('hub', 'OLED', ok(hw.oled)) + tile('activity', 'MPU6050', ok(hw.mpu)) + tile('sat', 'GPS module', ok(hw.gps)) +
      tile('thermo', 'Board temp', t.temp != null ? `${t.temp.toFixed(1)}<small>°C</small>` : '—') +
      tile('activity', 'Tilt', t.tilt != null ? `${t.tilt}<small>°</small>` : '—') +
      tile('mic', 'Mic', d.audio_live ? '<span style="color:#f87171">LIVE</span>' : '<small>off</small>');
    const ol = $('#oled'); if (ol) ol.innerHTML = oledHTML(d);
  }

  async function loadEvents() {
    const ev = await api(`/events?device=${encodeURIComponent(id)}&limit=60`);
    const tb = $('#ev'); if (!tb) return;
    tb.innerHTML = ev.map((e) => `<tr><td class="mono small nowrap">${fmtDT(e.ts)}</td><td>${levelBadge(e.level)}</td><td class="small">${esc(e.message)}</td></tr>`).join('') || '<tr><td class="muted">No events.</td></tr>';
  }

  async function command(c) {
    try {
      const d = store.devices.get(id);
      if (c === 'ack') { await api(`/incidents/${d.incident.id}/ack`, { method: 'POST' }); toast('Acknowledged', 'ok'); return; }
      if (c === 'reboot' && !await confirmBox('Reboot the hub?', 'It will be offline for a few seconds.', 'Reboot', 'warn')) return;
      const r = await api(`/devices/${encodeURIComponent(id)}/command`, { method: 'POST', body: { cmd: c } });
      toast(r.delivered ? 'Command sent' : 'Device offline — command queued', r.delivered ? 'ok' : 'warn');
    } catch (e) { toast(esc(e.message), 'crit'); }
  }

  async function save(e) {
    e.preventDefault();
    const b = formData(e.target);
    b.driver_id = b.driver_id ? Number(b.driver_id) : null;
    try { row = { ...row, ...(await api(`/devices/${encodeURIComponent(id)}`, { method: 'PUT', body: b })) }; toast('Saved — hub screen updated', 'ok'); }
    catch (err) { toast(esc(err.message), 'crit'); }
  }

  load();
  let lastFull = '';
  const offs = [
    on('tel', (d) => { if (d.id === id) renderHealth(); }),
    on('device', (d) => { if (d.id === id && row) { const k = `${d.mode}|${!!d.incident}|${d.online}`; if (k !== lastFull) { lastFull = k; render(); loadEvents(); } else renderHealth(); } }),
    on('event', (e) => { if (e.device_id === id) loadEvents(); }),
  ];
  return () => offs.forEach((f) => f());
}
