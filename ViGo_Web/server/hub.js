// The live hub: device connections (ESP32 / simulator), browser connections,
// incident lifecycle, audio relay + recording, and rule-based alerts.
const path = require('path');
const fs = require('fs');
const { run, get, all, insert, REC_DIR, getSettings } = require('./db');
const { WavWriter } = require('./wav');
const notify = require('./notify');

const live = new Map();        // deviceId -> live state
const browsers = new Set();    // { ws, user, listen:Set<deviceId> }
const viewers = new Set();     // passenger app / family portal / police sockets: { ws, kind, deviceId, riderId, audio }
const hooks = { onIncident: null, onIncidentUpdate: null };
let zones = [];
let settings = getSettings();
let cmdSeq = 1;

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const S = () => ({
  speedLimit: num(settings.speed_limit_kmh, 50),
  offlineMs: num(settings.offline_timeout_s, 20) * 1000,
  lowBat: num(settings.low_battery_pct, 20),
  impactG: num(settings.impact_g, 2.5),
});

function reloadSettings() { settings = getSettings(); }
function reloadZones() {
  zones = all('SELECT * FROM zones WHERE active = 1');
  broadcast({ t: 'zones' });
}

// ---------------- events ----------------
function logEvent(deviceId, level, kind, message, data) {
  const ev = { ts: Date.now(), device_id: deviceId || null, level, kind, message, data: data ? JSON.stringify(data) : null };
  ev.id = insert('INSERT INTO events(ts, device_id, level, kind, message, data) VALUES (?,?,?,?,?,?)',
    ev.ts, ev.device_id, ev.level, ev.kind, ev.message, ev.data);
  broadcast({ t: 'event', event: ev });
  return ev;
}

// ---------------- helpers ----------------
function deviceRow(id) { return get('SELECT * FROM devices WHERE id = ?', id); }
function driverRow(id) { return id ? get('SELECT * FROM drivers WHERE id = ?', id) : null; }

function getLive(id) {
  let s = live.get(id);
  if (!s) {
    s = {
      id, ws: null, online: false, ip: null, connectedAt: null, lastMsg: 0,
      mode: 'normal', fw: null, sampleRate: 8000, caps: {},
      tel: {}, lastTelSave: 0, lastDbTouch: 0,
      audio: { lastFrameAt: 0, writer: null, recId: null, kind: null, bytesSinceNotify: 0 },
      flags: { overSince: 0, overLogged: false, lowBatLogged: false, zoneId: null, lastImpact: 0 },
      sosCountdown: null, trackingBy: null, pending: [],
    };
    const row = deviceRow(id);
    if (row && row.last_lat != null) s.tel = { lat: row.last_lat, lng: row.last_lng };
    live.set(id, s);
  }
  return s;
}

function zoneAt(lat, lng) {
  if (lat == null || lng == null) return null;
  const rank = { high: 3, moderate: 2, low: 1 };
  let best = null;
  for (const z of zones) {
    if (distM(lat, lng, z.lat, z.lng) <= z.radius_m && (!best || rank[z.risk] > rank[best.risk])) best = z;
  }
  return best;
}

function distM(a1, o1, a2, o2) {
  const R = 6371000, r = Math.PI / 180;
  const da = (a2 - a1) * r, dO = (o2 - o1) * r;
  const h = Math.sin(da / 2) ** 2 + Math.cos(a1 * r) * Math.cos(a2 * r) * Math.sin(dO / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function openIncident(deviceId) {
  return get(`SELECT * FROM incidents WHERE device_id = ? AND device_cleared_at IS NULL
    AND status IN ('active','acknowledged') ORDER BY id DESC LIMIT 1`, deviceId);
}

function publicState(id) {
  const row = deviceRow(id);
  if (!row) return null;
  const s = getLive(id);
  const drv = driverRow(row.driver_id);
  const inc = openIncident(id);
  const z = zoneAt(s.tel.lat, s.tel.lng);
  return {
    id: row.id, name: row.name, vehicle_reg: row.vehicle_reg, enabled: !!row.enabled,
    driver: drv ? { id: drv.id, name: drv.name, phone: drv.phone, photo: drv.photo, license_no: drv.license_no,
      badge_no: drv.badge_no, emergency_name: drv.emergency_name, emergency_phone: drv.emergency_phone, status: drv.status } : null,
    online: s.online, ip: s.ip, fw: s.fw || row.fw, mode: s.mode, connected_at: s.connectedAt,
    last_seen: s.lastMsg || row.last_seen, tel: s.tel, sos_countdown: s.sosCountdown,
    audio_live: Date.now() - s.audio.lastFrameAt < 2500, sample_rate: s.sampleRate,
    zone: z ? { id: z.id, name: z.name, risk: z.risk } : null,
    incident: inc || null, tracking_by: s.trackingBy,
    relay: !s.online && Date.now() - (s.relayAt || 0) < 15000 ? { by: s.relayBy, at: s.relayAt } : null, rider: get('SELECT p.id, p.name, p.phone, r.started_at FROM rides r JOIN riders p ON p.id = r.rider_id WHERE r.device_id = ? AND r.ended_at IS NULL ORDER BY r.id DESC LIMIT 1', id) || null,
  };
}

function allStates() {
  return all('SELECT id FROM devices ORDER BY id').map((r) => publicState(r.id));
}

function pushState(id) {
  broadcast({ t: 'device', device: publicState(id) });
  for (const v of viewers) if (v.deviceId === id) sendViewer(v, { t: 'state', device: viewerState(id, v.kind) });
}

// ---------------- viewers (passenger app, family portal, police) ----------------
function viewerState(id, kind) {
  const p = publicState(id);
  if (!p) return null;
  const full = kind === 'police';
  const inc = p.incident;
  return {
    id: p.id, name: p.name, vehicle_reg: p.vehicle_reg, online: p.online, mode: p.mode, tel: p.tel, zone: p.zone,
    last_seen: p.last_seen, audio_live: p.audio_live, sample_rate: p.sample_rate, relay: !!p.relay,
    driver: p.driver ? { name: p.driver.name, photo: p.driver.photo, badge_no: p.driver.badge_no, license_no: full ? p.driver.license_no : undefined,
      phone: full || kind === 'rider' ? p.driver.phone : undefined } : null,
    incident: inc ? viewerIncident(inc) : null,
  };
}
function viewerIncident(i) {
  return { id: i.id, status: i.status, silent: !!i.silent, trigger: i.trigger, triggered_at: i.triggered_at,
    acknowledged_at: i.acknowledged_at, device_cleared_at: i.device_cleared_at, resolved_at: i.resolved_at,
    phone_lat: i.phone_lat, phone_lng: i.phone_lng, phone_at: i.phone_at, rider_safe_at: i.rider_safe_at, rider_id: i.rider_id };
}
function sendViewer(v, obj) { if (v.ws.readyState === 1) v.ws.send(JSON.stringify(obj)); }
function notifyViewers(deviceId, obj) { for (const v of viewers) if (v.deviceId === deviceId) sendViewer(v, obj); }
function addViewer(ws, opts) {
  const v = { ws, kind: opts.kind, deviceId: opts.deviceId || null, riderId: opts.riderId || null, audio: false, canAudio: opts.canAudio || (() => false) };
  viewers.add(v);
  if (v.deviceId) sendViewer(v, { t: 'state', device: viewerState(v.deviceId, v.kind), now: Date.now() });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let m; try { m = JSON.parse(String(data)); } catch { return; }
    if (m.t === 'listen') {
      v.audio = !!m.on && v.canAudio(v);
      sendViewer(v, { t: 'listen', on: v.audio, reason: m.on && !v.audio ? 'Audio is only available during an active SOS' : null });
    }
  });
  const drop = () => viewers.delete(v);
  ws.on('close', drop); ws.on('error', drop);
  return v;
}
function setViewerDevice(riderId, deviceId) {
  for (const v of viewers) if (v.kind === 'rider' && v.riderId === riderId) {
    v.deviceId = deviceId;
    sendViewer(v, { t: 'state', device: deviceId ? viewerState(deviceId, 'rider') : null, now: Date.now() });
  }
}
function incidentChanged(inc, alarm) {
  broadcast({ t: 'incident', incident: inc, alarm: !!alarm });
  notifyViewers(inc.device_id, { t: 'incident', incident: viewerIncident(inc), alarm: !!alarm });
  if (!alarm && hooks.onIncidentUpdate) { try { hooks.onIncidentUpdate(inc); } catch (e) { console.error(e); } }
}

// ---------------- browsers ----------------
function broadcast(obj) {
  const msg = JSON.stringify(obj);
  for (const b of browsers) if (b.ws.readyState === 1) b.ws.send(msg);
}

function addBrowser(ws, user) {
  const b = { ws, user, listen: new Set() };
  browsers.add(b);
  ws.send(JSON.stringify({ t: 'snapshot', devices: allStates(), now: Date.now() }));
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let m; try { m = JSON.parse(String(data)); } catch { return; }
    if (m.t === 'listen' && m.device) {
      if (m.on) b.listen.add(m.device); else b.listen.delete(m.device);
    } else if (m.t === 'ping') {
      ws.send(JSON.stringify({ t: 'pong', now: Date.now() }));
    }
  });
  ws.on('close', () => browsers.delete(b));
  ws.on('error', () => browsers.delete(b));
}

// ---------------- device commands ----------------
const SUPERSEDES = { track_start: ['track_stop', 'track_start'], track_stop: ['track_start', 'track_stop'], ack_sos: ['ack_sos', 'sos_remote'], sos_remote: ['sos_remote', 'ack_sos', 'track_start'] };

function sendCommand(deviceId, cmd, args = {}, by = 'system') {
  const s = getLive(deviceId);
  const c = { t: 'cmd', id: cmdSeq++, cmd, args };
  const retry = ['ack_sos', 'track_start', 'track_stop', 'set_info', 'sos_remote'].includes(cmd);
  if (retry) {
    const drop = SUPERSEDES[cmd] || [cmd];
    s.pending = s.pending.filter((p) => !drop.includes(p.cmd));
    s.pending.push({ ...c, by, at: Date.now() });
  }
  if (s.online && s.ws && s.ws.readyState === 1) {
    s.ws.send(JSON.stringify(c));
    return { id: c.id, delivered: true, queued: retry };
  }
  return { id: c.id, delivered: false, queued: retry };
}

function flushPending(s) {
  for (const p of s.pending) {
    if (s.ws && s.ws.readyState === 1) s.ws.send(JSON.stringify({ t: 'cmd', id: p.id, cmd: p.cmd, args: p.args }));
  }
}

function infoArgs(deviceId) {
  const row = deviceRow(deviceId);
  const drv = row ? driverRow(row.driver_id) : null;
  return { name: row ? row.name : deviceId, vehicle: row ? row.vehicle_reg || '' : '', driver: drv ? drv.name : '' };
}

// ---------------- incidents ----------------
function startIncident(deviceId, trigger = 'button', opts = {}) {
  const existing = openIncident(deviceId);
  if (existing) {
    // a loud trigger (hub button) during a silent SOS escalates it
    if (existing.silent && opts.escalate) {
      run('UPDATE incidents SET silent = 0 WHERE id = ?', existing.id);
      logEvent(deviceId, 'critical', 'sos', `Silent SOS #${existing.id} escalated to a full SOS (${trigger})`, { incident: existing.id });
      const up = get('SELECT * FROM incidents WHERE id = ?', existing.id);
      incidentChanged(up, true); pushState(deviceId);
      return up;
    }
    return existing;
  }
  const row = deviceRow(deviceId);
  const drv = driverRow(row && row.driver_id);
  const s = getLive(deviceId);
  const ride = opts.ride || get('SELECT * FROM rides WHERE device_id = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1', deviceId);
  const rider = ride ? get('SELECT * FROM riders WHERE id = ?', ride.rider_id) : null;
  const lat = s.tel.lat ?? opts.lat ?? null, lng = s.tel.lng ?? opts.lng ?? null;
  const z = zoneAt(lat, lng);
  const now = Date.now();
  const id = insert(`INSERT INTO incidents(device_id, driver_id, driver_name, vehicle_reg, trigger, status, triggered_at,
    start_lat, start_lng, zone_name, zone_risk, silent, rider_id, rider_name, rider_phone, ride_id, phone_lat, phone_lng, phone_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    deviceId, drv ? drv.id : null, drv ? drv.name : null, row ? row.vehicle_reg : null, trigger, 'active', now,
    lat, lng, z ? z.name : null, z ? z.risk : null, opts.silent ? 1 : 0,
    rider ? rider.id : null, rider ? rider.name : null, rider ? rider.phone : null, ride ? ride.id : null,
    opts.lat ?? null, opts.lng ?? null, opts.lat != null ? now : null);
  const inc = get('SELECT * FROM incidents WHERE id = ?', id);
  const label = opts.silent ? 'SILENT SOS' : 'SOS';
  logEvent(deviceId, 'critical', 'sos', `${label} triggered on ${row ? row.name : deviceId} (${trigger === 'app' ? 'passenger app' : trigger})${rider ? ` · passenger ${rider.name}` : ''}`, { incident: id, lat, lng, silent: !!opts.silent });
  if (hooks.onIncident) { try { hooks.onIncident(inc, opts); } catch (e) { console.error(e); } }
  // An in-progress tracking recording becomes part of the SOS evidence
  if (s.audio.writer && s.audio.kind === 'tracking') closeRecording(s);
  incidentChanged(inc, true);
  pushState(deviceId);
  return inc;
}

function acknowledgeIncident(incId, user) {
  const inc = get('SELECT * FROM incidents WHERE id = ?', incId);
  if (!inc) return null;
  if (!inc.acknowledged_at) {
    run(`UPDATE incidents SET status = CASE WHEN status = 'active' THEN 'acknowledged' ELSE status END,
      acknowledged_at = ?, acknowledged_by = ? WHERE id = ?`, Date.now(), user, incId);
    logEvent(inc.device_id, 'info', 'sos_ack', `SOS #${incId} acknowledged by ${user}`, { incident: incId });
  }
  const s = getLive(inc.device_id);
  s.pending = s.pending.filter((p) => p.cmd !== 'sos_remote');
  const r = sendCommand(inc.device_id, 'ack_sos', { incident: incId, silent: !!inc.silent }, user);
  if (s.mode !== 'sos' && !inc.device_cleared_at) {
    run('UPDATE incidents SET device_cleared_at = ? WHERE id = ?', Date.now(), incId);
    s.pending = s.pending.filter((p) => p.cmd !== 'ack_sos');
  }
  const out = get('SELECT * FROM incidents WHERE id = ?', incId);
  incidentChanged(out);
  pushState(inc.device_id);
  return { incident: out, command: r };
}

function updateIncidentStatus(incId, status, user, outcome) {
  const inc = get('SELECT * FROM incidents WHERE id = ?', incId);
  if (!inc) return null;
  if (status === 'resolved' || status === 'false_alarm') {
    run('UPDATE incidents SET status = ?, resolved_at = ?, resolved_by = ?, outcome = COALESCE(?, outcome) WHERE id = ?',
      status, Date.now(), user, outcome || null, incId);
  } else {
    run('UPDATE incidents SET status = ? WHERE id = ?', status, incId);
  }
  const out = get('SELECT * FROM incidents WHERE id = ?', incId);
  logEvent(inc.device_id, 'info', 'incident', `Incident #${incId} marked ${status.replace('_', ' ')} by ${user}`, { incident: incId });
  incidentChanged(out);
  pushState(inc.device_id);
  return out;
}

// ---------------- audio ----------------
function stamp(ts) {
  const d = new Date(ts), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function openRecording(s) {
  const kind = s.mode === 'sos' ? 'sos' : 'tracking';
  const inc = kind === 'sos' ? openIncident(s.id) : null;
  const ts = Date.now();
  const file = `${s.id}_${kind}_${stamp(ts)}.wav`;
  s.audio.writer = new WavWriter(path.join(REC_DIR, file), s.sampleRate);
  s.audio.kind = kind;
  s.audio.recId = insert(`INSERT INTO recordings(device_id, incident_id, kind, file, sample_rate, started_at, started_by)
    VALUES (?,?,?,?,?,?,?)`, s.id, inc ? inc.id : null, kind, file, s.sampleRate, ts, kind === 'sos' ? 'SOS' : (s.trackingBy || 'operator'));
  logEvent(s.id, 'info', 'recording', `Audio recording started (${kind})`, { recording: s.audio.recId });
  broadcast({ t: 'recording', id: s.audio.recId, device_id: s.id, state: 'started' });
}

function closeRecording(s) {
  if (!s.audio.writer) return;
  const r = s.audio.writer.close();
  run('UPDATE recordings SET ended_at = ?, duration_s = ?, bytes = ?, sha256 = ? WHERE id = ?',
    Date.now(), r.duration, r.bytes, r.sha256, s.audio.recId);
  logEvent(s.id, 'info', 'recording', `Audio recording saved (${s.audio.kind}, ${r.duration.toFixed(1)} s)`, { recording: s.audio.recId });
  broadcast({ t: 'recording', id: s.audio.recId, device_id: s.id, state: 'saved' });
  s.audio.writer = null; s.audio.recId = null; s.audio.kind = null;
}

function onAudio(s, buf) {
  const now = Date.now();
  const wasLive = now - s.audio.lastFrameAt < 2500;
  s.audio.lastFrameAt = now;
  if (s.mode === 'normal') return; // audio is only accepted in SOS or tracking mode
  const kind = s.mode === 'sos' ? 'sos' : 'tracking';
  if (s.audio.writer && s.audio.kind !== kind) closeRecording(s);
  if (!s.audio.writer) openRecording(s);
  s.audio.writer.write(buf);
  // relay to listening browsers: [idLen][id][pcm]
  const idb = Buffer.from(s.id);
  const frame = Buffer.concat([Buffer.from([idb.length]), idb, buf]);
  for (const b of browsers) {
    if (b.listen.has(s.id) && b.ws.readyState === 1 && b.ws.bufferedAmount < 256 * 1024) b.ws.send(frame, { binary: true });
  }
  const open = s.mode === 'sos';
  for (const v of viewers) {
    if (v.audio && open && v.deviceId === s.id && v.ws.readyState === 1 && v.ws.bufferedAmount < 256 * 1024) v.ws.send(buf, { binary: true });
  }
  if (!wasLive) pushState(s.id);
}

// ---------------- telemetry & rules ----------------
function setMode(s, mode, source) {
  if (!['normal', 'sos', 'tracking'].includes(mode) || mode === s.mode) return;
  const prev = s.mode;
  s.mode = mode;
  if (mode === 'sos') {
    s.sosCountdown = null;
    startIncident(s.id, source === 'tel' ? 'button' : source, { silent: !!s.silentFlag });
  }
  if (prev === 'sos' && mode !== 'sos') {
    const inc = openIncident(s.id);
    if (inc) {
      run('UPDATE incidents SET device_cleared_at = ? WHERE id = ?', Date.now(), inc.id);
      logEvent(s.id, inc.acknowledged_at ? 'info' : 'warn', 'sos_clear',
        inc.acknowledged_at ? `Device returned to ${mode} after acknowledgement` : `Device left SOS without acknowledgement`, { incident: inc.id });
      incidentChanged(get('SELECT * FROM incidents WHERE id = ?', inc.id));
    }
    s.pending = s.pending.filter((p) => p.cmd !== 'ack_sos');
  }
  if (mode === 'tracking') logEvent(s.id, 'info', 'tracking', `Tracking mode ON${s.trackingBy ? ` (by ${s.trackingBy})` : ''}`);
  if (prev === 'tracking' && mode !== 'tracking') {
    logEvent(s.id, 'info', 'tracking', 'Tracking mode OFF');
    s.pending = s.pending.filter((p) => p.cmd !== 'track_stop');
    if (mode === 'normal') s.trackingBy = null;
  }
  if (mode === 'tracking') s.pending = s.pending.filter((p) => p.cmd !== 'track_start');
  if (s.audio.writer) closeRecording(s);
  pushState(s.id);
}

function onTelemetry(s, m) {
  const now = Date.now();
  const t = {
    lat: m.fix ? num(m.lat, null) : s.tel.lat, lng: m.fix ? num(m.lng, null) : s.tel.lng,
    fix: m.fix ? 1 : 0, speed: num(m.spd, 0), heading: num(m.hdg, 0), alt: num(m.alt, null),
    sats: num(m.sats, 0), hdop: num(m.hdop, null), bat: m.bat == null ? null : num(m.bat, null),
    charging: m.chg == null ? null : !!m.chg, vin: m.vin == null ? null : !!m.vin,
    rssi: num(m.rssi, null), uptime: num(m.up, null), heap: num(m.heap, null),
    ax: num(m.ax, null), ay: num(m.ay, null), az: num(m.az, null),
    gforce: m.ax != null ? Math.sqrt(m.ax ** 2 + m.ay ** 2 + m.az ** 2) : null,
    tilt: num(m.tilt, null), temp: num(m.temp, null),
    btn: m.btn == null ? null : !!m.btn, mic: m.mic == null ? null : num(m.mic, null),
    hw: m.hw || s.tel.hw || null, ts: now,
  };
  if (!m.fix) t.speed = 0;
  s.tel = t;
  s.silentFlag = !!m.silent;
  if (m.mode) setMode(s, m.mode, 'tel');

  const cfg = S();
  // persist (1 s in SOS/tracking, otherwise every 3 s)
  const every = s.mode === 'normal' ? 3000 : 1000;
  if (now - s.lastTelSave >= every && t.lat != null) {
    s.lastTelSave = now;
    insert(`INSERT INTO telemetry(device_id, ts, lat, lng, speed, heading, sats, hdop, fix, bat, rssi, mode, gforce)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, s.id, now, t.lat, t.lng, t.speed, t.heading, t.sats, t.hdop, t.fix, t.bat, t.rssi, s.mode, t.gforce);
  }
  if (now - s.lastDbTouch >= 10000) {
    s.lastDbTouch = now;
    run('UPDATE devices SET last_seen = ?, last_lat = COALESCE(?, last_lat), last_lng = COALESCE(?, last_lng) WHERE id = ?', now, t.lat, t.lng, s.id);
  }

  // over-speed (sustained 5 s)
  if (t.speed > cfg.speedLimit) {
    if (!s.flags.overSince) s.flags.overSince = now;
    if (!s.flags.overLogged && now - s.flags.overSince > 5000) {
      s.flags.overLogged = true;
      logEvent(s.id, 'warn', 'overspeed', `Over-speed: ${t.speed.toFixed(0)} km/h (limit ${cfg.speedLimit})`, { speed: t.speed, lat: t.lat, lng: t.lng });
    }
  } else if (t.speed < cfg.speedLimit - 5) { s.flags.overSince = 0; s.flags.overLogged = false; }

  // battery
  if (t.bat != null) {
    if (t.bat < cfg.lowBat && !s.flags.lowBatLogged) { s.flags.lowBatLogged = true; logEvent(s.id, 'warn', 'battery', `Backup battery low: ${t.bat.toFixed(0)}%`); }
    else if (t.bat > cfg.lowBat + 5) s.flags.lowBatLogged = false;
  }

  // impact from accelerometer magnitude
  if (t.gforce != null && t.gforce > cfg.impactG && now - s.flags.lastImpact > 15000) {
    s.flags.lastImpact = now;
    logEvent(s.id, 'warn', 'impact', `Possible impact / harsh event: ${t.gforce.toFixed(2)} g`, { g: t.gforce, lat: t.lat, lng: t.lng });
  }

  // risk zones
  const z = zoneAt(t.lat, t.lng);
  const zid = z ? z.id : null;
  if (zid !== s.flags.zoneId) {
    if (z) logEvent(s.id, z.risk === 'high' ? 'warn' : 'info', 'zone', `Entered ${z.risk}-risk zone: ${z.name}`, { zone: z.id });
    else if (s.flags.zoneId) {
      const old = zones.find((x) => x.id === s.flags.zoneId);
      logEvent(s.id, 'info', 'zone', `Left zone${old ? `: ${old.name}` : ''}`);
    }
    s.flags.zoneId = zid;
    pushState(s.id);
  }

  notifyViewers(s.id, { t: 'tel', tel: t, mode: s.mode, zone: z ? { id: z.id, name: z.name, risk: z.risk } : null, audio_live: now - s.audio.lastFrameAt < 2500 });
  if (s.mode === 'sos' && t.lat != null) { const oi = openIncident(s.id); if (oi) notify.liveLocation(oi.id, t.lat, t.lng); }
  broadcast({ t: 'tel', id: s.id, tel: t, mode: s.mode, zone: z ? { id: z.id, name: z.name, risk: z.risk } : null,
    audio_live: now - s.audio.lastFrameAt < 2500, last_seen: now });
}

// ---------------- Bluetooth relay through the passenger's phone ----------------
function relay(deviceId, m, by) {
  const s = getLive(deviceId);
  if (s.online) return; // hub has its own link; ignore duplicates
  const first = Date.now() - (s.relayAt || 0) > 15000;
  s.relayAt = Date.now(); s.relayBy = by; s.lastMsg = Date.now();
  if (first) logEvent(deviceId, 'warn', 'relay', `Hub offline — data now relayed over Bluetooth through ${by}'s phone`);
  if (m.sos === 'triggered' && s.mode !== 'sos') { s.mode = 'sos'; startIncident(deviceId, 'button-ble', { silent: !!m.silent, escalate: !m.silent }); }
  onTelemetry(s, m);
  if (first) pushState(deviceId);
}

// ---------------- device socket ----------------
function handleDevice(ws, req) {
  const url = new URL(req.url, 'http://x');
  const id = (url.searchParams.get('id') || '').trim();
  const key = url.searchParams.get('key') || '';
  const row = id && deviceRow(id);
  const ip = (req.socket.remoteAddress || '').replace('::ffff:', '');
  if (!row || row.api_key !== key || !row.enabled) {
    logEvent(id || null, 'warn', 'auth', `Rejected device connection${id ? ` for ${id}` : ''} from ${ip} (${!row ? 'unknown id' : !row.enabled ? 'disabled' : 'bad key'})`);
    ws.send(JSON.stringify({ t: 'error', error: 'unauthorized' }));
    return ws.close(4001, 'unauthorized');
  }
  const s = getLive(id);
  if (s.ws && s.ws !== ws) { try { s.ws.close(4000, 'replaced'); } catch {} }
  s.ws = ws; s.online = true; s.ip = ip; s.connectedAt = Date.now(); s.lastMsg = Date.now();
  logEvent(id, 'info', 'online', `${row.name} connected from ${ip}`);
  ws.send(JSON.stringify({ t: 'welcome', time: Date.now(), info: infoArgs(id), cfg: { tel_ms: 1000 } }));
  flushPending(s);
  pushState(id);

  ws.on('message', (data, isBinary) => {
    s.lastMsg = Date.now();
    if (isBinary) return onAudio(s, Buffer.from(data));
    let m; try { m = JSON.parse(String(data)); } catch { return; }
    switch (m.t) {
      case 'hello':
        s.fw = m.fw || null; s.sampleRate = num(m.sr, 8000); s.caps = m.caps || {};
        run('UPDATE devices SET fw = ? WHERE id = ?', s.fw, id);
        s.silentFlag = !!m.silent;
        if (m.mode) setMode(s, m.mode, 'button');
        if (m.boot) logEvent(id, 'info', 'boot', `Device booted (fw ${s.fw || '?'}, reason: ${m.boot})`);
        pushState(id);
        break;
      case 'tel': onTelemetry(s, m); break;
      case 'sos':
        if (m.state === 'countdown') {
          s.sosCountdown = num(m.remaining, null);
          if (m.remaining === 3 || m.remaining === 3000) logEvent(id, 'info', 'sos_hold', 'SOS button held, countdown started');
          broadcast({ t: 'countdown', id, remaining: s.sosCountdown });
        } else if (m.state === 'cancelled') {
          s.sosCountdown = null;
          logEvent(id, 'info', 'sos_hold', 'SOS button released before 3 s (no alert)');
          broadcast({ t: 'countdown', id, remaining: null });
        } else if (m.state === 'triggered') {
          s.sosCountdown = null;
          s.mode = 'sos';
          if (s.audio.writer) closeRecording(s);
          startIncident(id, m.trigger || 'button', { silent: !!m.silent, escalate: !m.silent });
        } else if (m.state === 'cleared') {
          setMode(s, m.mode || 'normal', 'device');
        }
        break;
      case 'mode': setMode(s, m.mode, 'device'); break;
      case 'evt': {
        const lvl = ['impact', 'btn_disconnected', 'gps_lost', 'error'].includes(m.kind) ? 'warn' : 'info';
        logEvent(id, lvl, m.kind || 'device', m.msg || m.kind || 'Device event', m);
        break;
      }
      case 'cmd_ack': {
        const p = s.pending.find((x) => x.id === m.id);
        s.pending = s.pending.filter((x) => x.id !== m.id);
        broadcast({ t: 'cmd_ack', device: id, id: m.id, cmd: m.cmd || (p && p.cmd), ok: m.ok !== false, msg: m.msg });
        if (m.cmd === 'reboot' || m.cmd === 'locate' || m.cmd === 'buzzer_test') logEvent(id, 'info', 'command', `Device confirmed: ${m.cmd}`);
        break;
      }
      case 'ping': ws.send(JSON.stringify({ t: 'pong', time: Date.now() })); break;
    }
  });

  const gone = (why) => {
    if (s.ws !== ws) return;
    s.ws = null; s.online = false;
    if (s.audio.writer) closeRecording(s);
    const inc = openIncident(id);
    logEvent(id, inc ? 'critical' : 'warn', 'offline', `${row.name} disconnected${why ? ` (${why})` : ''}${inc ? ' during active SOS' : ''}`);
    pushState(id);
  };
  ws.on('close', () => gone());
  ws.on('error', () => gone('error'));
}

// ---------------- watchdog ----------------
setInterval(() => {
  const now = Date.now();
  const { offlineMs } = S();
  for (const s of live.values()) {
    if (s.online && now - s.lastMsg > offlineMs) {
      try { s.ws && s.ws.terminate(); } catch {}
      // 'close' handler logs the offline event
    }
    if (s.audio.writer && now - s.audio.lastFrameAt > 4000) closeRecording(s);
    if (s.online && now - s.audio.lastFrameAt > 2500 && now - s.audio.lastFrameAt < 3600) pushState(s.id);
  }
}, 1000);

// telemetry retention, once an hour
setInterval(() => {
  const days = num(settings.telemetry_keep_days, 30);
  run('DELETE FROM telemetry WHERE ts < ?', Date.now() - days * 86400000);
}, 3600 * 1000);

function shutdown() { for (const s of live.values()) if (s.audio.writer) closeRecording(s); }

reloadZones();

module.exports = {
  hooks, relay, addViewer, setViewerDevice, viewerState, viewerIncident, notifyViewers, incidentChanged, openIncident, zoneAt,
  handleDevice, addBrowser, broadcast, publicState, allStates, pushState, sendCommand, infoArgs,
  acknowledgeIncident, updateIncidentStatus, startIncident, logEvent, reloadZones, reloadSettings,
  getLive, shutdown, browsers,
};
