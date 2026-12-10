const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, get, all, insert, REC_DIR, getSettings, setSetting, hashPassword, verifyPassword } = require('./db');
const { COOKIE, TTL_MS, createSession, requireAuth, requireRole, audit } = require('./auth');
const hub = require('./hub');
const notify = require('./notify');
const QRCode = require('qrcode');
const riderMod = () => require('./rider');

const r = express.Router();
const op = requireRole('operator');
const admin = requireRole('admin');
const str = (v, max = 300) => (v == null ? null : String(v).trim().slice(0, max) || null);
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

// ---------------- auth ----------------
const attempts = new Map();
r.post('/login', (req, res) => {
  const ip = req.ip;
  const a = attempts.get(ip) || { n: 0, until: 0 };
  if (a.until > Date.now()) return bad(res, 'Too many attempts. Try again in a minute.', 429);
  const { username, password } = req.body || {};
  const u = get('SELECT * FROM users WHERE username = ?', String(username || '').trim().toLowerCase());
  if (!u || !u.active || !verifyPassword(String(password || ''), u.pass_hash)) {
    a.n += 1; if (a.n >= 5) { a.until = Date.now() + 60000; a.n = 0; }
    attempts.set(ip, a);
    audit({ user: { username: String(username || '?') }, ip }, 'login_failed', null, null);
    return bad(res, 'Wrong username or password', 401);
  }
  attempts.delete(ip);
  const token = createSession(u.id);
  run('UPDATE users SET last_login = ? WHERE id = ?', Date.now(), u.id);
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${TTL_MS / 1000}`);
  req.user = u; audit(req, 'login');
  res.json({ user: { id: u.id, username: u.username, name: u.name, role: u.role } });
});

r.use(requireAuth);

r.post('/logout', (req, res) => {
  const tok = (req.headers.cookie || '').match(new RegExp(`${COOKIE}=([a-f0-9]+)`));
  if (tok) run('DELETE FROM sessions WHERE token = ?', tok[1]);
  audit(req, 'logout');
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
  res.json({ ok: true });
});
r.get('/me', (req, res) => res.json({ user: req.user }));
r.post('/me/password', (req, res) => {
  const { current, next } = req.body || {};
  const u = get('SELECT * FROM users WHERE id = ?', req.user.id);
  if (!verifyPassword(String(current || ''), u.pass_hash)) return bad(res, 'Current password is wrong');
  if (String(next || '').length < 6) return bad(res, 'New password must be at least 6 characters');
  run('UPDATE users SET pass_hash = ? WHERE id = ?', hashPassword(String(next)), u.id);
  audit(req, 'password_changed', u.username);
  res.json({ ok: true });
});

// ---------------- server info ----------------
r.get('/server-info', (req, res) => {
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of list || []) if (n.family === 'IPv4' && !n.internal) ips.push(n.address);
  }
  const port = req.socket.localPort;
  res.json({ ips, port, device_path: '/ws/device', hostname: os.hostname(), uptime_s: Math.round(process.uptime()), node: process.version });
});

// ---------------- stats ----------------
r.get('/stats', (req, res) => {
  const day = new Date(); day.setHours(0, 0, 0, 0);
  const t0 = day.getTime();
  const states = hub.allStates();
  const acks = all('SELECT triggered_at, acknowledged_at FROM incidents WHERE acknowledged_at IS NOT NULL ORDER BY id DESC LIMIT 50');
  const avgAck = acks.length ? acks.reduce((s, x) => s + (x.acknowledged_at - x.triggered_at), 0) / acks.length / 1000 : null;
  res.json({
    devices_total: states.length,
    devices_online: states.filter((s) => s.online).length,
    sos_active: states.filter((s) => s.mode === 'sos').length,
    tracking: states.filter((s) => s.mode === 'tracking').length,
    incidents_open: get("SELECT COUNT(*) n FROM incidents WHERE status IN ('active','acknowledged','investigating')").n,
    incidents_today: get('SELECT COUNT(*) n FROM incidents WHERE triggered_at >= ?', t0).n,
    incidents_total: get('SELECT COUNT(*) n FROM incidents').n,
    drivers_active: get("SELECT COUNT(*) n FROM drivers WHERE status = 'active'").n,
    recordings: get('SELECT COUNT(*) n FROM recordings').n,
    warnings_today: get("SELECT COUNT(*) n FROM events WHERE ts >= ? AND level IN ('warn','critical')", t0).n,
    avg_ack_s: avgAck,
    riders_on_board: get('SELECT COUNT(*) n FROM rides WHERE ended_at IS NULL').n,
    police_new: get("SELECT COUNT(*) n FROM police_requests WHERE status = 'new'").n,
  });
});

// ---------------- devices ----------------
r.get('/devices', (req, res) => res.json(hub.allStates()));
r.get('/devices/:id', (req, res) => {
  const row = get('SELECT * FROM devices WHERE id = ?', req.params.id);
  if (!row) return bad(res, 'Not found', 404);
  if (req.user.role !== 'admin') delete row.api_key;
  res.json({ ...row, live: hub.publicState(row.id) });
});
r.post('/devices', admin, (req, res) => {
  const b = req.body || {};
  const id = str(b.id, 32);
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return bad(res, 'Device ID may use letters, numbers, - and _ only');
  if (get('SELECT id FROM devices WHERE id = ?', id)) return bad(res, 'A device with this ID already exists');
  const key = crypto.randomBytes(12).toString('hex');
  run('INSERT INTO devices(id, name, api_key, vehicle_reg, driver_id, notes, created_at) VALUES (?,?,?,?,?,?,?)',
    id, str(b.name, 60) || id, key, str(b.vehicle_reg, 30), b.driver_id || null, str(b.notes, 500), Date.now());
  audit(req, 'device_created', id);
  hub.pushState(id);
  res.json(get('SELECT * FROM devices WHERE id = ?', id));
});
r.put('/devices/:id', op, (req, res) => {
  const row = get('SELECT * FROM devices WHERE id = ?', req.params.id);
  if (!row) return bad(res, 'Not found', 404);
  const b = req.body || {};
  if (b.driver_id) {
    const other = get('SELECT id FROM devices WHERE driver_id = ? AND id != ?', b.driver_id, row.id);
    if (other) run('UPDATE devices SET driver_id = NULL WHERE id = ?', other.id);
  }
  run('UPDATE devices SET name = ?, vehicle_reg = ?, driver_id = ?, notes = ?, enabled = ? WHERE id = ?',
    str(b.name, 60) || row.name, str(b.vehicle_reg, 30), b.driver_id || null, str(b.notes, 500),
    b.enabled === undefined ? row.enabled : (b.enabled ? 1 : 0), row.id);
  audit(req, 'device_updated', row.id, { driver_id: b.driver_id || null, vehicle_reg: b.vehicle_reg });
  hub.sendCommand(row.id, 'set_info', hub.infoArgs(row.id), req.user.username);
  hub.pushState(row.id);
  res.json(get('SELECT * FROM devices WHERE id = ?', row.id));
});
r.post('/devices/:id/rotate-key', admin, (req, res) => {
  const row = get('SELECT * FROM devices WHERE id = ?', req.params.id);
  if (!row) return bad(res, 'Not found', 404);
  const key = crypto.randomBytes(12).toString('hex');
  run('UPDATE devices SET api_key = ? WHERE id = ?', key, row.id);
  audit(req, 'device_key_rotated', row.id);
  res.json({ api_key: key });
});
r.delete('/devices/:id', admin, (req, res) => {
  run('DELETE FROM devices WHERE id = ?', req.params.id);
  audit(req, 'device_deleted', req.params.id);
  hub.broadcast({ t: 'device_removed', id: req.params.id });
  res.json({ ok: true });
});
const COMMANDS = ['track_start', 'track_stop', 'locate', 'buzzer_test', 'reboot', 'ack_sos', 'ble_pair'];
r.post('/devices/:id/command', op, (req, res) => {
  const row = get('SELECT * FROM devices WHERE id = ?', req.params.id);
  if (!row) return bad(res, 'Not found', 404);
  const cmd = String((req.body || {}).cmd || '');
  if (!COMMANDS.includes(cmd)) return bad(res, 'Unknown command');
  const s = hub.getLive(row.id);
  if (cmd === 'track_start') {
    if (s.mode === 'sos') return bad(res, 'Device is in SOS mode; audio is already streaming');
    s.trackingBy = req.user.username;
  }
  if (cmd === 'track_stop') s.trackingBy = null;
  const result = hub.sendCommand(row.id, cmd, {}, req.user.username);
  audit(req, `command_${cmd}`, row.id, result.delivered ? 'delivered' : 'queued (device offline)');
  hub.logEvent(row.id, 'info', 'command', `${req.user.name} sent "${cmd.replace('_', ' ')}"${result.delivered ? '' : ' (queued, device offline)'}`);
  hub.pushState(row.id);
  res.json(result);
});

// ---------------- drivers ----------------
const DRIVER_FIELDS = ['name', 'phone', 'email', 'license_no', 'license_expiry', 'badge_no', 'vehicle_reg', 'vehicle_type',
  'address', 'emergency_name', 'emergency_phone', 'status', 'notes'];
function driverFrom(b) {
  const o = {};
  for (const f of DRIVER_FIELDS) o[f] = str(b[f], f === 'notes' || f === 'address' ? 1000 : 120);
  if (!['active', 'suspended', 'inactive'].includes(o.status)) o.status = 'active';
  if (b.photo !== undefined) {
    const p = b.photo ? String(b.photo) : null;
    if (p && (!p.startsWith('data:image/') || p.length > 400000)) throw new Error('Photo must be an image under ~300 KB');
    o.photo = p;
  }
  return o;
}
r.get('/drivers', (req, res) => {
  res.json(all(`SELECT d.*, (SELECT id FROM devices WHERE driver_id = d.id LIMIT 1) AS device_id,
    (SELECT COUNT(*) FROM incidents WHERE driver_id = d.id) AS incidents FROM drivers d ORDER BY d.name`));
});
r.get('/drivers/:id', (req, res) => {
  const d = get('SELECT * FROM drivers WHERE id = ?', req.params.id);
  if (!d) return bad(res, 'Not found', 404);
  d.device = get('SELECT id, name FROM devices WHERE driver_id = ?', d.id) || null;
  d.incident_list = all('SELECT id, status, triggered_at, device_id FROM incidents WHERE driver_id = ? ORDER BY id DESC LIMIT 20', d.id);
  res.json(d);
});
r.post('/drivers', op, (req, res) => {
  let o; try { o = driverFrom(req.body || {}); } catch (e) { return bad(res, e.message); }
  if (!o.name) return bad(res, 'Driver name is required');
  const now = Date.now();
  const id = insert(`INSERT INTO drivers(${DRIVER_FIELDS.join(',')}, photo, created_at, updated_at) VALUES (${DRIVER_FIELDS.map(() => '?').join(',')},?,?,?)`,
    ...DRIVER_FIELDS.map((f) => o[f]), o.photo || null, now, now);
  const devId = (req.body || {}).device_id;
  if (devId) assignDriver(devId, id, req);
  audit(req, 'driver_created', `${o.name} (#${id})`);
  res.json(get('SELECT * FROM drivers WHERE id = ?', id));
});
function assignDriver(deviceId, driverId, req) {
  run('UPDATE devices SET driver_id = NULL WHERE driver_id = ?', driverId);
  if (deviceId) {
    run('UPDATE devices SET driver_id = ? WHERE id = ?', driverId, deviceId);
    const d = get('SELECT vehicle_reg FROM drivers WHERE id = ?', driverId);
    if (d && d.vehicle_reg) run('UPDATE devices SET vehicle_reg = ? WHERE id = ?', d.vehicle_reg, deviceId);
    hub.sendCommand(deviceId, 'set_info', hub.infoArgs(deviceId), req.user.username);
    audit(req, 'driver_assigned', deviceId, { driver_id: driverId });
  }
  for (const x of all('SELECT id FROM devices')) hub.pushState(x.id);
}
r.put('/drivers/:id', op, (req, res) => {
  const d = get('SELECT * FROM drivers WHERE id = ?', req.params.id);
  if (!d) return bad(res, 'Not found', 404);
  let o; try { o = driverFrom({ ...d, ...(req.body || {}) }); } catch (e) { return bad(res, e.message); }
  if (!o.name) return bad(res, 'Driver name is required');
  run(`UPDATE drivers SET ${DRIVER_FIELDS.map((f) => `${f} = ?`).join(', ')}, photo = ?, updated_at = ? WHERE id = ?`,
    ...DRIVER_FIELDS.map((f) => o[f]), o.photo === undefined ? d.photo : o.photo, Date.now(), d.id);
  if ((req.body || {}).device_id !== undefined) {
    const cur = get('SELECT id FROM devices WHERE driver_id = ?', d.id);
    const want = req.body.device_id || null;
    if ((cur ? cur.id : null) !== want) assignDriver(want, d.id, req);
  }
  const dev = get('SELECT id FROM devices WHERE driver_id = ?', d.id);
  if (dev) { hub.sendCommand(dev.id, 'set_info', hub.infoArgs(dev.id), req.user.username); hub.pushState(dev.id); }
  audit(req, 'driver_updated', `${o.name} (#${d.id})`);
  res.json(get('SELECT * FROM drivers WHERE id = ?', d.id));
});
r.delete('/drivers/:id', admin, (req, res) => {
  const d = get('SELECT * FROM drivers WHERE id = ?', req.params.id);
  if (!d) return bad(res, 'Not found', 404);
  const dev = get('SELECT id FROM devices WHERE driver_id = ?', d.id);
  run('DELETE FROM drivers WHERE id = ?', d.id);
  if (dev) { hub.sendCommand(dev.id, 'set_info', hub.infoArgs(dev.id), req.user.username); hub.pushState(dev.id); }
  audit(req, 'driver_deleted', `${d.name} (#${d.id})`);
  res.json({ ok: true });
});

// ---------------- incidents ----------------
r.get('/incidents', (req, res) => {
  const q = req.query; const where = []; const p = [];
  if (q.status === 'open') where.push("status IN ('active','acknowledged','investigating')");
  else if (q.status) { where.push('status = ?'); p.push(q.status); }
  if (q.device) { where.push('device_id = ?'); p.push(q.device); }
  if (q.from) { where.push('triggered_at >= ?'); p.push(Number(q.from)); }
  if (q.to) { where.push('triggered_at <= ?'); p.push(Number(q.to)); }
  const lim = Math.min(Number(q.limit) || 200, 1000);
  res.json(all(`SELECT i.*, (SELECT COUNT(*) FROM recordings WHERE incident_id = i.id) AS recordings
    FROM incidents i ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${lim}`, ...p));
});
r.get('/incidents/:id', (req, res) => {
  const inc = get('SELECT * FROM incidents WHERE id = ?', req.params.id);
  if (!inc) return bad(res, 'Not found', 404);
  const end = inc.resolved_at || inc.device_cleared_at || Date.now();
  inc.notes = all('SELECT * FROM incident_notes WHERE incident_id = ? ORDER BY id', inc.id);
  inc.recordings = all('SELECT * FROM recordings WHERE incident_id = ? ORDER BY id', inc.id);
  inc.events = all('SELECT * FROM events WHERE device_id = ? AND ts BETWEEN ? AND ? ORDER BY ts', inc.device_id, inc.triggered_at - 120000, end + 60000);
  inc.track = all('SELECT ts, lat, lng, speed, mode FROM telemetry WHERE device_id = ? AND ts BETWEEN ? AND ? ORDER BY ts',
    inc.device_id, inc.triggered_at - 300000, end + 60000);
  inc.driver = inc.driver_id ? get('SELECT * FROM drivers WHERE id = ?', inc.driver_id) : null;
  inc.device = get('SELECT id, name, vehicle_reg FROM devices WHERE id = ?', inc.device_id);
  inc.rider = inc.rider_id ? get('SELECT id, name, phone, blood_group, medical_notes FROM riders WHERE id = ?', inc.rider_id) : null;
  inc.contacts = inc.rider_id ? all('SELECT name, phone, relation, push_sub IS NOT NULL AS push, telegram_chat_id IS NOT NULL AS telegram FROM rider_contacts WHERE rider_id = ?', inc.rider_id) : [];
  inc.notifications = all('SELECT * FROM notifications WHERE incident_id = ? ORDER BY id', inc.id);
  const base = riderMod().baseUrl(req);
  inc.police_requests = all('SELECT * FROM police_requests WHERE incident_id = ? ORDER BY id', inc.id).map((x) => ({ ...x, police_url: x.police_token ? `${base}/p/${x.police_token}` : null }));
  inc.links = all("SELECT token, kind, views, last_view, expires_at FROM share_links WHERE incident_id = ? OR (ride_id = ? AND kind = 'ride') ORDER BY created_at", inc.id, inc.ride_id || -1)
    .map((l) => ({ ...l, url: `${base}/${l.kind === 'police' ? 'p' : 't'}/${l.token}` }));
  res.json(inc);
});
r.post('/incidents/:id/ack', op, (req, res) => {
  const out = hub.acknowledgeIncident(Number(req.params.id), req.user.username);
  if (!out) return bad(res, 'Not found', 404);
  audit(req, 'sos_acknowledged', `incident #${req.params.id}`, out.command.delivered ? 'device notified' : 'queued (device offline)');
  res.json(out);
});
r.post('/incidents/:id/status', op, (req, res) => {
  const { status, outcome } = req.body || {};
  if (!['investigating', 'resolved', 'false_alarm', 'acknowledged'].includes(status)) return bad(res, 'Bad status');
  const inc = get('SELECT * FROM incidents WHERE id = ?', req.params.id);
  if (!inc) return bad(res, 'Not found', 404);
  if ((status === 'resolved' || status === 'false_alarm') && !inc.acknowledged_at) {
    hub.acknowledgeIncident(inc.id, req.user.username);
  }
  const out = hub.updateIncidentStatus(inc.id, status, req.user.username, str(outcome, 1000));
  audit(req, `incident_${status}`, `incident #${inc.id}`, outcome || null);
  res.json(out);
});
r.post('/incidents/:id/notes', op, (req, res) => {
  const text = str((req.body || {}).text, 2000);
  if (!text) return bad(res, 'Note is empty');
  const inc = get('SELECT id FROM incidents WHERE id = ?', req.params.id);
  if (!inc) return bad(res, 'Not found', 404);
  insert('INSERT INTO incident_notes(incident_id, author, text, created_at) VALUES (?,?,?,?)', inc.id, req.user.name, text, Date.now());
  audit(req, 'incident_note', `incident #${inc.id}`);
  hub.broadcast({ t: 'incident_note', incident_id: inc.id });
  res.json(all('SELECT * FROM incident_notes WHERE incident_id = ? ORDER BY id', inc.id));
});

// ---------------- recordings ----------------
r.get('/recordings', (req, res) => {
  const q = req.query; const where = []; const p = [];
  if (q.device) { where.push('r.device_id = ?'); p.push(q.device); }
  if (q.kind) { where.push('r.kind = ?'); p.push(q.kind); }
  if (q.incident) { where.push('r.incident_id = ?'); p.push(Number(q.incident)); }
  res.json(all(`SELECT r.*, d.name AS device_name FROM recordings r LEFT JOIN devices d ON d.id = r.device_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.id DESC LIMIT 500`, ...p));
});
r.get('/recordings/:id/file', (req, res) => {
  const rec = get('SELECT * FROM recordings WHERE id = ?', req.params.id);
  if (!rec) return bad(res, 'Not found', 404);
  const f = path.join(REC_DIR, path.basename(rec.file));
  if (!fs.existsSync(f)) return bad(res, 'File missing', 404);
  if (req.query.download) { audit(req, 'recording_downloaded', `recording #${rec.id}`); res.download(f, rec.file); }
  else res.sendFile(f);
});
r.delete('/recordings/:id', admin, (req, res) => {
  const rec = get('SELECT * FROM recordings WHERE id = ?', req.params.id);
  if (!rec) return bad(res, 'Not found', 404);
  if (rec.kind === 'sos') return bad(res, 'SOS recordings are evidence and cannot be deleted from the panel', 403);
  try { fs.unlinkSync(path.join(REC_DIR, path.basename(rec.file))); } catch {}
  run('DELETE FROM recordings WHERE id = ?', rec.id);
  audit(req, 'recording_deleted', `recording #${rec.id}`, rec.file);
  res.json({ ok: true });
});

// ---------------- telemetry / history ----------------
r.get('/telemetry', (req, res) => {
  const { device } = req.query;
  const from = Number(req.query.from) || Date.now() - 3600000;
  const to = Number(req.query.to) || Date.now();
  if (!device) return bad(res, 'device required');
  let rows = all('SELECT ts, lat, lng, speed, heading, sats, bat, mode, gforce FROM telemetry WHERE device_id = ? AND ts BETWEEN ? AND ? ORDER BY ts', device, from, to);
  if (rows.length > 6000) { const step = Math.ceil(rows.length / 6000); rows = rows.filter((_, i) => i % step === 0); }
  res.json(rows);
});

// ---------------- events & audit ----------------
r.get('/events', (req, res) => {
  const q = req.query; const where = []; const p = [];
  if (q.device) { where.push('device_id = ?'); p.push(q.device); }
  if (q.level) { where.push(`level IN (${String(q.level).split(',').map(() => '?').join(',')})`); p.push(...String(q.level).split(',')); }
  if (q.kind) { where.push('kind = ?'); p.push(q.kind); }
  if (q.from) { where.push('ts >= ?'); p.push(Number(q.from)); }
  if (q.to) { where.push('ts <= ?'); p.push(Number(q.to)); }
  if (q.q) { where.push('message LIKE ?'); p.push(`%${q.q}%`); }
  const lim = Math.min(Number(q.limit) || 300, 5000);
  res.json(all(`SELECT * FROM events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ts DESC LIMIT ${lim}`, ...p));
});
r.get('/audit', admin, (req, res) => {
  const q = req.query; const where = []; const p = [];
  if (q.q) { where.push('(action LIKE ? OR target LIKE ? OR username LIKE ?)'); p.push(`%${q.q}%`, `%${q.q}%`, `%${q.q}%`); }
  if (q.from) { where.push('ts >= ?'); p.push(Number(q.from)); }
  if (q.to) { where.push('ts <= ?'); p.push(Number(q.to)); }
  const lim = Math.min(Number(q.limit) || 300, 5000);
  res.json(all(`SELECT * FROM audit ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ts DESC LIMIT ${lim}`, ...p));
});

// ---------------- zones ----------------
r.get('/zones', (req, res) => res.json(all('SELECT * FROM zones ORDER BY risk DESC, name')));
function zoneFrom(b) {
  const z = { name: str(b.name, 80), risk: ['low', 'moderate', 'high'].includes(b.risk) ? b.risk : 'moderate',
    lat: Number(b.lat), lng: Number(b.lng), radius_m: Math.max(30, Math.min(20000, Number(b.radius_m) || 300)),
    notes: str(b.notes, 500), active: b.active === false || b.active === 0 ? 0 : 1 };
  if (!z.name || !Number.isFinite(z.lat) || !Number.isFinite(z.lng)) throw new Error('Name and a map position are required');
  return z;
}
r.post('/zones', op, (req, res) => {
  let z; try { z = zoneFrom(req.body || {}); } catch (e) { return bad(res, e.message); }
  const id = insert('INSERT INTO zones(name, risk, lat, lng, radius_m, notes, active, created_at) VALUES (?,?,?,?,?,?,?,?)',
    z.name, z.risk, z.lat, z.lng, z.radius_m, z.notes, z.active, Date.now());
  audit(req, 'zone_created', z.name); hub.reloadZones();
  res.json(get('SELECT * FROM zones WHERE id = ?', id));
});
r.put('/zones/:id', op, (req, res) => {
  let z; try { z = zoneFrom(req.body || {}); } catch (e) { return bad(res, e.message); }
  run('UPDATE zones SET name = ?, risk = ?, lat = ?, lng = ?, radius_m = ?, notes = ?, active = ? WHERE id = ?',
    z.name, z.risk, z.lat, z.lng, z.radius_m, z.notes, z.active, req.params.id);
  audit(req, 'zone_updated', z.name); hub.reloadZones();
  res.json(get('SELECT * FROM zones WHERE id = ?', req.params.id));
});
r.delete('/zones/:id', op, (req, res) => {
  const z = get('SELECT * FROM zones WHERE id = ?', req.params.id);
  run('DELETE FROM zones WHERE id = ?', req.params.id);
  audit(req, 'zone_deleted', z ? z.name : req.params.id); hub.reloadZones();
  res.json({ ok: true });
});

// ---------------- users ----------------
r.get('/users', admin, (req, res) => res.json(all('SELECT id, username, name, role, active, created_at, last_login FROM users ORDER BY id')));
r.post('/users', admin, (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) return bad(res, 'Username: 3–32 letters, numbers, . _ -');
  if (String(b.password || '').length < 6) return bad(res, 'Password must be at least 6 characters');
  if (get('SELECT id FROM users WHERE username = ?', username)) return bad(res, 'Username already taken');
  const role = ['admin', 'operator', 'viewer'].includes(b.role) ? b.role : 'operator';
  const id = insert('INSERT INTO users(username, name, role, pass_hash, created_at) VALUES (?,?,?,?,?)',
    username, str(b.name, 60) || username, role, hashPassword(String(b.password)), Date.now());
  audit(req, 'user_created', username, { role });
  res.json({ id });
});
r.put('/users/:id', admin, (req, res) => {
  const u = get('SELECT * FROM users WHERE id = ?', req.params.id);
  if (!u) return bad(res, 'Not found', 404);
  const b = req.body || {};
  const role = ['admin', 'operator', 'viewer'].includes(b.role) ? b.role : u.role;
  const active = b.active === undefined ? u.active : (b.active ? 1 : 0);
  if (u.id === req.user.id && (role !== 'admin' || !active)) return bad(res, 'You cannot demote or disable yourself');
  run('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?', str(b.name, 60) || u.name, role, active, u.id);
  if (b.password) {
    if (String(b.password).length < 6) return bad(res, 'Password must be at least 6 characters');
    run('UPDATE users SET pass_hash = ? WHERE id = ?', hashPassword(String(b.password)), u.id);
    run('DELETE FROM sessions WHERE user_id = ?', u.id);
  }
  if (!active) run('DELETE FROM sessions WHERE user_id = ?', u.id);
  audit(req, 'user_updated', u.username, { role, active: !!active, password_reset: !!b.password });
  res.json({ ok: true });
});
r.delete('/users/:id', admin, (req, res) => {
  const u = get('SELECT * FROM users WHERE id = ?', req.params.id);
  if (!u) return bad(res, 'Not found', 404);
  if (u.id === req.user.id) return bad(res, 'You cannot delete yourself');
  run('DELETE FROM users WHERE id = ?', u.id);
  audit(req, 'user_deleted', u.username);
  res.json({ ok: true });
});

// ---------------- passengers ----------------
r.get('/riders', (req, res) => {
  res.json(all(`SELECT p.id, p.name, p.phone, p.blood_group, p.created_at, p.last_seen,
    (SELECT COUNT(*) FROM rider_contacts c WHERE c.rider_id = p.id) AS contacts,
    (SELECT COUNT(*) FROM rider_contacts c WHERE c.rider_id = p.id AND (c.push_sub IS NOT NULL OR c.telegram_chat_id IS NOT NULL)) AS joined,
    (SELECT device_id FROM rides r WHERE r.rider_id = p.id AND r.ended_at IS NULL LIMIT 1) AS on_device,
    (SELECT COUNT(*) FROM rides r WHERE r.rider_id = p.id) AS rides,
    (SELECT COUNT(*) FROM incidents i WHERE i.rider_id = p.id) AS sos
    FROM riders p ORDER BY p.last_seen DESC`));
});
r.get('/riders/:id', (req, res) => {
  const p = get('SELECT id, name, phone, blood_group, medical_notes, created_at, last_seen FROM riders WHERE id = ?', req.params.id);
  if (!p) return bad(res, 'Not found', 404);
  p.contacts = all('SELECT id, name, phone, relation, push_sub IS NOT NULL AS push, telegram_chat_id IS NOT NULL AS telegram FROM rider_contacts WHERE rider_id = ?', p.id);
  p.rides = all('SELECT * FROM rides WHERE rider_id = ? ORDER BY id DESC LIMIT 30', p.id);
  audit(req, 'passenger_viewed', `${p.name} (#${p.id})`);
  res.json(p);
});

// ---------------- police desk (DEMO: nothing is sent to 112) ----------------
r.get('/police-requests', (req, res) => {
  const where = req.query.status === 'open' ? "WHERE pr.status IN ('new','forwarded')" : '';
  const base = riderMod().baseUrl(req);
  res.json(all(`SELECT pr.*, i.rider_name, i.rider_phone, i.vehicle_reg, i.driver_name, i.silent, i.status AS incident_status
    FROM police_requests pr LEFT JOIN incidents i ON i.id = pr.incident_id ${where} ORDER BY pr.id DESC LIMIT 200`)
    .map((x) => ({ ...x, police_url: x.police_token ? `${base}/p/${x.police_token}` : null })));
});
r.post('/police-requests/:id', op, (req, res) => {
  const st = (req.body || {}).status;
  if (!['new', 'forwarded', 'closed'].includes(st)) return bad(res, 'Bad status');
  const pr = get('SELECT * FROM police_requests WHERE id = ?', req.params.id);
  if (!pr) return bad(res, 'Not found', 404);
  run('UPDATE police_requests SET status = ?, handled_by = ?, handled_at = ? WHERE id = ?', st, req.user.username, Date.now(), pr.id);
  if (pr.incident_id) insert('INSERT INTO incident_notes(incident_id, author, text, created_at) VALUES (?,?,?,?)', pr.incident_id, req.user.name,
    st === 'forwarded' ? 'Police request marked as forwarded to the police control room (DEMO — no real 112 hand-off).' : `Police request ${st}.`, Date.now());
  audit(req, `police_request_${st}`, `request #${pr.id}`);
  hub.broadcast({ t: 'police', id: pr.id, incident_id: pr.incident_id });
  hub.broadcast({ t: 'incident_note', incident_id: pr.incident_id });
  res.json({ ok: true });
});
r.post('/incidents/:id/share', op, (req, res) => {
  const inc = get('SELECT * FROM incidents WHERE id = ?', req.params.id);
  if (!inc) return bad(res, 'Not found', 404);
  const l = riderMod().linkFor({ kind: 'incident', deviceId: inc.device_id, incidentId: inc.id, rideId: inc.ride_id, riderId: inc.rider_id });
  audit(req, 'tracking_link_created', `incident #${inc.id}`);
  res.json({ url: `${riderMod().baseUrl(req)}/t/${l.token}`, expires_at: l.expires_at });
});
r.post('/incidents/:id/alert-circle', op, async (req, res) => {
  const inc = get('SELECT * FROM incidents WHERE id = ?', req.params.id);
  if (!inc || !inc.rider_id) return bad(res, 'No passenger on this incident');
  const out = await riderMod().alertCircle(inc, riderMod().baseUrl(req));
  audit(req, 'circle_realerted', `incident #${inc.id}`);
  res.json(out);
});
r.get('/devices/:id/qr.svg', async (req, res) => {
  const d = get('SELECT id FROM devices WHERE id = ?', req.params.id);
  if (!d) return bad(res, 'Not found', 404);
  const base = riderMod().baseUrl(req);
  const svg = await QRCode.toString(`${base}/app/#/board/${d.id}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
  res.type('image/svg+xml').send(svg);
});

// ---------------- settings ----------------
function safeSettings() {
  const s = { ...getSettings() };
  delete s.vapid_private;
  s.telegram_bot_token = s.telegram_bot_token ? '••••••' + s.telegram_bot_token.slice(-4) : '';
  s.telegram_bot = notify.tg.username || '';
  return s;
}
r.get('/settings', (req, res) => res.json(safeSettings()));
r.put('/settings', admin, (req, res) => {
  const allowed = ['org_name', 'speed_limit_kmh', 'offline_timeout_s', 'low_battery_pct', 'impact_g', 'telemetry_keep_days',
    'map_lat', 'map_lng', 'map_zoom', 'siren_enabled', 'auto_listen_sos', 'public_url', 'share_hours', 'telegram_bot_token', 'carto_key'];
  const changed = {};
  for (const k of allowed) {
    if (!req.body || req.body[k] === undefined) continue;
    if (k === 'telegram_bot_token' && String(req.body[k]).startsWith('••')) continue; // unchanged mask
    setSetting(k, String(req.body[k]).trim()); changed[k] = k === 'telegram_bot_token' ? '(updated)' : req.body[k];
  }
  hub.reloadSettings();
  audit(req, 'settings_updated', null, changed);
  hub.broadcast({ t: 'settings' });
  notify.telegramConfigure().then(() => res.json(safeSettings()));
});

module.exports = r;
