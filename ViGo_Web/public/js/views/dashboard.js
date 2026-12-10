import { esc, icon, api, toast, $, $$, dur, coord, ago, avatar, fmtTime, copy } from '../util.js';
import { store, on, devices } from '../live.js';
import { makeMap, setBase, vehicleIcon, drawZones, gmaps, safeRemove } from '../map.js';
import { startListening, stopListening, drawMeter, player, unlockAudio } from '../audio.js';

export function oledHTML(d) {
  const t = d.tel || {};
  const clock = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (!d.online) return `<div class="oled" style="color:#334155"><div class="ol-top"><span>${esc(d.name)}</span><span>--:--</span></div><div class="ol-big" style="color:#334155">NO SIGNAL</div><div style="text-align:center">last seen ${esc(ago(d.last_seen))}</div></div>`;
  const top = `<div class="ol-top"><span>${esc(d.name)}</span><span>${t.fix ? `GPS${t.sats}` : 'GPS--'} ${t.rssi != null ? 'WiFi' : ''} ${t.bat != null ? Math.round(t.bat) + '%' : ''}</span><span>${clock}</span></div>`;
  if (d.sos_countdown && d.mode !== 'sos') return `<div class="oled">${top}<div class="ol-count">${esc(d.sos_countdown)}</div><div style="text-align:center">HOLD FOR SOS…</div></div>`;
  if (d.mode === 'sos' && d.incident && d.incident.silent) return `<div class="oled">${top}<div class="ol-big">VEHICLE NORMAL</div><div style="text-align:center;color:#c4b5fd">silent SOS — screen<br>kept normal on purpose</div></div>`;
  if (d.mode === 'sos') return `<div class="oled sos">${top}<div class="ol-big">SOS INITIATED</div><div style="text-align:center">Help arriving soon<br>Vehicle being tracked</div></div>`;
  if (d.mode === 'tracking') return `<div class="oled">${top}<div class="ol-big" style="color:#c4b5fd">TRACKING ACTIVE</div><div style="text-align:center">Vehicle being monitored<br>${(t.speed || 0).toFixed(0)} km/h</div></div>`;
  return `<div class="oled">${top}<div class="ol-big">VEHICLE NORMAL</div><div style="display:flex;justify-content:space-between"><span>${esc((d.vehicle_reg || '').replace(/\s/g, ''))}</span><span>${(t.speed || 0).toFixed(0)} km/h</span></div><div style="display:flex;justify-content:space-between"><span>${t.fix ? 'GPS OK' : 'GPS SEARCH'}</span><span>NET OK</span></div></div>`;
}

export function modeOf(d) { if (!d.online && !d.relay) return 'offline'; return d.mode === 'sos' && d.incident && d.incident.silent ? 'silent' : d.mode; }
export const modeLabel = { normal: 'Normal', sos: 'SOS', silent: 'Silent SOS', tracking: 'Tracking', offline: 'Offline' };

export default function dashboard(el, params, ctx) {
  ctx.flush();
  ctx.setTitle('Live map', 'Real-time fleet monitoring');
  el.innerHTML = `
  <div class="dash">
    <div class="kpis" id="kpis"></div>
    <div class="dash-body">
      <div class="map-wrap">
        <div class="map" id="map"></div>
        <div class="map-tools">
          <div class="seg glass" id="base"><button data-b="dark">Dark</button><button data-b="streets">Streets</button><button data-b="satellite">Satellite</button></div>
          <div class="row"><button class="btn sm glass" id="fit">${icon('target', 'sm')} Fit fleet</button>
          <button class="btn sm glass" id="follow">${icon('nav', 'sm')} Follow</button></div>
        </div>
        <div class="map-legend">
          <span><i style="background:#2dd4bf"></i>Normal</span><span><i style="background:#a78bfa"></i>Tracking</span>
          <span><i style="background:#ef4444"></i>SOS</span><span><i style="background:#5b6878"></i>Offline</span>
          <span style="border-left:1px solid var(--line-2);padding-left:12px"><i style="background:rgba(239,68,68,.4);border:1px solid #ef4444"></i>High</span>
          <span><i style="background:rgba(245,158,11,.3);border:1px solid #f59e0b"></i>Moderate</span><span><i style="background:rgba(34,197,94,.3);border:1px solid #22c55e"></i>Low risk</span>
        </div>
      </div>
      <aside class="rail">
        <div class="rail-sec"><div class="section-title">Fleet</div><div class="col" id="fleet" style="gap:8px"></div></div>
        <div id="detail"></div>
        <div class="rail-sec" style="border-bottom:0"><div class="row between"><div class="section-title" style="margin:0">Live events</div><a href="#/logs" class="small">All logs ${icon('chev', 'sm')}</a></div>
          <div class="feed" id="feed" style="margin-top:6px"></div></div>
      </aside>
    </div>
  </div>`;

  const map = makeMap($('#map'));
  const markers = new Map();
  let sel = localStorage.getItem('vigo.sel') || (devices()[0] && devices()[0].id);
  let follow = localStorage.getItem('vigo.follow') === '1';
  let stats = {};
  const trail = L.polyline([], { color: '#2dd4bf', weight: 3, opacity: 0.7 }).addTo(map);
  let listeningId = null, stopMeter = null;

  $$('#base button').forEach((b) => { b.classList.toggle('on', b.dataset.b === map._baseName); b.onclick = () => { setBase(map, b.dataset.b); $$('#base button').forEach((x) => x.classList.toggle('on', x === b)); }; });
  const setFollow = (v) => { follow = v; localStorage.setItem('vigo.follow', v ? '1' : '0'); $('#follow').classList.toggle('primary', v); };
  setFollow(follow);
  $('#follow').onclick = () => setFollow(!follow);
  $('#fit').onclick = () => fit();

  const loadZones = () => api('/zones').then((z) => drawZones(map, z)).catch(() => {});
  loadZones();

  function fit() {
    const pts = devices().filter((d) => d.tel && d.tel.lat != null).map((d) => [d.tel.lat, d.tel.lng]);
    if (pts.length === 1) map.setView(pts[0], 15);
    else if (pts.length) map.fitBounds(pts, { padding: [60, 60], maxZoom: 16 });
  }

  async function loadTrail() {
    trail.setLatLngs([]);
    if (!sel) return;
    try {
      const pts = await api(`/telemetry?device=${encodeURIComponent(sel)}&from=${Date.now() - 15 * 60000}`);
      trail.setLatLngs(pts.filter((p) => p.lat != null).map((p) => [p.lat, p.lng]));
    } catch {}
  }

  function select(id, pan) {
    sel = id; localStorage.setItem('vigo.sel', id);
    loadTrail();
    renderFleet(); renderDetail();
    const d = store.devices.get(id);
    if (pan && d && d.tel && d.tel.lat != null) map.setView([d.tel.lat, d.tel.lng], Math.max(map.getZoom(), 15));
  }

  function updateMarker(d) {
    if (!d.tel || d.tel.lat == null) return;
    const ll = [d.tel.lat, d.tel.lng];
    let m = markers.get(d.id);
    const key = `${modeOf(d)}|${Math.round((d.tel.heading || 0) / 10)}|${d.name}`;
    if (!m) {
      m = L.marker(ll, { icon: vehicleIcon(d), zIndexOffset: 1000 }).addTo(map);
      m.on('click', () => select(d.id));
      markers.set(d.id, m);
    } else m.setLatLng(ll);
    if (m._key !== key) { m.setIcon(vehicleIcon(d)); m._key = key; }
    if (d.id === sel) {
      const pts = trail.getLatLngs(), last = pts[pts.length - 1];
      if (!last || last.lat !== ll[0] || last.lng !== ll[1]) { trail.addLatLng(ll); if (pts.length > 900) trail.setLatLngs(pts.slice(-600)); }
      trail.setStyle({ color: d.mode === 'sos' ? '#ef4444' : d.mode === 'tracking' ? '#a78bfa' : '#2dd4bf' });
      if (follow) map.panTo(ll, { animate: true });
    }
  }

  function renderKpis() {
    const ds = devices();
    const online = ds.filter((d) => d.online).length;
    const sos = ds.filter((d) => d.incident && !d.incident.acknowledged_at).length;
    const trk = ds.filter((d) => d.online && d.mode === 'tracking').length;
    const k = (cls, ic, v, l) => `<div class="kpi ${cls}"><div class="ic">${icon(ic)}</div><div style="min-width:0"><div class="v">${v}</div><div class="l">${l}</div></div></div>`;
    $('#kpis').innerHTML =
      k('ok', 'hub', `${online}<span class="muted" style="font-size:14px">/${ds.length}</span>`, 'Devices online') +
      k(sos ? 'crit' : '', 'siren', sos, 'Active SOS') +
      k(trk ? 'track' : '', 'radio', trk, 'Tracking (audio)') +
      k(stats.incidents_open ? 'warn' : '', 'alert', stats.incidents_open ?? '—', 'Open incidents') +
      k('acc', 'idcard', stats.drivers_active ?? '—', 'Active drivers') +
      k('', 'clock', stats.avg_ack_s != null ? dur(stats.avg_ack_s) : '—', 'Avg. response time');
  }
  const loadStats = () => api('/stats').then((s) => { stats = s; renderKpis(); }).catch(() => {});

  function renderFleet() {
    const ds = devices();
    $('#fleet').innerHTML = ds.length ? ds.map((d) => {
      const m = modeOf(d);
      return `<div class="fleet-item ${d.id === sel ? 'sel' : ''} ${m === 'sos' || m === 'silent' ? 'sos' : ''}" data-id="${esc(d.id)}">
        <span class="dot ${m === 'sos' || m === 'silent' ? 'crit' : m === 'tracking' ? 'track' : m === 'normal' ? 'ok' : ''}"></span>
        <div class="grow" style="min-width:0"><div style="font-weight:700">${esc(d.name)} <span class="muted small mono">${esc(d.id)}</span></div>
        <div class="small muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(d.driver ? d.driver.name : 'No driver')} · ${esc(d.vehicle_reg || '—')}${d.rider ? ` · ${icon('user', 'sm')} ${esc(d.rider.name)}` : ''}</div></div>
        <span class="mode-pill ${m}" style="padding:3px 8px;font-size:10.5px">${modeLabel[m]}</span></div>`;
    }).join('') : `<div class="muted small">No devices registered. <a href="#/devices">Add one</a>.</div>`;
    $$('#fleet .fleet-item').forEach((x) => x.onclick = () => select(x.dataset.id, true));
  }

  function renderDetail() {
    const d = store.devices.get(sel);
    const box = $('#detail');
    if (!d) { box.innerHTML = ''; return; }
    const m = modeOf(d);
    const t = d.tel || {};
    const limit = Number(store.settings.speed_limit_kmh) || 50;
    const led = m === 'offline' ? '' : m === 'sos' ? 'on blink' : 'on';
    box.innerHTML = `
    <div class="rail-sec">
      <div class="dev-head"><div class="grow"><div class="dev-title">${esc(d.name)}</div>
        <div class="small muted">${d.online ? `Online · ${esc(d.ip || '')} · fw ${esc(d.fw || '?')}` : d.relay ? `<span style="color:#fbbf24">Hub internet down · relayed over Bluetooth by ${esc(d.relay.by)}'s phone</span>` : `Offline · last seen ${esc(ago(d.last_seen))}`}</div></div>
        <span class="mode-pill ${m}">${m === 'sos' ? icon('siren', 'sm') : ''}${modeLabel[m]}</span></div>
      ${d.incident ? `<div class="row" style="margin-top:12px">
          ${!d.incident.acknowledged_at ? `<button class="btn danger grow" data-act="ack">${icon('check', 'sm')} Acknowledge SOS</button>` : `<span class="badge warn grow" style="height:36px;justify-content:center">Acknowledged by ${esc(d.incident.acknowledged_by)} — resetting device</span>`}
          <a class="btn" href="#/incidents/${d.incident.id}">#${d.incident.id}</a></div>` : ''}
    </div>
    <div class="rail-sec">
      <div class="speedo"><div class="speedo-num" id="d-spd">${(t.speed || 0).toFixed(0)}<small>km/h</small></div>
        <div class="grow"><div class="row between small muted"><span>Heading <b class="mono" style="color:var(--text)" id="d-hdg">${Math.round(t.heading || 0)}°</b></span><span>Limit ${limit}</span></div>
        <div class="bar" style="margin-top:6px"><i id="d-bar" style="width:${Math.min(100, ((t.speed || 0) / (limit * 1.4)) * 100)}%;background:${(t.speed || 0) > limit ? 'var(--crit)' : 'var(--accent)'}"></i></div></div></div>
      <div class="tiles" style="margin-top:12px" id="d-tiles"></div>
      <div class="row between" style="margin-top:10px"><span class="mono small" id="d-pos">${coord(t.lat)}, ${coord(t.lng)}</span>
        <span class="row" style="gap:6px"><button class="btn sm icon" data-act="copy" title="Copy coordinates">${icon('copy', 'sm')}</button>
        <a class="btn sm icon" id="d-gm" href="${t.lat != null ? gmaps(t.lat, t.lng) : '#'}" target="_blank" rel="noopener" title="Open in Google Maps">${icon('ext', 'sm')}</a></span></div>
    </div>
    <div class="rail-sec">
      <div class="section-title">SOS module</div>
      <div class="module-row">
        <div class="mod"><span class="led ${led}"></span><div><b>Red LED</b><div class="tiny muted">${m === 'offline' ? '—' : m === 'sos' ? 'Flashing' : m === 'silent' ? 'Normal (silent)' : 'On (armed)'}</div></div></div>
        <div class="mod">${icon(d.audio_live ? 'mic' : 'micoff', 'sm')}<div><b>Mic</b><div class="tiny ${d.audio_live ? '' : 'muted'}" style="${d.audio_live ? 'color:#f87171' : ''}">${d.audio_live ? 'LIVE' : 'Off'}</div></div></div>
        <div class="mod">${icon('power', 'sm')}<div><b>Button</b><div class="tiny muted">${t.btn === false ? '<span style="color:#fbbf24">Unplugged</span>' : m === 'offline' ? '—' : d.sos_countdown ? `<span style="color:#f87171">Held ${esc(d.sos_countdown)}…</span>` : 'Ready'}</div></div></div>
      </div>
      <div class="row" style="margin-top:12px;gap:12px;align-items:stretch">
        <div style="width:190px;flex:none">${oledHTML(d)}</div>
        <div class="col grow" style="gap:6px;justify-content:center">
          <div class="tiny muted">OLED mirror</div><div class="small" style="color:var(--text-2);line-height:1.5">What the hub screen shows right now.</div></div>
      </div>
    </div>
    ${d.rider ? `<div class="rail-sec"><div class="section-title">Passenger on board (app)</div><div class="row"><div class="avatar">${icon('user', 'sm')}</div><div class="grow"><b>${esc(d.rider.name)}</b><div class="small muted">since ${fmtTime(d.rider.started_at)}</div></div><a class="small" href="tel:${esc(d.rider.phone)}">${esc(d.rider.phone)}</a></div></div>` : ''}
    <div class="rail-sec">
      <div class="section-title">Driver</div>
      ${d.driver ? `<div class="driver-card">${avatar(d.driver, 'lg')}<div class="grow" style="min-width:0">
          <div style="font-weight:700;font-size:15px">${esc(d.driver.name)}</div>
          <div class="small muted">${esc(d.vehicle_reg || '')}${d.driver.badge_no ? ` · ${esc(d.driver.badge_no)}` : ''}</div>
          ${d.driver.phone ? `<a class="small" href="tel:${esc(d.driver.phone)}">${icon('phone', 'sm')} ${esc(d.driver.phone)}</a>` : ''}</div></div>`
        : `<div class="muted small">No driver assigned. <a href="#/devices/${esc(d.id)}">Assign one</a>.</div>`}
    </div>
    <div class="rail-sec">
      <div class="section-title">Controls</div>
      ${d.mode === 'tracking' ? `<div class="meter" style="margin-bottom:10px;border-color:#3b2d5c;background:#0d0a14"><span class="tag" style="color:#c4b5fd">TRACKING · LIVE AUDIO</span><canvas id="d-meter"></canvas></div>` : ''}
      <div class="row wrap" style="gap:8px">
        ${d.mode === 'tracking'
          ? `<button class="btn violet" data-act="track_stop">${icon('x', 'sm')} Stop tracking</button>
             <button class="btn" data-act="listen">${icon(listeningId === d.id ? 'volx' : 'vol', 'sm')} ${listeningId === d.id ? 'Stop listening' : 'Listen live'}</button>`
          : `<button class="btn violet" data-act="track_start" ${d.mode === 'sos' || store.user.role === 'viewer' ? 'disabled' : ''}>${icon('radio', 'sm')} Start tracking mode</button>`}
        <button class="btn" data-act="locate" ${!d.online || store.user.role === 'viewer' ? 'disabled' : ''} title="Beep the hub buzzer">${icon('bell', 'sm')} Locate</button>
        <a class="btn" href="#/history?device=${encodeURIComponent(d.id)}">${icon('route', 'sm')} History</a>
        <a class="btn" href="#/devices/${encodeURIComponent(d.id)}">${icon('settings', 'sm')} Device</a>
      </div>
      <div class="tiny muted" style="margin-top:8px">Tracking mode turns on the cabin mic and streams audio here; the hub shows "Tracking active" and beeps a tracking pattern.</div>
    </div>`;
    renderTiles(d);
    $$('[data-act]', box).forEach((b) => b.onclick = () => act(b.dataset.act, d));
    if (stopMeter) { stopMeter(); stopMeter = null; }
    if ($('#d-meter')) stopMeter = drawMeter($('#d-meter'), d.id, '#c4b5fd');
  }

  function renderTiles(d) {
    const t = d.tel || {};
    const tile = (ic, k, v) => `<div class="tile"><div class="k">${icon(ic)} ${k}</div><div class="v">${v}</div></div>`;
    const el2 = $('#d-tiles'); if (!el2) return;
    el2.innerHTML =
      tile('sat', 'GPS', t.fix ? `${t.sats} <small>sats · ${t.hdop ?? '—'}</small>` : '<span style="color:#fbbf24">No fix</span>') +
      tile('wifi', 'Signal', t.rssi != null ? `${t.rssi} <small>dBm</small>` : '—') +
      tile('battery', 'Battery', t.bat != null ? `${Math.round(t.bat)}% <small>${t.vin === false ? 'on batt' : t.charging ? 'chg' : ''}</small>` : '—') +
      tile('zone', 'Zone', d.zone ? `<span style="color:${d.zone.risk === 'high' ? '#f87171' : d.zone.risk === 'moderate' ? '#fbbf24' : '#4ade80'}">${esc(d.zone.risk)}</span>` : '<small>none</small>') +
      tile('activity', 'G-force', t.gforce != null ? `${t.gforce.toFixed(2)} <small>g</small>` : '—') +
      tile('clock', 'Uptime', t.uptime != null ? dur(t.uptime) : '—');
  }

  function liveUpdate(d) {
    if (d.id !== sel) return;
    const t = d.tel || {};
    const limit = Number(store.settings.speed_limit_kmh) || 50;
    if ($('#d-spd')) $('#d-spd').innerHTML = `${(t.speed || 0).toFixed(0)}<small>km/h</small>`;
    if ($('#d-hdg')) $('#d-hdg').textContent = `${Math.round(t.heading || 0)}°`;
    const bar = $('#d-bar');
    if (bar) { bar.style.width = `${Math.min(100, ((t.speed || 0) / (limit * 1.4)) * 100)}%`; bar.style.background = (t.speed || 0) > limit ? 'var(--crit)' : 'var(--accent)'; }
    if ($('#d-pos')) $('#d-pos').textContent = `${coord(t.lat)}, ${coord(t.lng)}`;
    if ($('#d-gm') && t.lat != null) $('#d-gm').href = gmaps(t.lat, t.lng);
    renderTiles(d);
    const ol = $('#detail .oled');
    if (ol) ol.outerHTML = oledHTML(d);
  }

  async function act(a, d) {
    if (a === 'copy') return copy(`${d.tel.lat}, ${d.tel.lng}`);
    if (a === 'ack') {
      try { const r = await api(`/incidents/${d.incident.id}/ack`, { method: 'POST' }); toast(r.command.delivered ? 'Acknowledged — reset sent to device' : 'Acknowledged — will reach the device when it reconnects', 'ok'); }
      catch (e) { toast(esc(e.message), 'crit'); }
      return;
    }
    if (a === 'listen') {
      await unlockAudio();
      if (listeningId === d.id) { stopListening(d.id); listeningId = null; }
      else { if (listeningId) stopListening(listeningId); startListening(d.id, d.sample_rate); listeningId = d.id; }
      return renderDetail();
    }
    try {
      if (a === 'track_start') await unlockAudio();
      const r = await api(`/devices/${encodeURIComponent(d.id)}/command`, { method: 'POST', body: { cmd: a } });
      const names = { track_start: 'Tracking mode requested', track_stop: 'Tracking stop requested', locate: 'Locate beep sent' };
      toast(`${names[a] || a}${r.delivered ? '' : ' — device offline, queued'}`, r.delivered ? 'ok' : 'warn');
      if (a === 'track_start' && !listeningId) { startListening(d.id, d.sample_rate); listeningId = d.id; }
      if (a === 'track_stop' && listeningId === d.id) { stopListening(d.id); listeningId = null; }
    } catch (e) { toast(esc(e.message), 'crit'); }
  }

  const feedItem = (e) => {
    const dev = e.device_id && store.devices.get(e.device_id);
    return `<div class="feed-item"><span class="dot ${e.level === 'critical' ? 'crit' : e.level === 'warn' ? 'warn' : ''}"></span>
      <div>${esc(e.message)}${dev ? ` <span class="muted">· ${esc(dev.name)}</span>` : ''}</div><time>${fmtTime(e.ts)}</time></div>`;
  };
  function renderFeed() { $('#feed').innerHTML = store.events.slice(0, 40).map(feedItem).join('') || '<div class="muted small">No events yet.</div>'; }
  if (!store.events.length) api('/events?limit=40').then((ev) => { if (!store.events.length) { store.events.push(...ev); renderFeed(); } }).catch(() => {});

  // ---------- initial + subscriptions ----------
  const init = () => {
    if (!sel && devices()[0]) sel = devices()[0].id;
    devices().forEach(updateMarker);
    for (const [id, m] of markers) if (!store.devices.has(id)) { map.removeLayer(m); markers.delete(id); }
    renderKpis(); renderFleet(); renderDetail();
  };
  init(); renderFeed(); loadStats(); loadTrail();
  setTimeout(() => { map.invalidateSize(); if (!follow) fit(); }, 80);

  let lastRender = 0;
  const offs = [
    on('devices', init),
    on('device', (d) => { updateMarker(d); renderKpis(); renderFleet(); if (d.id === sel) renderDetail(); }),
    on('tel', (d) => {
      updateMarker(d); liveUpdate(d);
      if (Date.now() - lastRender > 3000) { lastRender = Date.now(); renderFleet(); }
    }),
    on('event', () => renderFeed()),
    on('incidents', loadStats),
    on('zones', loadZones),
  ];
  const statsT = setInterval(loadStats, 15000);
  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe($('#map'));

  return () => {
    offs.forEach((f) => f()); clearInterval(statsT); ro.disconnect();
    if (listeningId) stopListening(listeningId);
    if (stopMeter) stopMeter();
    safeRemove(map);
  };
}
