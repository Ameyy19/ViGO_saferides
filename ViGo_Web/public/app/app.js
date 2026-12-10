// ViGo SafeRide passenger app (installable PWA).
import { icon, esc, dur, coord } from '/js/util.js';
import { ble, onBle, connectHub, sendHub, disconnectHub } from '/app/ble.js';
import { addBase } from '/js/tiles.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const app = $('#app');
const S = {
  me: null, tab: localStorage.getItem('vigo.tab') || 'ride', device: null, incident: null, circle: null, pos: null,
  ws: null, map: null, marks: {}, trail: [], dist: 0, lastPt: null, pendingSOS: null, disguised: false, sosOpen: false, installEvt: null,
};

// ---------------- helpers ----------------
async function api(path, body, method) {
  const o = { method: method || (body !== undefined ? 'POST' : 'GET'), headers: {}, credentials: 'same-origin' };
  if (body !== undefined) { o.headers['content-type'] = 'application/json'; o.body = JSON.stringify(body); }
  const r = await fetch(`/api/rider${path}`, o);
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && !/login|register/.test(path)) { S.me = null; render(); }
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`; el.innerHTML = msg;
  $('#toast').appendChild(el);
  setTimeout(() => el.remove(), 3800);
}
function sheet(html, onOpen) {
  const root = $('#sheet-root');
  root.innerHTML = `<div class="sheet-veil"><div class="sheet"><div class="grab"></div>${html}</div></div>`;
  const veil = $('.sheet-veil', root);
  const close = () => { root.innerHTML = ''; if (veil._cleanup) veil._cleanup(); };
  veil.addEventListener('click', (e) => { if (e.target === veil) close(); });
  $$('[data-close]', veil).forEach((b) => b.onclick = close);
  if (onOpen) onOpen(veil, close);
  return close;
}
const avatar = (d, cls = '') => `<div class="avatar ${cls}">${d && d.photo ? `<img src="${esc(d.photo)}" alt="">` : esc(String(d && d.name || '?').split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase())}</div>`;
const vibrate = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch {} };
function hold(el, ms, onDone, onTap) {
  let t0 = 0, raf = 0, done = false;
  const fill = el.querySelector('.fill'), ring = el.querySelector('circle.p');
  const set = (f) => { if (fill) fill.style.transform = `scaleX(${f})`; if (ring) ring.style.strokeDashoffset = String(251 * (1 - f)); };
  const step = () => {
    const f = Math.min(1, (performance.now() - t0) / ms); set(f);
    if (f >= 1) { done = true; set(0); onDone(); return; }
    raf = requestAnimationFrame(step);
  };
  const start = (e) => { e.preventDefault(); done = false; t0 = performance.now(); raf = requestAnimationFrame(step); };
  const end = () => { const short = !done && performance.now() - t0 < 350; cancelAnimationFrame(raf); set(0); if (short && onTap) onTap(); };
  el.addEventListener('pointerdown', start);
  el.addEventListener('pointerup', end);
  el.addEventListener('pointerleave', () => { cancelAnimationFrame(raf); set(0); });
  el.addEventListener('pointercancel', () => { cancelAnimationFrame(raf); set(0); });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
function getPos(timeout = 6000) {
  return new Promise((res) => {
    if (!navigator.geolocation) return res(null);
    navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }), () => res(S.pos), { enableHighAccuracy: true, timeout, maximumAge: 10000 });
  });
}
let watchId = null;
function watchPos() {
  if (watchId != null || !navigator.geolocation) return;
  watchId = navigator.geolocation.watchPosition((p) => { S.pos = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, at: Date.now() }; updateMap(); }, () => {}, { enableHighAccuracy: true, maximumAge: 5000 });
}

// ---------------- boot ----------------
async function boot() {
  try { await refresh(); } catch { S.me = null; }
  render();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => {});
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installEvt = e; });
  window.addEventListener('hashchange', route);
  route();
  setInterval(() => { if (S.incident && !S.disguised) paintSOS(); }, 1000);
  setInterval(retrySOS, 4000);
}
async function refresh() {
  const snap = await api('/me');
  S.me = snap;
  S.device = snap.ride ? snap.ride.device : null;
  S.incident = snap.incident && !snap.incident.resolved_at && !snap.incident.device_cleared_at ? snap.incident : null;
  if (snap.ride) { watchPos(); connectWS(); }
  return snap;
}
function route() {
  const m = location.hash.match(/#\/board\/([\w-]+)/);
  if (m && S.me) { history.replaceState(null, '', '/app/'); confirmBoard(m[1], 'qr'); }
}

// ---------------- live socket ----------------
function connectWS() {
  if (S.ws && S.ws.readyState <= 1) return;
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/rider`);
  S.ws = ws;
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'state') { S.device = m.device; if (m.device) setIncident(m.device.incident); updateRide(); }
    if (m.t === 'tel' && S.device) { Object.assign(S.device, { tel: m.tel, mode: m.mode, zone: m.zone, online: true }); track(m.tel); updateRide(); }
    if (m.t === 'incident') setIncident(m.incident.device_cleared_at || m.incident.resolved_at ? null : m.incident, m.incident);
    if (m.t === 'circle') { S.circle = m; if (S.incident) paintSOS(); }
  };
  ws.onclose = () => { if (S.me && S.me.ride) setTimeout(connectWS, 2500); };
}
function setIncident(inc, full) {
  const was = S.incident;
  S.incident = inc && !inc.device_cleared_at && !inc.resolved_at ? inc : null;
  if (!was && S.incident) { showSOS(); }
  const fab = $('#fab'); if (fab) fab.classList.toggle('live', !!S.incident && !S.incident.silent);
  if (was && !S.incident) {
    S.disguised = false; S.sosOpen = false; S.circle = null; $('#sos-layer') && $('#sos-layer').remove();
    toast(`${icon('check', 'sm')} Your SOS was closed by the ViGo control room${full && full.acknowledged_at ? '' : ''}.`, 'ok');
    renderMain();
  }
  if (S.incident && S.sosOpen) paintSOS();
}
function track(t) {
  if (!t || t.lat == null) return;
  const p = [t.lat, t.lng];
  if (S.lastPt) {
    const r = Math.PI / 180, R = 6371;
    const h = Math.sin((p[0] - S.lastPt[0]) * r / 2) ** 2 + Math.cos(p[0] * r) * Math.cos(S.lastPt[0] * r) * Math.sin((p[1] - S.lastPt[1]) * r / 2) ** 2;
    const d = 2 * R * Math.asin(Math.sqrt(h)); if (d < 1) S.dist += d;
  }
  S.lastPt = p; S.trail.push(p); if (S.trail.length > 600) S.trail.shift();
}

// ---------------- Bluetooth ----------------
let lastRelay = 0;
onBle(() => {
  const st = ble.status;
  if (S.me && S.tab) { const c = $('#ble-chip'); if (c) c.outerHTML = bleChip(); const mc = $('#me-ble'); if (mc) paintMeBle(); }
  if (!st || !S.me || !S.me.ride) return;
  // hub raised SOS itself (button) - show it here even if we're offline
  if (st.m === 'sos' && !S.incident) { S.incident = { id: 0, silent: !!st.s, triggered_at: Date.now(), status: 'active', local: true }; showSOS(); }
  // hub lost its own internet -> relay through this phone
  if (st.net === 0 && navigator.onLine && Date.now() - lastRelay > 3000) {
    lastRelay = Date.now();
    api('/relay', { device_id: ble.info && ble.info.id, tel: { mode: st.m, silent: st.s, lat: st.lat, lng: st.lng, fix: st.gps, spd: st.spd, hdg: st.hdg, sats: st.sats, bat: st.bat, btn: st.btn, sos: st.m === 'sos' ? 'triggered' : undefined } }).catch(() => {});
  }
});
const bleChip = () => `<span class="chip ${ble.connected ? 'info' : ''}" id="ble-chip">${icon('bt', 'sm')} ${ble.connected ? 'Hub linked' : 'Bluetooth off'}</span>`;
async function bleConnect(autoBoard) {
  try {
    const info = await connectHub();
    await sendHub({ c: 'hello', rider: S.me.rider.name });
    toast(`${icon('bt', 'sm')} Connected to ${esc(info.name || info.id)} over Bluetooth`, 'ok');
    if (autoBoard && (!S.me.ride || S.me.ride.device_id !== info.id)) confirmBoard(info.id, 'ble');
    else renderMain();
  } catch (e) { if (e.name !== 'NotFoundError') toast(esc(e.message), 'warn'); }
}

// ---------------- render ----------------
function render() {
  if (!S.me) return renderAuth();
  if (!$('.tabs')) {
    app.innerHTML = `<div id="view-host" style="flex:1;display:flex;flex-direction:column;min-height:0"></div>
    <nav class="tabs">
      <button class="tab" data-t="ride">${icon('car')}Ride</button>
      <button class="tab" data-t="circle">${icon('users')}Circle</button>
      <button class="fab" id="fab"><svg class="ring" viewBox="0 0 86 86"><circle class="p" cx="43" cy="43" r="40" fill="none" stroke="#fff" stroke-width="4" stroke-dasharray="251" stroke-dashoffset="251" stroke-linecap="round"/></svg>SOS</button>
      <button class="tab" data-t="help">${icon('shield')}112</button>
      <button class="tab" data-t="me">${icon('user')}Me</button>
    </nav>`;
    $$('.tab').forEach((b) => b.onclick = () => { S.tab = b.dataset.t; localStorage.setItem('vigo.tab', S.tab); renderMain(); });
    hold($('#fab'), 3000, () => triggerSOS(false), () => (S.incident ? showSOS() : sosPicker()));
  }
  renderMain();
  if (S.incident) showSOS();
}
function renderMain() {
  $$('.tab').forEach((b) => b.classList.toggle('on', b.dataset.t === S.tab));
  $('#fab') && $('#fab').classList.toggle('live', !!S.incident && !S.incident.silent);
  if (S.map) { S.map.remove(); S.map = null; S.marks = {}; }
  const host = $('#view-host');
  if (S.tab === 'ride') host.innerHTML = S.me.ride ? rideView() : boardView();
  if (S.tab === 'circle') host.innerHTML = circleView();
  if (S.tab === 'help') host.innerHTML = helpView();
  if (S.tab === 'me') host.innerHTML = meView();
  bind();
}

// ---------------- auth ----------------
function renderAuth() {
  let mode = 'login';
  app.innerHTML = `<div class="auth">
    <div class="row"><img src="/img/favicon.svg" width="30" alt=""><span class="tiny muted" style="letter-spacing:.14em;font-weight:700">VIGO SAFERIDE</span></div>
    <div style="margin-top:46px"><div class="big">Ride<br><b>safe.</b></div>
      <p class="muted" style="line-height:1.6;margin-top:14px">Live tracking, one-touch SOS and a silent alarm for every ViGo ride. Your circle is alerted automatically.</p></div>
    <div class="seg"><button data-m="login" class="on">Sign in</button><button data-m="register">Create account</button></div>
    <form id="af">
      <div class="field hidden" id="f-name"><label>Your name</label><input class="input" name="name" autocomplete="name"></div>
      <div class="field"><label>Mobile number</label><input class="input" name="phone" type="tel" inputmode="tel" placeholder="+91 98xxx xxxxx" autocomplete="tel"></div>
      <div class="field"><label>PIN (4–6 digits)</label><input class="input mono" name="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="current-password"></div>
      <div class="err" id="aerr"></div>
      <button class="btn primary block" type="submit" id="asub">Sign in</button>
    </form></div>`;
  $$('.seg button').forEach((b) => b.onclick = () => {
    mode = b.dataset.m; $$('.seg button').forEach((x) => x.classList.toggle('on', x === b));
    $('#f-name').classList.toggle('hidden', mode === 'login'); $('#asub').textContent = mode === 'login' ? 'Sign in' : 'Create account';
  });
  $('#af').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await api(mode === 'login' ? '/login' : '/register', { name: f.name.value, phone: f.phone.value, pin: f.pin.value });
      await refresh(); app.innerHTML = ''; render(); route();
      if (mode === 'register') { S.tab = 'circle'; renderMain(); toast('Add your emergency contacts so they can be alerted automatically.', 'ok'); }
    } catch (err) { $('#aerr').textContent = err.message; }
  };
}

// ---------------- RIDE ----------------
function boardView() {
  const n = S.me.contacts.length, joined = S.me.contacts.filter((c) => c.joined).length;
  return `<div class="top"><div class="logo">Vi<b>Go</b></div><span class="grow"></span>${bleChip()}</div>
  <div class="view">
    <div class="board-hero"><div class="board-ico">${icon('car', 'xl')}</div>
      <div style="font-size:22px;font-weight:800">Hi ${esc(S.me.rider.name.split(' ')[0])}, getting in a ViGo?</div>
      <div class="muted small" style="margin-top:6px;line-height:1.5">Link this phone to the vehicle so SOS, live tracking and your safety circle work for this ride.</div></div>
    <button class="opt" data-a="ble"><div class="oi">${icon('bt')}</div><div class="grow"><b>Connect over Bluetooth</b><div class="small muted">Confirms you are inside the vehicle</div></div>${icon('chev')}</button>
    <button class="opt" data-a="scan"><div class="oi">${icon('qr')}</div><div class="grow"><b>Scan the QR sticker</b><div class="small muted">On the ViGo hub inside the cab</div></div>${icon('chev')}</button>
    <button class="opt" data-a="code"><div class="oi">${icon('hub')}</div><div class="grow"><b>Enter vehicle code</b><div class="small muted">e.g. VIGO-001, shown on the hub screen</div></div>${icon('chev')}</button>
    ${n === 0 || joined < n ? `<div class="banner ${n ? 'info' : 'crit'}" style="margin-top:16px">${icon('users')}<div>${n ? `${n - joined === n ? (n === 1 ? 'Your contact hasn\'t' : `None of your ${n} contacts have`) : `${n - joined} of your ${n} contacts haven't`} opened their invite yet, so they can't be alerted.` : 'You have no emergency contacts yet.'} <a href="#" data-a="tocircle">Set up your circle</a></div></div>` : ''}
    <div class="h">Recent rides</div><div class="card" id="rides"><div class="muted small">Loading…</div></div>
  </div>`;
}
function rideView() {
  const d = S.device || {}, r = S.me.ride;
  return `<div class="view flush">
    <div class="mapbox"><div class="map" id="map"></div><div class="map-chips" id="chips">${chips()}</div></div>
    <div class="ride-sheet"><div class="grab"></div>
      <div class="row"><div class="grow"><div class="tiny muted" style="font-weight:700;letter-spacing:.1em">ON RIDE · ${esc(d.name || r.device_id)}</div>
        <div style="font-size:22px;font-weight:800;margin-top:2px" class="mono">${esc(d.vehicle_reg || r.vehicle_reg || '')}</div></div>
        <span class="chip ${d.online ? 'ok' : d.relay ? 'warn' : 'crit'}" id="hub-chip">${d.online ? 'Hub online' : d.relay ? 'Via your phone' : 'Hub offline'}</span></div>
      <div class="card" style="margin-top:14px"><div class="row">${avatar(d.driver)}
        <div class="grow"><div style="font-weight:800;font-size:17px">${esc(d.driver ? d.driver.name : 'Driver not assigned')}</div>
        <div class="small muted">${d.driver && d.driver.badge_no ? `Badge ${esc(d.driver.badge_no)} · ` : ''}Verified ViGo driver</div></div>
        <span class="chip ok">${icon('shield', 'sm')} ViGo</span></div></div>
      <div class="stats" style="margin-top:12px" id="stats">${statsHTML()}</div>
      <div class="col" style="margin-top:14px">
        <button class="btn block" data-a="share">${icon('share')} Share live trip with my circle</button>
        ${!ble.connected ? `<button class="btn block" data-a="ble2">${icon('bt')} Link hub over Bluetooth</button>` : ''}
        <button class="btn ghost block" data-a="end">End ride</button>
      </div>
      <div class="tiny muted center" style="margin:14px 0 4px">Hold the red button for 3 seconds for SOS · tap it for Silent SOS</div>
    </div></div>`;
}
function chips() {
  const d = S.device || {};
  const z = d.zone;
  return `${bleChip()}${z ? `<span class="chip ${z.risk === 'high' ? 'crit' : z.risk === 'moderate' ? 'warn' : 'ok'}">${icon('zone', 'sm')} ${esc(z.risk)} risk area</span>` : ''}
    ${S.incident ? `<span class="chip crit">${icon('siren', 'sm')} SOS active</span>` : ''}`;
}
function statsHTML() {
  const t = (S.device && S.device.tel) || {};
  const mins = S.me.ride ? (Date.now() - S.me.ride.started_at) / 1000 : 0;
  return `<div class="stat"><div class="v">${(t.speed || 0).toFixed(0)}</div><div class="k">km/h</div></div>
    <div class="stat"><div class="v">${dur(mins)}</div><div class="k">on ride</div></div>
    <div class="stat"><div class="v">${S.dist.toFixed(1)}</div><div class="k">km</div></div>
    <div class="stat"><div class="v">${t.fix ? t.sats : '—'}</div><div class="k">GPS sats</div></div>`;
}
let lastStats = 0;
function updateRide() {
  if (S.tab !== 'ride' || !S.me.ride) return;
  if (Date.now() - lastStats > 900) { lastStats = Date.now(); const st = $('#stats'); if (st) st.innerHTML = statsHTML(); const c = $('#chips'); if (c) c.innerHTML = chips(); }
  const hc = $('#hub-chip'), d = S.device || {};
  if (hc) { hc.className = `chip ${d.online ? 'ok' : d.relay ? 'warn' : 'crit'}`; hc.textContent = d.online ? 'Hub online' : d.relay ? 'Via your phone' : 'Hub offline'; }
  updateMap();
}
function initMap() {
  const el = $('#map'); if (!el) return;
  const t = (S.device && S.device.tel) || {};
  S.map = L.map(el, { zoomControl: false, attributionControl: true }).setView(t.lat != null ? [t.lat, t.lng] : [18.5204, 73.8567], 16);
  addBase(S.map);
  S.marks.trail = L.polyline(S.trail, { color: '#2dd4bf', weight: 4, opacity: 0.8 }).addTo(S.map);
  updateMap(true);
  setTimeout(() => S.map && S.map.invalidateSize(), 60);
}
function updateMap(force) {
  if (!S.map) return;
  const d = S.device || {}, t = d.tel || {};
  if (t.lat != null) {
    const cls = !d.online && !d.relay ? 'off' : d.mode === 'sos' && !(S.incident && S.incident.silent) ? 'sos' : '';
    const ic = L.divIcon({ className: '', iconSize: [40, 40], iconAnchor: [20, 20], html: `<div class="veh ${cls}"><div class="ring"></div><div class="core"><div class="arrow" style="transform:rotate(${t.heading || 0}deg)"></div></div></div>` });
    if (!S.marks.veh) S.marks.veh = L.marker([t.lat, t.lng], { icon: ic }).addTo(S.map); else { S.marks.veh.setLatLng([t.lat, t.lng]); S.marks.veh.setIcon(ic); }
    S.marks.trail.setLatLngs(S.trail);
    if (force || !S.map.getBounds().pad(-0.2).contains([t.lat, t.lng])) S.map.panTo([t.lat, t.lng]);
  }
  if (S.pos) {
    const ic = L.divIcon({ className: '', iconSize: [18, 18], iconAnchor: [9, 9], html: '<div class="me-dot"></div>' });
    if (!S.marks.me) S.marks.me = L.marker([S.pos.lat, S.pos.lng], { icon: ic, zIndexOffset: -10 }).addTo(S.map); else S.marks.me.setLatLng([S.pos.lat, S.pos.lng]);
  }
}

// ---------------- boarding ----------------
async function confirmBoard(code, via) {
  try {
    const v = await api(`/vehicle/${encodeURIComponent(code)}`);
    sheet(`<h3>Board this ViGo?</h3>
      <div class="card"><div class="row">${avatar(v.driver)}<div class="grow"><div style="font-weight:800;font-size:17px">${esc(v.driver ? v.driver.name : 'No driver assigned')}</div>
        <div class="small muted">${esc(v.name)} · <span class="mono">${esc(v.vehicle_reg || '')}</span></div></div>
        <span class="chip ${v.online ? 'ok' : 'warn'}">${v.online ? 'online' : 'offline'}</span></div></div>
      <div class="banner info" style="margin-top:12px">${icon('shield')}<div>Check that the number plate and the driver match before you start.</div></div>
      <div class="col" style="margin-top:16px"><button class="btn primary block" id="go">${icon('check')} Start ride</button><button class="btn ghost block" data-close>Cancel</button></div>`,
    (el, close) => {
      $('#go', el).onclick = async () => {
        const pos = await getPos(3000);
        try { S.me = await api('/ride/start', { device_id: v.id, via, lat: pos && pos.lat, lng: pos && pos.lng }); S.device = S.me.ride.device; S.trail = []; S.dist = 0; S.lastPt = null; close(); S.tab = 'ride'; watchPos(); connectWS(); renderMain(); toast(`You're on ${esc(v.name)}. Stay safe!`, 'ok'); }
        catch (e) { toast(esc(e.message), 'crit'); }
      };
    });
  } catch (e) { toast(esc(e.message), 'crit'); }
}
function codeSheet() {
  sheet(`<h3>Enter vehicle code</h3><div class="field"><input class="input mono" id="code" placeholder="VIGO-001" autocapitalize="characters" style="text-transform:uppercase"></div>
    <button class="btn primary block" id="go">Continue</button>`, (el, close) => {
    $('#code', el).focus();
    $('#go', el).onclick = () => { const c = $('#code', el).value.trim(); if (c) { close(); confirmBoard(c, 'code'); } };
  });
}
function scanSheet() {
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices) { toast("This phone can't scan inside the app. Use the camera app on the QR sticker, or enter the code.", 'warn'); return codeSheet(); }
  sheet(`<h3>Scan the QR on the hub</h3><video class="scan" playsinline muted></video><div class="small muted center" style="margin:10px 0">Point at the ViGo sticker</div><button class="btn ghost block" data-close>Cancel</button>`, async (el, close) => {
    const video = $('video', el);
    let stream, stop = false;
    el._cleanup = () => { stop = true; stream && stream.getTracks().forEach((t) => t.stop()); };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = stream; await video.play();
      const det = new window.BarcodeDetector({ formats: ['qr_code'] });
      const loop = async () => {
        if (stop) return;
        try {
          const codes = await det.detect(video);
          if (codes.length) {
            const raw = codes[0].rawValue; const m = raw.match(/board\/([\w-]+)/) || raw.match(/^([\w-]+)$/);
            if (m) { el._cleanup(); close(); return confirmBoard(m[1], 'qr'); }
          }
        } catch {}
        setTimeout(loop, 250);
      };
      loop();
    } catch (e) { toast('Camera not available: ' + esc(e.message), 'warn'); }
  });
}

// ---------------- SOS ----------------
function sosPicker() {
  if (!S.me.ride) { toast('Board a ViGo vehicle first — SOS is linked to the cab you are in.', 'warn'); S.tab = 'ride'; renderMain(); return; }
  const layer = document.createElement('div');
  layer.className = 'sos-pick';
  layer.innerHTML = `<div class="row between"><div style="font-size:24px;font-weight:900">Need help?</div><button class="btn ghost sm" id="x">${icon('x')}</button></div>
    <div class="muted small" style="margin:6px 0 20px">Hold a button for 3 seconds. The ViGo control room is alerted either way.</div>
    <button class="hold loud" id="h-loud"><span class="fill"></span><div class="hi">${icon('siren', 'lg')}</div><div><div class="t1">SOS</div><div class="t2">Alarm on the hub, red light flashes, control room + your circle alerted, cabin audio streams.</div></div></button>
    <button class="hold quiet" id="h-quiet"><span class="fill"></span><div class="hi" style="background:rgba(167,139,250,.15);color:#c4b5fd">${icon('eyeoff', 'lg')}</div><div><div class="t1" style="font-size:22px">Silent SOS</div><div class="t2 muted">No sound, the hub screen stays normal, so the driver won't know. Same alerts and audio, quietly.</div></div></button>
    <span class="grow"></span>
    <button class="btn block" id="to112" style="margin-top:16px">${icon('shield')} 112 emergency (demo)</button>`;
  document.body.appendChild(layer);
  const close = () => layer.remove();
  $('#x', layer).onclick = close;
  $('#to112', layer).onclick = () => { close(); demoCall('112', 'National Emergency (ERSS)'); };
  hold($('#h-loud', layer), 3000, () => { close(); triggerSOS(false); });
  hold($('#h-quiet', layer), 3000, () => { close(); triggerSOS(true); });
}
async function triggerSOS(silent) {
  if (!S.me.ride) return sosPicker();
  if (!silent) vibrate([200, 100, 200, 100, 400]);
  if (ble.connected) sendHub({ c: 'sos', silent: silent ? 1 : 0, rider: S.me.rider.name }).catch(() => {});
  S.incident = S.incident && !S.incident.local ? (silent ? S.incident : { ...S.incident, silent: false }) : { id: 0, silent, status: 'active', triggered_at: Date.now(), local: true };
  showSOS();
  await sendSOS(silent);
}
async function sendSOS(silent) {
  const pos = S.pos || await getPos(2500);
  try {
    const r = await api('/sos', { silent, lat: pos && pos.lat, lng: pos && pos.lng, acc: pos && pos.acc, via: ble.connected ? 'ble' : 'app' });
    S.incident = r.incident; S.sosUrl = r.url; S.pendingSOS = null;
    if (!silent) vibrate(300);
    paintSOS();
    startSOSLocation();
  } catch (e) {
    S.pendingSOS = { silent };
    toast(ble.connected ? 'No internet — your SOS went to the hub over Bluetooth. Retrying the server…' : 'No internet right now — retrying. Use the hub button as backup.', 'warn');
  }
}
function retrySOS() { if (S.pendingSOS && navigator.onLine) sendSOS(S.pendingSOS.silent); }
let locTimer = null;
function startSOSLocation() {
  watchPos();
  if (locTimer) return;
  locTimer = setInterval(() => {
    if (!S.incident) { clearInterval(locTimer); locTimer = null; return; }
    if (S.pos) api('/sos/location', S.pos).catch(() => {});
  }, 5000);
}
function showSOS() {
  S.sosOpen = true;
  if (S.incident && S.incident.silent && S.disguised !== 'shown') { S.disguised = true; }
  let layer = $('#sos-layer');
  if (!layer) { layer = document.createElement('div'); layer.id = 'sos-layer'; document.body.appendChild(layer); }
  paintSOS();
  startSOSLocation();
}
function paintSOS() {
  const layer = $('#sos-layer'); if (!layer || !S.incident) return;
  const i = S.incident, d = S.device || {};
  if (S.disguised === true) {
    // Silent SOS: a calm screen that looks like an ordinary trip page; hold the header for 2 s to see the status
    layer.className = 'disguise';
    if (layer.dataset.mode !== 'disguise') {
      layer.dataset.mode = 'disguise';
      layer.innerHTML = `<div class="top" id="reveal" style="user-select:none"><div class="logo">Vi<b>Go</b></div><span class="grow"></span><span class="tiny muted">Trip in progress</span><span class="dot ok" style="width:6px;height:6px"></span></div>
        <div class="view"><div class="card"><div class="row">${avatar(d.driver)}<div class="grow"><div style="font-weight:800">${esc(d.driver ? d.driver.name : '')}</div><div class="small muted mono">${esc(d.vehicle_reg || '')}</div></div></div></div>
        <div class="stats" style="margin-top:12px" id="dstats"></div>
        <div class="card" style="margin-top:12px"><div class="small muted">Have a pleasant ride. Fasten your seatbelt where available.</div></div>
        <div class="tiny muted center" style="margin-top:28px;opacity:.35">v1.0</div></div>`;
      hold($('#reveal', layer), 2000, () => { S.disguised = 'shown'; layer.dataset.mode = ''; paintSOS(); });
    }
    const ds = $('#dstats', layer); if (ds) ds.innerHTML = statsHTML();
    return;
  }
  layer.className = 'sos-live'; layer.dataset.mode = 'live';
  const el = (Date.now() - (i.triggered_at || Date.now())) / 1000;
  const c = S.circle && S.circle.incident_id === i.id ? S.circle.results : null;
  const sent = c ? c.filter((x) => x.ok).length : 0;
  const hubOk = d.mode === 'sos' || (ble.status && ble.status.m === 'sos');
  const step = (ok, wait, title, sub) => `<div class="step ${ok ? 'done' : wait ? 'wait' : ''}"><div class="si">${icon(ok ? 'check' : wait ? 'refresh' : 'clock', 'sm')}</div><div class="grow"><b>${title}</b><div class="small muted">${sub}</div></div></div>`;
  layer.innerHTML = `
    <div class="row between"><span class="chip ${i.silent ? 'violet' : 'crit'}">${icon(i.silent ? 'eyeoff' : 'siren', 'sm')} ${i.silent ? 'SILENT SOS' : 'SOS'}</span><span class="timer">${dur(el)}</span></div>
    <div class="sos-title" style="margin:18px 0 6px">${i.acknowledged_at ? 'Help is coming.' : 'Alert sent.'}</div>
    <div class="muted" style="line-height:1.5">${i.silent ? 'The driver has not been alerted. Keep your phone out of sight. The control room can hear the cabin.' : 'The hub alarm is on and the control room can hear the cabin. Stay on the line with them if they call.'}</div>
    ${S.pendingSOS ? `<div class="banner crit" style="margin-top:14px">${icon('wifi')}<div>No internet yet. ${ble.connected ? 'The hub received your SOS over Bluetooth and will send it.' : 'Retrying every few seconds…'}</div></div>` : ''}
    <div class="card steps" style="margin-top:16px">
      ${step(hubOk, !hubOk, i.silent ? 'Hub armed quietly' : 'Hub alarm on', i.silent ? 'No buzzer, screen unchanged' : 'Buzzer and red light on the ViGo hub')}
      ${step(!!i.id && !S.pendingSOS, !i.id || S.pendingSOS, 'Control room alerted', i.id ? `Incident #${i.id}` : 'Sending…')}
      ${step(!!i.acknowledged_at, !i.acknowledged_at, 'Operator responding', i.acknowledged_at ? 'An operator has taken your case' : 'Waiting for an operator…')}
      ${step(sent > 0, !c, 'Safety circle alerted', c ? (sent ? `Delivered to ${new Set(c.filter((x) => x.ok).map((x) => x.contact)).size} of ${S.me.contacts.length} contacts` : S.me.contacts.length ? 'None of your contacts have joined yet. Share the tracking link below.' : 'You have no emergency contacts') : 'Sending automatically…')}
      ${step(!!S.pos, !S.pos, 'Sharing your phone location', S.pos ? `±${Math.round(S.pos.acc || 0)} m · updates every 5 s` : 'Waiting for GPS…')}
    </div>
    ${S.sosUrl ? `<div class="card" style="margin-top:12px"><div class="small muted">Live tracking link (sent to your circle)</div><div class="mono small" style="margin:6px 0 10px;overflow-wrap:anywhere">${esc(S.sosUrl)}</div>
      <button class="btn sm" id="sh">${icon('share', 'sm')} Share link</button></div>` : ''}
    <div class="col" style="margin-top:16px">
      <button class="btn block" id="d112">${icon('shield')} 112 emergency (demo)</button>
      ${i.silent ? `<button class="btn block violet" id="hide">${icon('eyeoff')} Hide this screen</button>` : ''}
      ${i.rider_safe_at ? `<div class="chip ok" style="justify-content:center;height:40px">You told the control room you're safe</div>` : `<button class="btn ghost block" id="safe">${icon('heart')} I'm safe now</button>`}
      <button class="btn ghost block" id="min">Back to ride map</button>
      <div class="tiny muted center">Only the ViGo control room can end an SOS.</div>
    </div>`;
  $('#d112', layer).onclick = () => demoCall('112', 'National Emergency (ERSS)');
  $('#min', layer).onclick = () => { S.sosOpen = false; layer.remove(); };
  const h = $('#hide', layer); if (h) h.onclick = () => { S.disguised = true; layer.dataset.mode = ''; paintSOS(); };
  const sb = $('#safe', layer); if (sb) sb.onclick = async () => { try { await api('/sos/safe', {}); S.incident.rider_safe_at = Date.now(); paintSOS(); toast('Told the control room you are safe', 'ok'); } catch (e) { toast(esc(e.message), 'crit'); } };
  const sh = $('#sh', layer); if (sh) sh.onclick = () => shareText(`Track my ViGo ride live: ${S.sosUrl}`, S.sosUrl);
}
async function shareText(text, url) {
  if (navigator.share) { try { await navigator.share({ text, url }); return; } catch {} }
  try { await navigator.clipboard.writeText(url || text); toast('Link copied', 'ok'); } catch { toast(esc(url || text)); }
}

// ---------------- CIRCLE ----------------
function circleView() {
  const cs = S.me.contacts;
  return `<div class="top"><div class="logo">Safety circle</div><span class="grow"></span><button class="btn sm primary" data-a="addc">${icon('plus', 'sm')} Add</button></div>
  <div class="view">
    <div class="banner info">${icon('bell')}<div>When you raise an SOS, everyone here gets an alert <b>automatically</b>, with your live location and cab audio. No SMS and no tapping "send". Each person opens their invite link once and taps <b>Allow alerts</b>${S.me.telegram_bot ? ' or connects Telegram' : ''}.</div></div>
    <div class="card" style="margin-top:14px;padding:4px 16px">
      ${cs.map((c) => `<div class="list-item" data-c="${c.id}"><div class="avatar round">${esc(c.name.slice(0, 1).toUpperCase())}</div>
        <div class="grow"><div style="font-weight:700">${esc(c.name)} <span class="muted small">${esc(c.relation || '')}</span></div><div class="small muted mono">${esc(c.phone)}</div></div>
        ${c.joined ? `<span class="chip ok">${c.push ? icon('bell', 'sm') : ''}${c.telegram ? icon('send', 'sm') : ''} Ready</span>` : '<span class="chip warn">Invite</span>'}</div>`).join('') || '<div class="muted small" style="padding:18px 0">No contacts yet. Add the people who should know if something goes wrong.</div>'}
    </div>
    ${cs.length ? `<div class="h">Share a normal ride</div><button class="btn block" data-a="share" ${S.me.ride ? '' : 'disabled'}>${icon('share')} Let my circle follow this ride</button>` : ''}
  </div>`;
}
function contactSheet(c) {
  const edit = !!c;
  sheet(`<h3>${edit ? esc(c.name) : 'Add emergency contact'}</h3>
    ${!edit && 'contacts' in navigator ? `<button class="btn block" id="pick" style="margin-bottom:14px">${icon('users')} Pick from my phone contacts</button>` : ''}
    <div class="field"><label>Name</label><input class="input" id="cn" value="${esc(c ? c.name : '')}"></div>
    <div class="field"><label>Mobile number</label><input class="input" id="cp" type="tel" value="${esc(c ? c.phone : '')}"></div>
    <div class="field"><label>Relation</label><input class="input" id="cr" value="${esc(c ? c.relation || '' : '')}" placeholder="Mother, friend…"></div>
    ${edit ? `<div class="card" style="margin-bottom:14px"><div class="row between"><b>Alerts</b>${c.joined ? '<span class="chip ok">Connected</span>' : '<span class="chip warn">Not joined yet</span>'}</div>
      <div class="small muted" style="margin:8px 0 12px">${c.joined ? `${c.push ? 'Phone notifications on. ' : ''}${c.telegram ? 'Telegram connected.' : ''}` : `${esc(c.name)} needs to open this invite once and tap "Allow alerts".`}</div>
      <div class="row wrap"><button class="btn sm" id="inv">${icon('share', 'sm')} Send invite</button><button class="btn sm" id="wa">WhatsApp invite</button><button class="btn sm" id="test" ${c.joined ? '' : 'disabled'}>${icon('bell', 'sm')} Test alert</button></div></div>` : ''}
    <div class="col"><button class="btn primary block" id="save">${edit ? 'Save' : 'Add & create invite'}</button>${edit ? `<button class="btn ghost block" id="del" style="color:#fca5a5">Remove contact</button>` : ''}</div>`,
  (el, close) => {
    const inviteText = (cc) => `Hi ${cc.name.split(' ')[0]}, I've added you as my emergency contact on ViGo SafeRide. Open this once and tap "Allow alerts" so you're told instantly if I'm ever in trouble in a cab: ${cc.invite_url}`;
    const pk = $('#pick', el);
    if (pk) pk.onclick = async () => {
      try { const [p] = await navigator.contacts.select(['name', 'tel'], { multiple: false }); if (p) { $('#cn', el).value = (p.name || [])[0] || ''; $('#cp', el).value = (p.tel || [])[0] || ''; } } catch {}
    };
    $('#save', el).onclick = async () => {
      try {
        const body = { name: $('#cn', el).value, phone: $('#cp', el).value, relation: $('#cr', el).value };
        const list = edit ? await api(`/contacts/${c.id}`, body, 'PUT') : await api('/contacts', body);
        S.me.contacts = list; close(); renderMain();
        if (!edit) { const nc = list[list.length - 1]; contactSheet(nc); toast('Now send them the invite — they only need to open it once.', 'ok'); }
      } catch (e) { toast(esc(e.message), 'crit'); }
    };
    if (edit) {
      $('#inv', el).onclick = () => shareText(inviteText(c), c.invite_url);
      $('#wa', el).onclick = () => { location.href = `https://wa.me/${c.phone.replace(/[^\d]/g, '').replace(/^(\d{10})$/, '91$1')}?text=${encodeURIComponent(inviteText(c))}`; };
      $('#test', el).onclick = async () => { try { const r = await api(`/contacts/${c.id}/test`, {}); toast(r.results.map((x) => `${x.channel}: ${x.ok ? 'sent' : 'failed'}`).join(' · ') || 'Nothing to send', r.results.some((x) => x.ok) ? 'ok' : 'warn'); } catch (e) { toast(esc(e.message), 'crit'); } };
      $('#del', el).onclick = async () => { S.me.contacts = await api(`/contacts/${c.id}`, undefined, 'DELETE'); close(); renderMain(); };
    }
  });
}

// ---------------- 112 (DEMO) ----------------
const HELPLINES = [
  ['100', 'Police'], ['108', 'Ambulance'], ['101', 'Fire'], ['1091', 'Women in distress'], ['181', 'Women helpline'],
  ['1098', 'Child helpline'], ['1073', 'Road accident'], ['1930', 'Cyber crime'], ['14567', 'Senior citizens'], ['1363', 'Tourist helpline'],
];
function helpView() {
  return `<div class="top"><div class="logo">Emergency</div><span class="grow"></span><span class="chip warn">DEMO</span></div>
  <div class="view">
    <div class="banner demo">${icon('alert')}<div><b>Demonstration only.</b> These buttons do not call anyone. They show how ViGo would prepare an emergency call with your live details. In a real emergency, dial 112 from your phone.</div></div>
    <div class="tiles" style="margin-top:14px">
      <button class="tile big" data-call="112|National Emergency (ERSS)"><div class="grow"><div class="n">112</div><div class="l">Police · Fire · Ambulance · Women &amp; child</div></div>${icon('phone', 'xl')}</button>
      ${HELPLINES.map(([n, l]) => `<button class="tile" data-call="${n}|${l}"><div class="n">${n}</div><div class="l">${l}</div></button>`).join('')}
    </div>
    <div class="h">Nearby help</div>
    <div class="card" style="padding:4px 16px">
      <a class="list-item" data-near="police station" href="#"><div class="avatar round">${icon('shield')}</div><div class="grow"><b>Police stations near me</b><div class="small muted">Opens maps around your location</div></div>${icon('ext', 'sm')}</a>
      <a class="list-item" data-near="hospital" href="#"><div class="avatar round">${icon('hospital')}</div><div class="grow"><b>Hospitals near me</b><div class="small muted">Opens maps around your location</div></div>${icon('ext', 'sm')}</a>
    </div>
    <div class="h">My emergency card</div><div class="card" id="ecard">${ecard()}</div>
  </div>`;
}
function ecard() {
  const d = S.device || {}, t = d.tel || {}, p = S.pos || (t.lat != null ? { lat: t.lat, lng: t.lng } : null);
  return `<div class="col small" style="gap:6px"><div><span class="muted">Name</span> <b>${esc(S.me.rider.name)}</b> · ${esc(S.me.rider.phone)}</div>
    ${S.me.rider.blood_group ? `<div><span class="muted">Blood group</span> <b>${esc(S.me.rider.blood_group)}</b></div>` : ''}
    <div><span class="muted">Vehicle</span> <b class="mono">${esc(d.vehicle_reg || 'not on a ride')}</b>${d.driver ? ` · driver ${esc(d.driver.name)}` : ''}</div>
    <div><span class="muted">Location</span> <b class="mono">${p ? `${coord(p.lat)}, ${coord(p.lng)}` : 'unknown'}</b></div></div>`;
}
function demoCall(num, label) {
  api('/demo112', { service: `${num} ${label}` }).catch(() => {});
  const d = S.device || {}, t = d.tel || {}, p = S.pos || (t.lat != null ? { lat: t.lat, lng: t.lng } : null);
  const layer = document.createElement('div');
  layer.className = 'call';
  const t0 = Date.now();
  layer.innerHTML = `<span class="chip warn" style="align-self:center">${icon('alert', 'sm')} DEMO · no call is placed</span>
    <div class="muted center" style="margin-top:24px">${esc(label)}</div><div class="num">${esc(num)}</div>
    <div class="center muted mono" id="ct">Simulated call 00:00</div>
    <div class="h" style="margin-top:26px">What ViGo would tell the operator</div>
    <div class="script">"My name is <b>${esc(S.me.rider.name)}</b>${S.me.rider.blood_group ? `, blood group <b>${esc(S.me.rider.blood_group)}</b>` : ''}. I'm in ${d.vehicle_reg ? `vehicle <b>${esc(d.vehicle_reg)}</b>` : 'a cab'}${d.driver ? `, driver <b>${esc(d.driver.name)}</b>` : ''}.
      My location is <b>${p ? `${coord(p.lat)}, ${coord(p.lng)}` : 'being fetched'}</b>${d.zone ? `, in a <b>${esc(d.zone.risk)}-risk</b> area` : ''}.
      ${S.incident ? `A ViGo SOS (#${S.incident.id || '…'}) is active and my live location is being tracked.` : ''} My phone is ${esc(S.me.rider.phone)}."</div>
    ${p ? `<a class="btn block" style="margin-top:12px" target="_blank" href="https://maps.google.com/?q=${p.lat},${p.lng}">${icon('pin')} Show my location on a map</a>` : ''}
    <span class="grow"></span>
    <button class="hang" id="hang">${icon('phone', 'lg')}</button><div class="center tiny muted" style="margin-top:8px">End demo</div>`;
  document.body.appendChild(layer);
  const tm = setInterval(() => { const c = $('#ct', layer); if (c) c.textContent = `Simulated call ${dur((Date.now() - t0) / 1000)}`; }, 1000);
  $('#hang', layer).onclick = () => { clearInterval(tm); layer.remove(); };
}

// ---------------- ME ----------------
function meView() {
  const r = S.me.rider;
  return `<div class="top"><div class="logo">Me</div><span class="grow"></span><button class="btn sm ghost" data-a="logout">${icon('logout', 'sm')} Sign out</button></div>
  <div class="view">
    <div class="card"><div class="row">${avatar(r)}<div class="grow"><div style="font-weight:800;font-size:18px">${esc(r.name)}</div><div class="small muted mono">${esc(r.phone)}</div></div></div></div>
    <div class="h">ViGo hub · Bluetooth</div><div class="card" id="me-ble"></div>
    <div class="h">Medical info</div>
    <div class="card"><div class="small muted" style="margin-bottom:12px">Shared only with the control room and the police packet if there is an SOS.</div>
      <div class="field"><label>Blood group</label><select class="input" id="bg">${['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((b) => `<option ${r.blood_group === b ? 'selected' : ''}>${b}</option>`).join('')}</select></div>
      <div class="field"><label>Allergies / conditions</label><textarea class="input" id="mn">${esc(r.medical_notes || '')}</textarea></div>
      <div class="field"><label>Change PIN</label><input class="input mono" id="np" type="password" inputmode="numeric" maxlength="6" placeholder="leave blank to keep"></div>
      <button class="btn primary block" data-a="saveme">Save</button></div>
    ${S.installEvt ? `<button class="btn block" data-a="install" style="margin-top:14px">${icon('download')} Install ViGo on this phone</button>` : ''}
    <div class="h">My rides</div><div class="card" id="rides"><div class="muted small">Loading…</div></div>
  </div>`;
}
function paintMeBle() {
  const el = $('#me-ble'); if (!el) return;
  const st = ble.status;
  el.innerHTML = !ble.supported ? `<div class="small muted">Bluetooth needs Chrome on Android, opened over HTTPS.</div>` :
    ble.connected ? `<div class="row"><div class="avatar round" style="color:#5eead4">${icon('bt')}</div><div class="grow"><b>${esc(ble.info.name || ble.info.id)}</b>
      <div class="small muted">${st ? `Hub ${st.m || 'normal'} · internet ${st.net ? 'OK' : 'down (relaying via this phone)'} · GPS ${st.gps ? 'fix' : 'searching'}` : 'Connected'}</div></div></div>
      <div class="row wrap" style="margin-top:12px"><button class="btn sm" data-a="wifi">${icon('wifi', 'sm')} Set hub Wi-Fi / server</button><button class="btn sm" data-a="locate">${icon('bell', 'sm')} Beep hub</button><button class="btn sm ghost" data-a="bleoff">Disconnect</button></div>`
    : `<div class="small muted" style="margin-bottom:12px">Linking over Bluetooth proves you're in the vehicle, lets SOS reach the hub even without mobile data, and lets your phone carry the hub's data if its internet drops.</div>
      <button class="btn block" data-a="ble2">${icon('bt')} Connect to hub</button>`;
  $$('[data-a]', el).forEach(bindAction);
}
function wifiSheet() {
  sheet(`<h3>Hub network settings</h3><div class="small muted" style="margin-bottom:14px">Sent to the hub over Bluetooth. The hub saves it and reconnects. No reflashing needed.</div>
    <div class="field"><label>Wi-Fi name (SSID)</label><input class="input" id="ws"></div>
    <div class="field"><label>Wi-Fi password</label><input class="input" id="wp" type="password"></div>
    <div class="field"><label>Server address</label><input class="input mono" id="wh" value="${esc(location.host)}"></div>
    <button class="btn primary block" id="go">Send to hub</button>`, (el, close) => {
    $('#go', el).onclick = async () => {
      const [host, port] = $('#wh', el).value.trim().split(':');
      const tls = location.protocol === 'https:' ? 1 : 0;
      try { await sendHub({ c: 'wifi', ssid: $('#ws', el).value, pass: $('#wp', el).value, host, port: Number(port) || (tls ? 443 : 8080), tls }); toast('Sent. The hub will reconnect in a few seconds.', 'ok'); close(); }
      catch (e) { toast(esc(e.message), 'crit'); }
    };
  });
}

// ---------------- bindings ----------------
async function loadRides() {
  const el = $('#rides'); if (!el) return;
  const rides = await api('/rides').catch(() => []);
  el.innerHTML = rides.length ? rides.slice(0, 8).map((r) => `<div class="list-item"><div class="avatar round">${icon('car', 'sm')}</div><div class="grow"><b class="mono">${esc(r.vehicle_reg || r.device_id)}</b>
    <div class="small muted">${new Date(r.started_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} · ${r.ended_at ? dur((r.ended_at - r.started_at) / 1000) : 'in progress'}</div></div>${r.sos ? '<span class="chip crit">SOS</span>' : ''}</div>`).join('')
    : '<div class="muted small">No rides yet.</div>';
}
function bind() {
  $$('#view-host [data-a]').forEach(bindAction);
  $$('#view-host [data-c]').forEach((x) => x.onclick = () => contactSheet(S.me.contacts.find((c) => String(c.id) === x.dataset.c)));
  $$('#view-host [data-call]').forEach((x) => x.onclick = () => { const [n, l] = x.dataset.call.split('|'); demoCall(n, l); });
  $$('#view-host [data-near]').forEach((x) => x.onclick = async (e) => {
    e.preventDefault(); const p = S.pos || await getPos();
    window.open(p ? `https://www.google.com/maps/search/${encodeURIComponent(x.dataset.near)}/@${p.lat},${p.lng},15z` : `https://www.google.com/maps/search/${encodeURIComponent(x.dataset.near + ' near me')}`, '_blank');
  });
  if ($('#map')) initMap();
  if ($('#rides')) loadRides();
  if ($('#me-ble')) paintMeBle();
  if (S.tab === 'help') getPos().then((p) => { if (p) S.pos = p; const c = $('#ecard'); if (c) c.innerHTML = ecard(); });
}
function bindAction(b) {
  b.onclick = async (e) => {
    e.preventDefault();
    const a = b.dataset.a;
    if (a === 'ble') return bleConnect(true);
    if (a === 'ble2') return bleConnect(!S.me.ride);
    if (a === 'scan') return scanSheet();
    if (a === 'code') return codeSheet();
    if (a === 'tocircle') { S.tab = 'circle'; return renderMain(); }
    if (a === 'addc') return contactSheet(null);
    if (a === 'bleoff') { disconnectHub(); return paintMeBle(); }
    if (a === 'wifi') return wifiSheet();
    if (a === 'locate') return sendHub({ c: 'locate' }).catch(() => {});
    if (a === 'install' && S.installEvt) { S.installEvt.prompt(); S.installEvt = null; return; }
    if (a === 'logout') { await api('/logout', {}).catch(() => {}); S.me = null; app.innerHTML = ''; return render(); }
    if (a === 'saveme') {
      try { S.me = await api('/me', { blood_group: $('#bg').value, medical_notes: $('#mn').value, pin: $('#np').value || undefined }, 'PUT'); toast('Saved', 'ok'); renderMain(); } catch (err) { toast(esc(err.message), 'crit'); }
      return;
    }
    if (a === 'share') {
      try { const r = await api('/share', {}); const ok = r.results.filter((x) => x.ok).length; toast(ok ? `Your circle can now follow this ride (${ok} alert${ok === 1 ? '' : 's'} sent)` : 'Link ready — no contacts have joined yet, so share it yourself.', ok ? 'ok' : 'warn'); if (!ok) shareText(`Follow my ViGo ride live: ${r.url}`, r.url); }
      catch (err) { toast(esc(err.message), 'crit'); }
      return;
    }
    if (a === 'end') {
      if (!confirm('End this ride?')) return;
      try { S.me = await api('/ride/end', {}); S.device = null; S.trail = []; S.dist = 0; S.lastPt = null; renderMain(); toast('Ride ended. Thanks for riding with ViGo.', 'ok'); } catch (err) { toast(esc(err.message), 'crit'); }
    }
  };
}

boot();
