import { esc, icon, api, toast, $, $$, dur, coord, avatar, fmtTime } from './util.js';
import { store, connect, disconnect, on, devices } from './live.js';
import { startSiren, stopSiren, startListening, stopListening, drawMeter, unlockAudio, audioReady, audioCtx, player } from './audio.js';
import { makeMap, vehicleIcon, drawZones, gmaps, safeRemove } from './map.js';

import dashboard from './views/dashboard.js';
import incidents from './views/incidents.js';
import incidentDetail from './views/incident.js';
import devicesView from './views/devices.js';
import deviceDetail from './views/device.js';
import drivers from './views/drivers.js';
import history from './views/history.js';
import recordings from './views/recordings.js';
import zonesView from './views/zones.js';
import logs from './views/logs.js';
import users from './views/users.js';
import settings from './views/settings.js';
import riders from './views/riders.js';
import policeDesk from './views/police.js';

const ROUTES = [
  [/^\/?(dashboard)?$/, dashboard, 'dashboard'],
  [/^\/incidents\/(\d+)$/, incidentDetail, 'incidents'],
  [/^\/incidents$/, incidents, 'incidents'],
  [/^\/devices\/([\w-]+)$/, deviceDetail, 'devices'],
  [/^\/devices$/, devicesView, 'devices'],
  [/^\/drivers$/, drivers, 'drivers'],
  [/^\/history$/, history, 'history'],
  [/^\/recordings$/, recordings, 'recordings'],
  [/^\/zones$/, zonesView, 'zones'],
  [/^\/logs$/, logs, 'logs'],
  [/^\/users$/, users, 'users'],
  [/^\/settings$/, settings, 'settings'],
  [/^\/passengers$/, riders, 'passengers'],
  [/^\/police$/, policeDesk, 'police'],
];

const NAV = [
  ['Monitor'],
  ['dashboard', 'Live map', 'map'],
  ['incidents', 'Incidents', 'siren', 'inc'],
  ['history', 'Trip history', 'route'],
  ['recordings', 'Recordings', 'mic'],
  ['police', 'Police desk', 'shield', 'pol'],
  ['Fleet'],
  ['devices', 'Devices', 'hub'],
  ['drivers', 'Drivers', 'idcard'],
  ['passengers', 'Passengers', 'users'],
  ['zones', 'Risk zones', 'zone'],
  ['System'],
  ['logs', 'Logs & audit', 'list'],
  ['users', 'Users', 'users', null, 'admin'],
  ['settings', 'Settings', 'settings'],
];

const root = document.getElementById('root');
let cleanup = null;

// ---------------- boot ----------------
async function boot() {
  try {
    const { user } = await api('/me');
    store.user = user;
    store.settings = await api('/settings');
    shell();
  } catch { login(); }
}
window.addEventListener('vigo:logout', () => { if (store.user) { store.user = null; disconnect(); stopSiren(); login(); } });

// ---------------- login ----------------
function login() {
  if (cleanup) { try { cleanup(); } catch {} cleanup = null; }
  document.title = 'ViGo Command Centre — Sign in';
  root.innerHTML = `
  <div class="login">
    <div class="login-art"><div class="grid-bg"></div>
      <div class="row" style="position:relative"><img src="/img/favicon.svg" width="34" alt=""><b style="letter-spacing:.14em;font-size:12px;color:var(--text-2)">VEHICLE LOCATION TRACKING &amp; EMERGENCY</b></div>
      <div style="position:relative">
        <div class="wordmark">Vi<b>Go</b></div>
        <h2 style="margin-top:18px">SafeRide<br>Command Centre</h2>
        <p>Live location, SOS alerts with in-cab audio, driver records and a full audit trail for every ViGo hub on the road.</p>
      </div>
      <div class="row small muted" style="position:relative;gap:18px">
        <span class="row" style="gap:6px">${icon('shield', 'sm')} AIS 140 aligned design</span>
        <span class="row" style="gap:6px">${icon('mic', 'sm')} Audio evidence, hashed</span>
        <span class="row" style="gap:6px">${icon('list', 'sm')} Every action audited</span>
      </div>
    </div>
    <div class="login-form">
      <form id="lf">
        <div><h2 style="margin:0 0 6px;font-size:24px">Operator sign-in</h2><div class="muted">Use your control-room account.</div></div>
        <div class="field"><label>Username</label><input class="input" name="username" autocomplete="username" required></div>
        <div class="field"><label>Password</label><input class="input" name="password" type="password" autocomplete="current-password" required></div>
        <div class="err" id="lerr"></div>
        <button class="btn primary lg" type="submit">${icon('lock')} Sign in</button>
        <div class="tiny muted">First run: <span class="mono">admin</span> / <span class="mono">vigo@123</span>. Change it in Settings.</div>
      </form>
    </div>
  </div>`;
  $('#lf').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    unlockAudio(); // the sign-in click lets the browser play the alarm later
    try {
      const { user } = await api('/login', { method: 'POST', body: { username: f.username.value, password: f.password.value } });
      store.user = user;
      store.settings = await api('/settings');
      if (!location.hash || location.hash === '#/') location.hash = '#/dashboard';
      shell();
      if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
    } catch (err) { $('#lerr').textContent = err.message; }
  };
}

// ---------------- shell ----------------
function shell() {
  const u = store.user;
  root.innerHTML = `
  <div class="shell">
    <aside class="side">
      <div class="brand"><div class="brand-mark"><img src="/img/favicon.svg" width="26" alt=""></div>
        <div><div class="brand-name">Vi<b>Go</b> Command</div><div class="brand-sub">${esc(store.settings.org_name || 'SafeRide')}</div></div></div>
      <nav class="nav">${NAV.map((n) => n.length === 1 ? `<div class="nav-h">${n[0]}</div>` :
        (n[4] && u.role !== n[4]) ? '' :
        `<a href="#/${n[0]}" data-nav="${n[0]}">${icon(n[2])}<span>${n[1]}</span>${n[3] ? `<span class="badge count hidden" id="nb-${n[3]}"></span>` : ''}</a>`).join('')}</nav>
      <div class="side-foot">
        <div class="link-state" id="link"><span class="dot"></span><span>Connecting…</span></div>
        <div class="me">${avatar({ name: u.name })}<div class="grow" style="min-width:0"><div style="font-weight:600">${esc(u.name)}</div><div class="tiny muted">${esc(u.role)}</div></div>
          <button class="btn ghost icon" id="logout" title="Sign out">${icon('logout')}</button></div>
      </div>
    </aside>
    <section class="main">
      <div id="banner"></div>
      <header class="topbar"><div><h1 id="title">—</h1><div class="crumb" id="crumb"></div></div><span class="grow"></span>
        <div id="top-actions" class="row"></div>
        <button class="btn ghost icon" id="snd" title="Alarm sound">${icon('vol')}</button>
        <span class="clock" id="clock"></span></header>
      <div class="page" id="page"></div>
    </section>
  </div>
  <div id="alert-root"></div><div id="gate-root"></div>`;
  $('#logout').onclick = async () => { try { await api('/logout', { method: 'POST' }); } catch {} store.user = null; disconnect(); stopSiren(); login(); };
  $('#snd').onclick = async () => { await unlockAudio(); updateSoundBtn(); toast(audioReady() ? 'Alarm sound is enabled' : 'Browser blocked audio — click again', audioReady() ? 'ok' : 'warn'); };
  setInterval(() => { const c = $('#clock'); if (c) c.textContent = new Date().toLocaleTimeString('en-IN', { hour12: false }); }, 1000);

  on('link', (ok) => {
    const l = $('#link'); if (!l) return;
    l.innerHTML = ok ? `<span class="dot ok"></span><span>Live link connected</span>` : `<span class="dot crit"></span><span>Live link lost — reconnecting…</span>`;
  });
  on('devices', () => { checkAlarms(); });
  on('device', () => { checkAlarms(); });
  on('incidents', () => { refreshBadges(); });
  on('incident', (m) => {
    if (m.alarm) toast(`${icon('siren', 'sm')} <b>SOS</b> from ${esc(m.incident.device_id)}`, 'crit');
  });
  on('event', (e) => {
    if (e.level === 'warn' && ['overspeed', 'zone', 'impact', 'battery', 'power_lost'].includes(e.kind)) toast(`${icon('alert', 'sm')} ${esc(e.message)}`, 'warn');
  });
  on('settings', async () => { store.settings = await api('/settings'); });
  on('police', () => { refreshBadges(); toast(`${icon('shield', 'sm')} <b>Police help requested</b> by family (demo) — see Police desk`, 'crit'); });
  connect();
  window.onhashchange = route;
  route();
  refreshBadges();
  setInterval(updateBanner, 1000);
  setInterval(updateSoundBtn, 2000);
}

function updateSoundBtn() {
  const b = $('#snd'); if (!b) return;
  const ok = audioReady();
  b.innerHTML = icon(ok ? 'vol' : 'volx');
  b.style.color = ok ? '' : 'var(--warn)';
  b.title = ok ? 'Alarm sound enabled' : 'Click to enable alarm sound';
}

async function refreshBadges() {
  try {
    const open = await api('/incidents?status=open&limit=100');
    const b = $('#nb-inc');
    if (b) { b.textContent = open.length; b.classList.toggle('hidden', !open.length); }
    const pr = await api('/police-requests?status=open');
    const nb = $('#nb-pol'), n = pr.filter((x) => x.status === 'new').length;
    if (nb) { nb.textContent = n; nb.classList.toggle('hidden', !n); }
  } catch {}
}

function route() {
  const path = (location.hash || '#/dashboard').slice(1).split('?')[0];
  const query = Object.fromEntries(new URLSearchParams((location.hash.split('?')[1]) || ''));
  let hit = ROUTES.find(([re]) => re.test(path));
  if (!hit) { location.hash = '#/dashboard'; return; }
  const [re, view, nav] = hit;
  const params = path.match(re).slice(1);
  $$('.nav a').forEach((a) => a.classList.toggle('on', a.dataset.nav === nav));
  if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
  const page = $('#page');
  page.className = 'page';
  page.innerHTML = '';
  $('#top-actions').innerHTML = '';
  const ctx = {
    setTitle: (t, crumb = '') => { $('#title').textContent = t; $('#crumb').innerHTML = crumb; document.title = `${t} · ViGo`; },
    actions: (html) => { $('#top-actions').innerHTML = html; return $('#top-actions'); },
    flush: () => { page.className = 'page flush'; },
    query,
  };
  try { cleanup = view(page, params, ctx) || null; }
  catch (e) { console.error(e); page.innerHTML = `<div class="empty">Something went wrong: ${esc(e.message)}</div>`; }
  updateBanner();
}

// ---------------- SOS banner ----------------
function updateBanner() {
  const el = $('#banner'); if (!el) return;
  const list = devices().filter((d) => d.incident);
  if (!list.length) { if (el.innerHTML) el.innerHTML = ''; flashTitle(false); return; }
  el.innerHTML = list.map((d) => {
    const i = d.incident, acked = !!i.acknowledged_at;
    const t = dur((Date.now() - i.triggered_at) / 1000);
    return `<div class="sos-banner ${acked ? 'ack' : i.silent ? 'silent' : ''}" data-inc="${i.id}">${icon('siren')}
      <span>${acked ? 'SOS ACKNOWLEDGED — waiting for device to reset' : i.silent ? 'SILENT SOS — driver not alerted' : 'SOS ACTIVE'} · ${esc(d.name)}${d.rider ? ` · passenger ${esc(d.rider.name)}` : ''} · ${esc(d.driver ? d.driver.name : 'No driver')} · ${esc(d.vehicle_reg || '')}</span>
      <span class="mono">${t}</span><span class="grow"></span>
      ${!acked ? `<button class="btn sm" data-open="${d.id}">Open alert</button>` : ''}<button class="btn sm" data-goto="${i.id}">Incident #${i.id}</button></div>`;
  }).join('');
  $$('[data-open]', el).forEach((b) => b.onclick = (e) => { e.stopPropagation(); minimized.delete(Number(devices().find((d) => d.id === b.dataset.open).incident.id)); checkAlarms(true); });
  $$('[data-goto]', el).forEach((b) => b.onclick = (e) => { e.stopPropagation(); location.hash = `#/incidents/${b.dataset.goto}`; });
  flashTitle(list.some((d) => !d.incident.acknowledged_at));
}
let flashT = null;
function flashTitle(on) {
  if (on && !flashT) { let f = false; const base = document.title; flashT = setInterval(() => { document.title = (f = !f) ? '🚨 SOS ACTIVE — ViGo' : base.replace('🚨 SOS ACTIVE — ViGo', 'ViGo'); }, 900); }
  if (!on && flashT) { clearInterval(flashT); flashT = null; }
}

// ---------------- alert mode ----------------
const minimized = new Set();   // incident ids the operator minimised
const sirenMuted = new Set();  // incident ids with siren muted
const notified = new Set();
let overlay = null;            // { incId, devId, cleanup }

function checkAlarms(force) {
  const pending = devices().filter((d) => d.incident && d.incident.status === 'active' && !d.incident.acknowledged_at);
  const ringing = pending.filter((d) => !sirenMuted.has(d.incident.id));
  if (ringing.length && store.settings.siren_enabled !== '0') startSiren(); else stopSiren();
  for (const d of pending) {
    if (!notified.has(d.incident.id) && 'Notification' in window && Notification.permission === 'granted') {
      notified.add(d.incident.id);
      try { new Notification('🚨 ViGo SOS', { body: `${d.name} · ${d.driver ? d.driver.name : ''} · ${d.vehicle_reg || ''}`, requireInteraction: true }); } catch {}
    }
  }
  if (!store.connected && !pending.length) return;
  const show = pending.find((d) => !minimized.has(d.incident.id));
  if (overlay && (!show || overlay.incId !== show.incident.id)) closeOverlay();
  if (show && !overlay) openOverlay(show);
  soundGate(pending.length > 0);
  if (force && show && overlay) overlay.refresh();
}

function soundGate(needed) {
  const g = $('#gate-root'); if (!g) return;
  if (!needed || audioReady()) { g.innerHTML = ''; return; }
  if (g.innerHTML) return;
  g.innerHTML = `<div class="sound-gate glass">${icon('volx')}<span>The browser is blocking the alarm sound.</span>
    <button class="btn danger sm" id="gate-btn">Enable sound</button></div>`;
  $('#gate-btn').onclick = async () => { await unlockAudio(); g.innerHTML = ''; checkAlarms(); };
}

function openOverlay(d) {
  const inc = d.incident;
  const host = $('#alert-root');
  const silent = !!inc.silent;
  const trig = { app: 'passenger app', 'app-ble': 'passenger app (Bluetooth)', button: 'hub button', 'button-ble': 'hub button (relayed by phone)' }[inc.trigger] || inc.trigger;
  host.innerHTML = `
  <div class="alert-veil ${silent ? 'silent' : ''}"><div class="alert-card">
    <div class="alert-top"><div class="alert-siren">${icon(silent ? 'eyeoff' : 'siren', 'lg')}</div>
      <div class="grow"><h2>${silent ? 'SILENT SOS' : 'SOS ALERT'} — ${esc(d.name)}</h2><div style="opacity:.9">Incident #${inc.id} · from ${esc(trig)} at ${fmtTime(inc.triggered_at)}</div></div>
      <div style="text-align:right"><div class="tiny" style="opacity:.8">ELAPSED</div><div class="big-timer" id="al-timer">00:00</div></div></div>
    ${silent ? `<div class="silent-warn">${icon('alert')}<div><b>The passenger raised a silent alarm: the driver has NOT been alerted.</b> Do not call the driver or play anything on the hub. Listen to the cabin, track quietly and dispatch help.</div></div>` : ''}
    <div class="alert-body">
      <div style="border-right:1px solid #3a1d22">
        <div class="alert-map" id="al-map"></div>
        <div class="row between" style="margin-top:10px">
          <div class="mono small" id="al-pos">—</div>
          <a class="btn sm" id="al-gmaps" target="_blank" rel="noopener">${icon('ext', 'sm')} Google Maps</a>
        </div>
        <div class="tiles" style="margin-top:12px">
          <div class="tile"><div class="k">${icon('gauge')} Speed</div><div class="v" id="al-spd">—</div></div>
          <div class="tile"><div class="k">${icon('zone')} Zone</div><div class="v" id="al-zone">—</div></div>
          <div class="tile"><div class="k">${icon('sat')} GPS</div><div class="v" id="al-gps">—</div></div>
        </div>
      </div>
      <div class="col" style="gap:14px">
        <div class="driver-card">${avatar(d.driver, 'lg')}<div class="grow">
          <div style="font-size:17px;font-weight:800">${esc(d.driver ? d.driver.name : 'No driver assigned')}</div>
          <div class="muted small">${esc(d.vehicle_reg || '')}${d.driver && d.driver.badge_no ? ` · Badge ${esc(d.driver.badge_no)}` : ''}</div></div></div>
        ${d.rider ? `<div class="pax"><div class="tiny" style="opacity:.7;font-weight:700;letter-spacing:.08em">PASSENGER (APP)</div><div class="row between"><b style="font-size:15px">${esc(d.rider.name)}</b><a href="tel:${esc(d.rider.phone)}">${esc(d.rider.phone)}</a></div>
          <div class="small" id="al-phone" style="opacity:.8">Phone location: ${inc.phone_lat != null ? `${coord(inc.phone_lat)}, ${coord(inc.phone_lng)}` : 'waiting…'}</div></div>` : ''}
        <dl class="kv">
          <dt>Driver phone</dt><dd>${silent ? '<span style="color:#fbbf24">do not call (silent SOS)</span>' : d.driver && d.driver.phone ? `<a href="tel:${esc(d.driver.phone)}">${esc(d.driver.phone)}</a>` : '—'}</dd>
          <dt>Emergency</dt><dd>${d.driver && d.driver.emergency_phone ? `${esc(d.driver.emergency_name || '')} · <a href="tel:${esc(d.driver.emergency_phone)}">${esc(d.driver.emergency_phone)}</a>` : '—'}</dd>
          <dt>Licence</dt><dd class="mono">${esc(d.driver && d.driver.license_no || '—')}</dd>
          <dt>Device</dt><dd>${esc(d.id)} · ${d.online ? '<span class="badge ok">ONLINE</span>' : '<span class="badge crit">OFFLINE</span>'}</dd>
        </dl>
        <div>
          <div class="row between" style="margin-bottom:6px"><span class="section-title" style="margin:0">${icon('mic', 'sm')} Live cabin audio</span>
            <span class="small" id="al-astat">waiting…</span></div>
          <div class="meter"><span class="tag">LIVE · RECORDING</span><canvas id="al-meter"></canvas></div>
          <div class="row" style="margin-top:8px">
            <button class="btn sm" id="al-listen">${icon('vol', 'sm')} Mute audio</button>
            <input type="range" min="0" max="4" step="0.1" value="1.4" id="al-vol" style="flex:1;accent-color:#ef4444">
          </div>
        </div>
      </div>
    </div>
    <div class="alert-actions">
      <button class="btn danger lg" id="al-ack">${icon('check')} Acknowledge &amp; reset device</button>
      <button class="btn lg" id="al-mute">${icon('volx')} Silence siren</button>
      <span class="grow"></span>
      <button class="btn lg" id="al-open">${icon('file')} Open incident</button>
      <button class="btn lg ghost" id="al-min">Minimise</button>
    </div>
  </div></div>`;

  const map = makeMap($('#al-map'), { zoom: 16, center: d.tel && d.tel.lat ? [d.tel.lat, d.tel.lng] : undefined });
  api('/zones').then((z) => drawZones(map, z)).catch(() => {});
  const mk = L.marker(d.tel && d.tel.lat ? [d.tel.lat, d.tel.lng] : map.getCenter(), { icon: vehicleIcon(d) }).addTo(map);
  const trail = L.polyline([], { color: '#ef4444', weight: 4, opacity: 0.85 }).addTo(map);
  setTimeout(() => map.invalidateSize(), 50);

  const auto = store.settings.auto_listen_sos !== '0';
  let listening = false;
  const doListen = (onOff) => {
    if (onOff && !listening) { startListening(d.id, d.sample_rate); listening = true; }
    if (!onOff && listening) { stopListening(d.id); listening = false; }
  };
  if (auto) doListen(true);
  const stopMeter = drawMeter($('#al-meter'), d.id);
  let muted = false;
  $('#al-listen').onclick = () => {
    if (!listening) { doListen(true); muted = false; }
    else { muted = !muted; const p = player(d.id); if (p) p.mute(muted); }
    $('#al-listen').innerHTML = `${icon(muted || !listening ? 'volx' : 'vol', 'sm')} ${muted || !listening ? 'Unmute audio' : 'Mute audio'}`;
  };
  if (!auto) $('#al-listen').innerHTML = `${icon('volx', 'sm')} Listen live`;
  $('#al-vol').oninput = (e) => { const p = player(d.id); if (p) p.setVolume(Number(e.target.value)); };

  $('#al-mute').onclick = () => { sirenMuted.add(inc.id); unlockAudio(); checkAlarms(); $('#al-mute').disabled = true; $('#al-mute').innerHTML = `${icon('volx')} Siren silenced`; };
  $('#al-open').onclick = () => { minimized.add(inc.id); location.hash = `#/incidents/${inc.id}`; checkAlarms(); };
  $('#al-min').onclick = () => { minimized.add(inc.id); checkAlarms(); };
  $('#al-ack').onclick = async (e) => {
    e.currentTarget.disabled = true;
    try {
      const r = await api(`/incidents/${inc.id}/ack`, { method: 'POST' });
      toast(r.command.delivered ? `Incident #${inc.id} acknowledged — reset sent to ${esc(d.name)}` : `Acknowledged. ${esc(d.name)} is offline; the reset will be delivered when it reconnects.`, r.command.delivered ? 'ok' : 'warn');
    } catch (err) { toast(esc(err.message), 'crit'); e.currentTarget.disabled = false; }
  };

  const refresh = () => {
    const cur = store.devices.get(d.id) || d;
    const t = cur.tel || {};
    $('#al-timer').textContent = dur((Date.now() - inc.triggered_at) / 1000);
    if (t.lat != null) {
      const ll = [t.lat, t.lng];
      mk.setLatLng(ll); mk.setIcon(vehicleIcon(cur));
      const pts = trail.getLatLngs();
      const last = pts[pts.length - 1];
      if (!last || last.lat !== t.lat || last.lng !== t.lng) trail.addLatLng(ll);
      if (!map.getBounds().pad(-0.25).contains(ll)) map.panTo(ll);
      $('#al-pos').textContent = `${coord(t.lat)}, ${coord(t.lng)}`;
      $('#al-gmaps').href = gmaps(t.lat, t.lng);
    }
    $('#al-spd').innerHTML = `${(t.speed || 0).toFixed(0)} <small>km/h</small>`;
    $('#al-zone').innerHTML = cur.zone ? `<span style="color:${cur.zone.risk === 'high' ? '#f87171' : cur.zone.risk === 'moderate' ? '#fbbf24' : '#4ade80'}">${esc(cur.zone.risk.toUpperCase())}</span>` : 'none';
    $('#al-gps').innerHTML = t.fix ? `${t.sats} <small>sats</small>` : '<span style="color:#fbbf24">no fix</span>';
    const p = player(d.id);
    const live = p && performance.now() - p.lastAt < 1500;
    $('#al-astat').innerHTML = !audioReady() ? '<span style="color:#fbbf24">click anywhere to enable sound</span>' : live ? '<span style="color:#4ade80">● streaming</span>' : cur.online ? 'waiting for mic…' : '<span style="color:#f87171">device offline</span>';
  };
  refresh();
  const timer = setInterval(refresh, 1000);
  const off = on('tel', (x) => { if (x.id === d.id) refresh(); });
  const offPh = on('phone', (m) => { if (m.device_id === d.id && $('#al-phone')) $('#al-phone').textContent = `Phone location: ${coord(m.lat)}, ${coord(m.lng)} (±${Math.round(m.acc || 0)} m)`; });
  overlay = { incId: inc.id, devId: d.id, refresh, cleanup: () => { clearInterval(timer); off(); offPh(); stopMeter(); doListen(false); safeRemove(map); } };
}

function closeOverlay() {
  if (!overlay) return;
  overlay.cleanup();
  overlay = null;
  $('#alert-root').innerHTML = '';
}

boot();
