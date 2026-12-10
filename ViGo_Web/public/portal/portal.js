// Family tracking page (/t/<token>) and police assistance packet (/p/<token>).
// Watch-only: nobody can raise or cancel an SOS from here.
import { icon, esc, dur, coord } from '/js/util.js';
import { addBase } from '/js/tiles.js';

const $ = (s, el = document) => el.querySelector(s);
const root = $('#root');
const police = location.pathname.startsWith('/p/');
const token = location.pathname.split('/')[2];
const S = { data: null, device: null, incident: null, phone: null, map: null, marks: {}, trail: [], audio: null, listening: false };

function toast(msg, type = '') { const el = document.createElement('div'); el.className = `toast ${type}`; el.innerHTML = msg; $('#toast').appendChild(el); setTimeout(() => el.remove(), 4000); }
const avatar = (d) => `<div class="avatar">${d && d.photo ? `<img src="${esc(d.photo)}" alt="">` : esc(String(d && d.name || '?').split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase())}</div>`;
const fmt = (ts) => (ts ? new Date(ts).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'medium' }) : '—');
const isOpen = () => S.incident && !S.incident.resolved_at && !S.incident.device_cleared_at;

async function load() {
  const r = await fetch(`/api/${police ? 'police' : 'portal'}/${token}`);
  if (!r.ok) {
    root.innerHTML = `<div class="p-wrap"><div class="p-head"><img src="/img/favicon.svg" width="28" alt=""><b>ViGo SafeRide</b></div>
      <div class="p-alert closed"><h1>This link has ended</h1><p class="muted">The trip or SOS it was tracking is over, or the link was closed. If you are worried about someone, call them or, in an emergency, dial 112.</p></div></div>`;
    return;
  }
  S.data = await r.json();
  S.device = S.data.device;
  S.incident = S.data.incident ? (police ? { ...S.data.incident, silent: !!S.data.incident.silent } : S.data.incident) : null;
  if (S.incident && S.incident.phone_lat != null) S.phone = { lat: S.incident.phone_lat, lng: S.incident.phone_lng };
  render();
  socket();
}

function headline() {
  const who = esc(police ? (S.data.rider ? S.data.rider.name : 'Passenger') : S.data.rider || 'Your contact');
  const i = S.incident;
  if (i && isOpen()) {
    return i.silent
      ? `<div class="p-alert silent"><div class="row between"><span class="chip" style="background:rgba(255,255,255,.18);color:#fff;border:0">${icon('eyeoff', 'sm')} SILENT SOS</span><span class="mono" id="tmr"></span></div>
        <h1 style="margin-top:12px">${who} needs help — quietly</h1><p style="margin:8px 0 0;opacity:.92;line-height:1.5">${police ? 'The passenger triggered a silent alarm: the driver has not been alerted.' : `<b>Please don't call ${who}.</b> They raised a silent alarm and may not be able to speak. The ViGo control room is on it, and you can follow and listen below.`}</p></div>`
      : `<div class="p-alert sos"><div class="row between"><span class="chip" style="background:rgba(255,255,255,.18);color:#fff;border:0">${icon('siren', 'sm')} SOS ACTIVE</span><span class="mono" id="tmr"></span></div>
        <h1 style="margin-top:12px">${who} pressed SOS</h1><p style="margin:8px 0 0;opacity:.92;line-height:1.5">The ViGo control room has been alerted. Follow the cab live and listen to the cabin below.</p></div>`;
  }
  if (i && !isOpen()) return `<div class="p-alert closed"><h1>${icon('check')} SOS closed</h1><p class="muted" style="margin:8px 0 0">The control room closed this SOS ${i.resolved_at ? `at ${fmt(i.resolved_at)}` : ''}. ${police ? '' : 'Call your contact to check in.'}</p></div>`;
  return `<div class="p-alert trip"><span class="chip info">${icon('car', 'sm')} LIVE TRIP</span><h1 style="margin-top:12px">${who} is sharing a ViGo ride</h1>
    <p style="margin:8px 0 0;opacity:.9">You can follow the cab until the ride ends. If ${who} raises an SOS, this page switches to emergency mode on its own.</p></div>`;
}

function render() {
  const d = S.device || {}, i = S.incident;
  root.innerHTML = `<div class="p-wrap">
    <div class="p-head"><img src="/img/favicon.svg" width="28" alt=""><b style="font-size:18px">Vi<span style="color:var(--accent)">Go</span> ${police ? 'Police packet' : 'Live tracking'}</b><span class="grow"></span>
      ${police ? '<span class="chip warn">DEMO</span>' : `<span class="chip ${d.online ? 'ok' : d.relay ? 'warn' : ''}" id="live">${d.online || d.relay ? '● live' : 'last known'}</span>`}</div>
    ${police ? `<div class="banner demo" style="margin-bottom:14px">${icon('alert')}<div><b>Demonstration.</b> In production this packet would be handed to the 112 / police control room. In this demo it has not been sent to any police service.</div></div>` : ''}
    ${headline()}
    <div class="p-map"><div class="map" id="map"></div></div>
    <div class="row between small muted" style="margin-top:8px"><span id="upd"></span><span class="mono" id="pos"></span></div>
    ${!police ? `<div class="p-actions">
      <button class="btn" id="listen" ${isOpen() ? '' : 'disabled'}>${icon('vol', 'lg')}<span>${isOpen() ? 'Listen to cab' : 'Audio only in SOS'}</span></button>
      <a class="btn" id="nav" target="_blank" rel="noopener">${icon('nav', 'lg')}<span>Take me to them</span></a>
      <button class="btn ${S.data.police ? '' : 'danger'}" id="pol" ${i && isOpen() ? '' : 'disabled'}>${icon('shield', 'lg')}<span>${S.data.police ? 'Police requested' : 'Get police help'}</span></button>
    </div>` : `<div class="row" style="margin-top:12px;gap:10px"><button class="btn grow" id="listen" ${isOpen() ? '' : 'disabled'}>${icon('vol')} Listen live</button><a class="btn grow" id="nav" target="_blank" rel="noopener">${icon('nav')} Directions</a></div>`}
    <div class="meter ${S.listening ? '' : 'hidden'}" style="margin-top:10px" id="mbox"><canvas id="meter"></canvas></div>
    ${S.data.police && !police ? `<div class="banner info" style="margin-top:12px">${icon('shield')}<div>Police help was requested by ${esc(S.data.police.family_name)} at ${fmt(S.data.police.created_at)}. The ViGo control room is handling it (status: <b>${esc(S.data.police.status)}</b>, demo).</div></div>` : ''}
    <div class="p-grid">
      <div class="card"><div class="row">${avatar(d.driver)}<div class="grow"><div class="tiny muted" style="font-weight:700;letter-spacing:.08em">DRIVER</div><div style="font-weight:800;font-size:17px">${esc(d.driver ? d.driver.name : '—')}</div>
        <div class="small muted">${d.driver && d.driver.badge_no ? `Badge ${esc(d.driver.badge_no)}` : ''}</div></div></div>
        <dl class="kv" style="margin-top:12px"><dt>Vehicle</dt><dd class="mono">${esc(d.vehicle_reg || '—')}</dd><dt>ViGo hub</dt><dd>${esc(d.name || '')}</dd>
        ${police && d.driver ? `<dt>Driver phone</dt><dd>${esc(S.data.driver && S.data.driver.phone || '—')}</dd><dt>Licence</dt><dd class="mono">${esc(S.data.driver && S.data.driver.license_no || '—')}</dd>` : ''}</dl></div>
      <div class="card"><div class="tiny muted" style="font-weight:700;letter-spacing:.08em">RIGHT NOW</div>
        <div class="stats" style="grid-template-columns:repeat(3,1fr);margin-top:10px" id="stats"></div>
        <div class="small muted" style="margin-top:10px" id="zone"></div></div>
    </div>
    ${i ? `<div class="card" style="margin-top:12px"><div class="tiny muted" style="font-weight:700;letter-spacing:.08em;margin-bottom:6px">RESPONSE</div><div id="steps"></div></div>` : ''}
    ${police ? policeExtra() : ''}
    <div class="tiny muted center" style="margin-top:22px">ViGo SafeRide · this page can only watch. It cannot raise, change or cancel an SOS.</div>
  </div>`;
  initMap();
  paint();
  $('#listen') && ($('#listen').onclick = toggleListen);
  const pb = $('#pol'); if (pb && !S.data.police) pb.onclick = policeForm;
  clearInterval(S.tick); S.tick = setInterval(paint, 1000);
}

function policeExtra() {
  const r = S.data.request || {}, p = S.data.rider || {}, inc = S.data.incident || {};
  return `<div class="p-grid">
    <div class="card"><div class="tiny muted" style="font-weight:700;letter-spacing:.08em;margin-bottom:8px">PASSENGER</div><dl class="kv">
      <dt>Name</dt><dd>${esc(p.name || inc.rider_name || '—')}</dd><dt>Phone</dt><dd>${esc(p.phone || inc.rider_phone || '—')}</dd>
      <dt>Blood group</dt><dd>${esc(p.blood_group || '—')}</dd><dt>Medical</dt><dd>${esc(p.medical_notes || '—')}</dd></dl></div>
    <div class="card"><div class="tiny muted" style="font-weight:700;letter-spacing:.08em;margin-bottom:8px">REQUESTED BY (FAMILY)</div><dl class="kv">
      <dt>Name</dt><dd>${esc(r.family_name || '—')}</dd><dt>Phone</dt><dd>${esc(r.family_phone || '—')}</dd><dt>Relation</dt><dd>${esc(r.relation || '—')}</dd>
      <dt>Note</dt><dd>${esc(r.note || '—')}</dd><dt>At</dt><dd>${fmt(r.created_at)}</dd></dl></div>
  </div>
  <div class="card" style="margin-top:12px"><div class="tiny muted" style="font-weight:700;letter-spacing:.08em;margin-bottom:8px">INCIDENT #${inc.id}</div><dl class="kv">
    <dt>Type</dt><dd>${inc.silent ? 'Silent SOS (driver not alerted)' : 'SOS'} · via ${esc(inc.trigger)}</dd><dt>Triggered</dt><dd>${fmt(inc.triggered_at)}</dd>
    <dt>Start point</dt><dd class="mono">${coord(inc.start_lat)}, ${coord(inc.start_lng)}</dd><dt>Risk zone</dt><dd>${esc(inc.zone_name || 'none')}${inc.zone_risk ? ` (${esc(inc.zone_risk)})` : ''}</dd></dl></div>
  <div class="card" style="margin-top:12px"><div class="tiny muted" style="font-weight:700;letter-spacing:.08em;margin-bottom:8px">AUDIO EVIDENCE</div>
    ${(S.data.recordings || []).filter((x) => x.ended_at).map((x) => `<div style="margin-bottom:10px"><div class="small">#${x.id} · ${fmt(x.started_at)} · ${dur(x.duration_s)} <span class="muted mono tiny">sha256 ${esc((x.sha256 || '').slice(0, 12))}…</span></div>
      <audio controls preload="none" src="/api/police/${token}/recordings/${x.id}"></audio></div>`).join('') || '<div class="small muted">No finished recordings yet.</div>'}</div>
  <div class="card" style="margin-top:12px"><div class="tiny muted" style="font-weight:700;letter-spacing:.08em;margin-bottom:8px">CONTROL ROOM LOG</div>
    ${(S.data.notes || []).map((n) => `<div class="small" style="padding:8px 0;border-bottom:1px solid var(--line)"><b>${esc(n.author)}</b> <span class="muted">${fmt(n.created_at)}</span><div>${esc(n.text)}</div></div>`).join('') || '<div class="small muted">No notes.</div>'}</div>`;
}

function paint() {
  const d = S.device || {}, t = d.tel || {}, i = S.incident;
  const st = $('#stats');
  if (st) st.innerHTML = `<div class="stat"><div class="v">${(t.speed || 0).toFixed(0)}</div><div class="k">km/h</div></div>
    <div class="stat"><div class="v">${t.fix ? t.sats : '—'}</div><div class="k">GPS</div></div>
    <div class="stat"><div class="v" style="font-size:15px">${d.online ? 'Wi-Fi' : d.relay ? 'Phone' : 'Off'}</div><div class="k">hub link</div></div>`;
  const z = $('#zone'); if (z) z.innerHTML = d.zone ? `${icon('zone', 'sm')} In a <b>${esc(d.zone.risk)}-risk</b> area` : 'Not in a flagged risk area';
  const tm = $('#tmr'); if (tm && i) tm.textContent = dur((Date.now() - i.triggered_at) / 1000);
  const up = $('#upd'); if (up) up.textContent = d.last_seen ? `Updated ${Math.max(0, Math.round((Date.now() - d.last_seen) / 1000))} s ago` : '';
  const pp = t.lat != null ? t : S.phone;
  const ps = $('#pos'); if (ps && pp) ps.textContent = `${coord(pp.lat)}, ${coord(pp.lng)}`;
  const nav = $('#nav'); if (nav && pp) nav.href = `https://www.google.com/maps/dir/?api=1&destination=${pp.lat},${pp.lng}&travelmode=driving`;
  const steps = $('#steps');
  if (steps && i) {
    const s = (ok, t1, t2) => `<div class="step ${ok ? 'done' : 'wait'}"><div class="si">${icon(ok ? 'check' : 'clock', 'sm')}</div><div class="grow"><b>${t1}</b><div class="small muted">${t2}</div></div></div>`;
    steps.innerHTML = s(true, 'SOS received by the ViGo control room', fmt(i.triggered_at)) +
      s(!!i.acknowledged_at, 'Operator responding', i.acknowledged_at ? fmt(i.acknowledged_at) : 'waiting…') +
      (i.rider_safe_at ? s(true, 'Passenger says they are safe', fmt(i.rider_safe_at)) : '') +
      s(!!i.resolved_at, 'Closed', i.resolved_at ? fmt(i.resolved_at) : 'open');
  }
  updateMap();
}

function initMap() {
  const d = S.device || {}, t = d.tel || {};
  const c = t.lat != null ? [t.lat, t.lng] : S.phone ? [S.phone.lat, S.phone.lng] : [18.5204, 73.8567];
  if (S.map) S.map.remove();
  S.marks = {};
  S.map = L.map($('#map'), { zoomControl: true }).setView(c, 16);
  addBase(S.map);
  S.marks.trail = L.polyline(S.trail, { color: isOpen() ? '#ef4444' : '#2dd4bf', weight: 4 }).addTo(S.map);
}
function updateMap() {
  if (!S.map) return;
  const d = S.device || {}, t = d.tel || {};
  if (t.lat != null) {
    const sos = isOpen();
    const ic = L.divIcon({ className: '', iconSize: [40, 40], iconAnchor: [20, 20], html: `<div class="veh ${sos ? 'sos' : ''} ${!d.online && !d.relay ? 'off' : ''}"><div class="ring"></div><div class="core"><div class="arrow" style="transform:rotate(${t.heading || 0}deg)"></div></div></div>` });
    if (!S.marks.v) S.marks.v = L.marker([t.lat, t.lng], { icon: ic }).addTo(S.map).bindTooltip('Cab'); else { S.marks.v.setLatLng([t.lat, t.lng]); S.marks.v.setIcon(ic); }
    const last = S.trail[S.trail.length - 1];
    if (!last || last[0] !== t.lat || last[1] !== t.lng) { S.trail.push([t.lat, t.lng]); S.marks.trail.setLatLngs(S.trail); }
    if (!S.map.getBounds().pad(-0.2).contains([t.lat, t.lng])) S.map.panTo([t.lat, t.lng]);
  }
  if (S.phone) {
    const ic = L.divIcon({ className: '', iconSize: [16, 16], iconAnchor: [8, 8], html: '<div class="pmark"></div>' });
    if (!S.marks.p) S.marks.p = L.marker([S.phone.lat, S.phone.lng], { icon: ic }).addTo(S.map).bindTooltip("Passenger's phone"); else S.marks.p.setLatLng([S.phone.lat, S.phone.lng]);
  }
}

// ---------------- live socket + audio ----------------
function socket() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/portal?token=${encodeURIComponent(token)}`);
  ws.binaryType = 'arraybuffer';
  S.ws = ws;
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') return playPCM(new Int16Array(e.data.slice(0, e.data.byteLength & ~1)));
    const m = JSON.parse(e.data);
    if (m.t === 'state' && m.device) { const was = isOpen(); S.device = m.device; if (m.device.incident) S.incident = m.device.incident; if (was !== isOpen()) render(); }
    if (m.t === 'tel' && S.device) { Object.assign(S.device, { tel: m.tel, mode: m.mode, zone: m.zone, online: true, last_seen: Date.now() }); }
    if (m.t === 'phone') S.phone = { lat: m.lat, lng: m.lng };
    if (m.t === 'incident') {
      const was = isOpen(), first = !S.incident;
      S.incident = { ...(S.incident || {}), ...m.incident };
      if (first && m.alarm && !police) { load(); try { navigator.vibrate && navigator.vibrate([300, 150, 300]); } catch {} return; }
      if (was !== isOpen()) { if (!isOpen() && S.listening) toggleListen(); render(); }
    }
    if (m.t === 'listen' && !m.on && m.reason) { toast(esc(m.reason), 'warn'); S.listening = false; render(); }
  };
  ws.onclose = (e) => { if (e.code === 4001) return load(); setTimeout(socket, 3000); };
}
let ctx = null, next = 0, an = null, gain = null, dc = 0, raf = 0;
function toggleListen() {
  if (!S.listening) {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    ctx.resume();
    if (!gain) { gain = ctx.createGain(); gain.gain.value = 1.5; an = ctx.createAnalyser(); an.fftSize = 1024; gain.connect(an); an.connect(ctx.destination); }
    S.listening = true;
    S.ws.send(JSON.stringify({ t: 'listen', on: true }));
    draw();
  } else {
    S.listening = false;
    S.ws.send(JSON.stringify({ t: 'listen', on: false }));
    cancelAnimationFrame(raf);
  }
  const b = $('#listen'); if (b) b.innerHTML = `${icon(S.listening ? 'volx' : 'vol', police ? '' : 'lg')}<span>${S.listening ? 'Stop listening' : police ? 'Listen live' : 'Listen to cab'}</span>`;
  const mb = $('#mbox'); if (mb) mb.classList.toggle('hidden', !S.listening);
}
function playPCM(pcm) {
  if (!S.listening || !ctx) return;
  const f = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) { const v = pcm[i] / 32768; dc += (v - dc) * 0.0015; f[i] = v - dc; }
  const sr = (S.device && S.device.sample_rate) || 8000;
  const buf = ctx.createBuffer(1, f.length, sr); buf.copyToChannel(f, 0);
  const src = ctx.createBufferSource(); src.buffer = buf; src.connect(gain);
  if (next < ctx.currentTime + 0.05 || next > ctx.currentTime + 1.2) next = ctx.currentTime + 0.3;
  src.start(next); next += buf.duration;
}
function draw() {
  const c = $('#meter'); if (!c || !S.listening) return;
  const g = c.getContext('2d'), b = new Uint8Array(1024);
  const w = c.width = c.clientWidth * devicePixelRatio, h = c.height = c.clientHeight * devicePixelRatio;
  an.getByteTimeDomainData(b);
  g.clearRect(0, 0, w, h); g.strokeStyle = '#f87171'; g.lineWidth = 2 * devicePixelRatio; g.beginPath();
  for (let i = 0; i < b.length; i++) { const x = (i / (b.length - 1)) * w, y = h / 2 + ((b[i] - 128) / 128) * h * 0.9; i ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.stroke();
  raf = requestAnimationFrame(draw);
}

// ---------------- police request (demo) ----------------
function policeForm() {
  const rootS = $('#sheet-root');
  rootS.innerHTML = `<div class="sheet-veil"><div class="sheet" style="max-width:560px;margin:0 auto"><div class="grab"></div>
    <h3>${icon('shield')} Get police help</h3>
    <div class="banner demo" style="margin-bottom:14px">${icon('alert')}<div><b>Demo:</b> your request goes to the ViGo control room's police desk with the cab's live data. It is not sent to 112 in this demonstration.</div></div>
    <div class="field"><label>Your name</label><input class="input" id="fn"></div>
    <div class="field"><label>Your phone number</label><input class="input" id="fp" type="tel"></div>
    <div class="field"><label>Relation to ${esc(S.data.rider || 'the passenger')}</label><input class="input" id="fr" placeholder="Mother, brother, friend…"></div>
    <div class="field"><label>Anything the police should know?</label><textarea class="input" id="fnote" placeholder="e.g. She was going to Station Road, not answering calls"></textarea></div>
    <label class="row small" style="margin-bottom:16px;align-items:flex-start"><input type="checkbox" id="fc" style="width:20px;height:20px;margin-top:2px"> I agree to share my details and the passenger's details and live location with the police to get help.</label>
    <button class="btn danger block" id="fs">Request police help</button><button class="btn ghost block" id="fx" style="margin-top:8px">Cancel</button></div></div>`;
  const close = () => { rootS.innerHTML = ''; };
  $('#fx').onclick = close;
  $('#fs').onclick = async () => {
    const body = { family_name: $('#fn').value, family_phone: $('#fp').value, relation: $('#fr').value, note: $('#fnote').value, consent: $('#fc').checked };
    const r = await fetch(`/api/portal/${token}/police`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) return toast(esc(j.error), 'crit');
    close(); toast(`${icon('check', 'sm')} Request received by the ViGo control room (demo).`, 'ok');
    load();
  };
}

load();
