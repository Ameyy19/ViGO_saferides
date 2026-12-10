// Passenger app API, safety-circle invites, family tracking portal and the (demo) police desk.
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { run, get, all, insert, getSettings, hashPassword, verifyPassword, REC_DIR } = require('./db');
const { parseCookies } = require('./auth');
const hub = require('./hub');
const notify = require('./notify');

const RCOOKIE = 'vigo_rider';
const RTTL = 90 * 86400000;
const tok = (n = 18) => crypto.randomBytes(n).toString('base64url');
const str = (v, max = 200) => (v == null ? null : String(v).trim().slice(0, max) || null);
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const normPhone = (p) => { const d = String(p || '').replace(/[^\d+]/g, ''); return d.length >= 10 ? d : null; };

// ---------------- public base URL (for links sent to family) ----------------
let knownPublic = '';
function isPublicHost(h) { return h && !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/.test(h); }
function rememberOrigin(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  const proto = (req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')).split(',')[0];
  if (isPublicHost(host.split(':')[0])) knownPublic = `${proto}://${host}`;
  return `${proto}://${host}`;
}
function baseUrl(req) {
  const s = getSettings();
  if (s.public_url) return s.public_url.replace(/\/$/, '');
  const here = req ? rememberOrigin(req) : '';
  return knownPublic || here || `http://localhost:${process.env.PORT || 8080}`;
}

// ---------------- rider auth ----------------
function riderFromReq(req) {
  const t = parseCookies(req.headers.cookie)[RCOOKIE] || (req.headers.authorization || '').replace(/^Bearer\s+/, '');
  if (!t) return null;
  const r = get(`SELECT r.* FROM rider_sessions s JOIN riders r ON r.id = s.rider_id WHERE s.token = ? AND s.expires_at > ?`, t, Date.now());
  return r || null;
}
function needRider(req, res, next) {
  const r = riderFromReq(req);
  if (!r) return bad(res, 'Please sign in', 401);
  req.rider = r;
  rememberOrigin(req);
  run('UPDATE riders SET last_seen = ? WHERE id = ?', Date.now(), r.id);
  next();
}
const publicRider = (r) => ({ id: r.id, name: r.name, phone: r.phone, blood_group: r.blood_group, medical_notes: r.medical_notes, created_at: r.created_at });
const currentRide = (riderId) => get('SELECT * FROM rides WHERE rider_id = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1', riderId);

// ---------------- links ----------------
function linkFor({ kind, deviceId, rideId = null, incidentId = null, riderId = null, policeId = null, hours }) {
  const ex = get(`SELECT * FROM share_links WHERE kind = ? AND device_id = ? AND IFNULL(ride_id,0) = IFNULL(?,0) AND IFNULL(incident_id,0) = IFNULL(?,0)
    AND IFNULL(police_request_id,0) = IFNULL(?,0) AND revoked = 0 AND expires_at > ? ORDER BY created_at DESC LIMIT 1`,
  kind, deviceId, rideId, incidentId, policeId, Date.now());
  if (ex) return ex;
  const token = tok(15);
  const h = Number(hours || getSettings().share_hours || 24);
  run(`INSERT INTO share_links(token, kind, device_id, ride_id, incident_id, rider_id, police_request_id, created_at, expires_at)
    VALUES (?,?,?,?,?,?,?,?,?)`, token, kind, deviceId, rideId, incidentId, riderId, policeId, Date.now(), Date.now() + h * 3600000);
  return get('SELECT * FROM share_links WHERE token = ?', token);
}
function validLink(token) {
  const l = get('SELECT * FROM share_links WHERE token = ? AND revoked = 0', token);
  if (!l) return null;
  if (l.expires_at > Date.now()) return l;
  // links stay alive while their SOS is still open
  if (l.incident_id) { const i = get('SELECT status FROM incidents WHERE id = ?', l.incident_id); if (i && !['resolved', 'false_alarm'].includes(i.status)) return l; }
  return null;
}
// which incident a link is currently showing (an SOS raised during a shared trip upgrades the trip link)
function linkIncident(l) {
  if (l.incident_id) return get('SELECT * FROM incidents WHERE id = ?', l.incident_id);
  if (l.ride_id) return get('SELECT * FROM incidents WHERE ride_id = ? ORDER BY id DESC LIMIT 1', l.ride_id);
  return null;
}
const incidentOpen = (i) => i && !['resolved', 'false_alarm'].includes(i.status) && !i.device_cleared_at;

// ---------------- alerting the safety circle ----------------
async function alertCircle(inc, base) {
  if (!inc.rider_id) return [];
  const link = linkFor({ kind: 'incident', deviceId: inc.device_id, incidentId: inc.id, rideId: inc.ride_id, riderId: inc.rider_id });
  const url = `${base}/t/${link.token}`;
  const lat = inc.phone_lat ?? inc.start_lat, lng = inc.phone_lng ?? inc.start_lng;
  const who = inc.rider_name || 'Your contact';
  const title = inc.silent ? `🚨 SILENT SOS — ${who}` : `🚨 SOS — ${who} needs help`;
  const body = inc.silent
    ? `${who} raised a SILENT alert in ${inc.vehicle_reg || 'a ViGo cab'}. Do NOT call them — they may not be able to talk. Tap to track live.`
    : `${who} pressed SOS in ${inc.vehicle_reg || 'a ViGo cab'} (driver ${inc.driver_name || 'unknown'}). Tap to track live and hear the cab.`;
  const e = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const html = `<b>${e(title)}</b>\n\n${e(body)}\n\n🚗 ${e(inc.vehicle_reg || '')} · driver ${e(inc.driver_name || '—')}\n📍 Live tracking: ${url}` +
    (lat != null ? `\n🗺 Last fix: https://maps.google.com/?q=${lat},${lng}` : '') + `\n\nThe ViGo control room has been alerted.`;
  const results = await notify.alertContacts(inc.rider_id, { incidentId: inc.id, title, body, html, url, lat, lng, urgent: true, tag: `vigo-sos-${inc.id}` });
  const sent = results.filter((r) => r.ok).length;
  hub.logEvent(inc.device_id, sent ? 'info' : 'warn', 'circle', `Safety circle alerted for SOS #${inc.id}: ${sent} of ${results.length} deliveries succeeded`, { incident: inc.id });
  hub.notifyViewers(inc.device_id, { t: 'circle', incident_id: inc.id, results, url });
  hub.broadcast({ t: 'incident_note', incident_id: inc.id });
  return results;
}

hub.hooks.onIncident = (inc) => {
  // fires for every new SOS: from the hub button, the passenger app, or BLE relay
  setTimeout(() => { const fresh = get('SELECT * FROM incidents WHERE id = ?', inc.id); alertCircle(fresh, baseUrl(null)).catch((e) => console.error(e)); }, 300);
};
hub.hooks.onIncidentUpdate = (inc) => {
  if (!inc.rider_id) return;
  const prev = updatesSent.get(inc.id) || {};
  const link = get('SELECT token FROM share_links WHERE incident_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 1', inc.id, 'incident');
  const url = link ? `${baseUrl(null)}/t/${link.token}` : baseUrl(null);
  let title = null, body = null;
  if (inc.acknowledged_at && !prev.ack) { prev.ack = 1; title = `✅ ViGo control room is responding`; body = `The SOS from ${inc.rider_name} was acknowledged by an operator. Keep tracking live.`; }
  if (inc.resolved_at && !prev.res) {
    prev.res = 1; notify.stopLive(inc.id);
    title = inc.status === 'false_alarm' ? `ℹ️ SOS closed — false alarm` : `✅ SOS resolved`;
    body = `${inc.rider_name}'s SOS was closed by the control room.${inc.outcome ? ` Note: ${inc.outcome}` : ''}`;
  }
  updatesSent.set(inc.id, prev);
  if (title) notify.alertContacts(inc.rider_id, { incidentId: inc.id, title, body, html: `<b>${title}</b>\n${body}\n${url}`, url, tag: `vigo-sos-${inc.id}` }).catch(() => {});
};
const updatesSent = new Map();

// ======================================================================
// Passenger app API  (/api/rider)
// ======================================================================
const r = express.Router();

r.post('/register', (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 60), phone = normPhone(b.phone), pin = String(b.pin || '');
  if (!name) return bad(res, 'Enter your name');
  if (!phone) return bad(res, 'Enter a valid mobile number');
  if (!/^\d{4,6}$/.test(pin)) return bad(res, 'PIN must be 4 to 6 digits');
  if (get('SELECT id FROM riders WHERE phone = ?', phone)) return bad(res, 'This number is already registered. Sign in instead.');
  const id = insert('INSERT INTO riders(name, phone, pin_hash, created_at) VALUES (?,?,?,?)', name, phone, hashPassword(pin), Date.now());
  hub.logEvent(null, 'info', 'rider', `New passenger registered: ${name}`);
  issue(res, id);
  res.json({ rider: publicRider(get('SELECT * FROM riders WHERE id = ?', id)) });
});
r.post('/login', (req, res) => {
  const b = req.body || {};
  const u = get('SELECT * FROM riders WHERE phone = ?', normPhone(b.phone));
  if (!u || !verifyPassword(String(b.pin || ''), u.pin_hash)) return bad(res, 'Wrong number or PIN', 401);
  issue(res, u.id);
  res.json({ rider: publicRider(u) });
});
function issue(res, riderId) {
  const t = tok(32);
  run('INSERT INTO rider_sessions(token, rider_id, created_at, expires_at) VALUES (?,?,?,?)', t, riderId, Date.now(), Date.now() + RTTL);
  res.setHeader('Set-Cookie', `${RCOOKIE}=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${RTTL / 1000}`);
}
r.use(needRider);
r.post('/logout', (req, res) => {
  const t = parseCookies(req.headers.cookie)[RCOOKIE];
  if (t) run('DELETE FROM rider_sessions WHERE token = ?', t);
  res.setHeader('Set-Cookie', `${RCOOKIE}=; Path=/; Max-Age=0`);
  res.json({ ok: true });
});

function contactsOf(riderId, base) {
  return all('SELECT * FROM rider_contacts WHERE rider_id = ? ORDER BY id', riderId).map((c) => ({
    id: c.id, name: c.name, phone: c.phone, relation: c.relation, invite_url: `${base}/c/${c.invite_code}`,
    push: !!c.push_sub, telegram: !!c.telegram_chat_id, joined: !!(c.push_sub || c.telegram_chat_id),
  }));
}
function snapshot(req) {
  const base = baseUrl(req);
  const ride = currentRide(req.rider.id);
  const inc = ride ? hub.openIncident(ride.device_id) : null;
  const share = ride ? get("SELECT token FROM share_links WHERE kind = 'ride' AND ride_id = ? AND revoked = 0 AND expires_at > ? ORDER BY created_at DESC LIMIT 1", ride.id, Date.now()) : null;
  return {
    rider: publicRider(req.rider), contacts: contactsOf(req.rider.id, base), base,
    ride: ride ? { ...ride, device: hub.viewerState(ride.device_id, 'rider') } : null,
    incident: inc && inc.ride_id === (ride && ride.id) ? hub.viewerIncident(inc) : (inc ? hub.viewerIncident(inc) : null),
    share_url: share ? `${base}/t/${share.token}` : null,
    telegram_bot: notify.tg.username || null, vapid_public: getSettings().vapid_public,
  };
}
r.get('/me', (req, res) => res.json(snapshot(req)));
r.put('/me', (req, res) => {
  const b = req.body || {};
  run('UPDATE riders SET name = COALESCE(?, name), blood_group = ?, medical_notes = ? WHERE id = ?', str(b.name, 60), str(b.blood_group, 8), str(b.medical_notes, 500), req.rider.id);
  if (b.pin) {
    if (!/^\d{4,6}$/.test(String(b.pin))) return bad(res, 'PIN must be 4 to 6 digits');
    run('UPDATE riders SET pin_hash = ? WHERE id = ?', hashPassword(String(b.pin)), req.rider.id);
  }
  req.rider = get('SELECT * FROM riders WHERE id = ?', req.rider.id);
  res.json(snapshot(req));
});

// ---- contacts ----
r.post('/contacts', (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 60), phone = normPhone(b.phone);
  if (!name || !phone) return bad(res, 'Name and a valid phone number are required');
  if (get('SELECT COUNT(*) n FROM rider_contacts WHERE rider_id = ?', req.rider.id).n >= 8) return bad(res, 'You can add up to 8 contacts');
  insert('INSERT INTO rider_contacts(rider_id, name, phone, relation, invite_code, created_at) VALUES (?,?,?,?,?,?)', req.rider.id, name, phone, str(b.relation, 30), tok(9), Date.now());
  res.json(contactsOf(req.rider.id, baseUrl(req)));
});
r.put('/contacts/:id', (req, res) => {
  const b = req.body || {};
  const c = get('SELECT * FROM rider_contacts WHERE id = ? AND rider_id = ?', req.params.id, req.rider.id);
  if (!c) return bad(res, 'Not found', 404);
  run('UPDATE rider_contacts SET name = ?, phone = ?, relation = ? WHERE id = ?', str(b.name, 60) || c.name, normPhone(b.phone) || c.phone, str(b.relation, 30), c.id);
  res.json(contactsOf(req.rider.id, baseUrl(req)));
});
r.delete('/contacts/:id', (req, res) => {
  run('DELETE FROM rider_contacts WHERE id = ? AND rider_id = ?', req.params.id, req.rider.id);
  res.json(contactsOf(req.rider.id, baseUrl(req)));
});
r.post('/contacts/:id/test', async (req, res) => {
  const c = get('SELECT * FROM rider_contacts WHERE id = ? AND rider_id = ?', req.params.id, req.rider.id);
  if (!c) return bad(res, 'Not found', 404);
  const url = `${baseUrl(req)}/c/${c.invite_code}`;
  const ch = [];
  if (c.push_sub) ch.push(['push', await notify.push(c, { title: '🔔 ViGo test alert', body: `This is a test from ${req.rider.name}. Real SOS alerts will look like this.`, url, tag: 'vigo-test' })]);
  if (c.telegram_chat_id && notify.tg.token) {
    try { await fetch(`https://api.telegram.org/bot${notify.tg.token}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: c.telegram_chat_id, text: `🔔 ViGo test alert from ${req.rider.name}. Real SOS alerts will arrive here.` }) }); ch.push(['telegram', { ok: true }]); }
    catch (e) { ch.push(['telegram', { ok: false, detail: e.message }]); }
  }
  res.json({ results: ch.map(([k, v]) => ({ channel: k, ok: v.ok, detail: v.detail })) });
});

// ---- boarding ----
r.get('/vehicle/:code', (req, res) => {
  const d = get('SELECT id FROM devices WHERE UPPER(id) = UPPER(?) AND enabled = 1', String(req.params.code).trim());
  if (!d) return bad(res, 'No ViGo vehicle with that code', 404);
  res.json(hub.viewerState(d.id, 'rider'));
});
r.post('/ride/start', (req, res) => {
  const b = req.body || {};
  const d = get('SELECT * FROM devices WHERE UPPER(id) = UPPER(?) AND enabled = 1', String(b.device_id || '').trim());
  if (!d) return bad(res, 'No ViGo vehicle with that code', 404);
  const cur = currentRide(req.rider.id);
  if (cur) {
    if (hub.openIncident(cur.device_id)) return bad(res, 'You have an active SOS on your current ride');
    run('UPDATE rides SET ended_at = ? WHERE id = ?', Date.now(), cur.id);
  }
  const other = get('SELECT r.id, p.name FROM rides r JOIN riders p ON p.id = r.rider_id WHERE r.device_id = ? AND r.ended_at IS NULL', d.id);
  if (other) run('UPDATE rides SET ended_at = ? WHERE id = ?', Date.now(), other.id); // one passenger account per vehicle in this prototype
  const drv = d.driver_id ? get('SELECT name FROM drivers WHERE id = ?', d.driver_id) : null;
  insert('INSERT INTO rides(rider_id, device_id, driver_name, vehicle_reg, started_at, start_lat, start_lng) VALUES (?,?,?,?,?,?,?)',
    req.rider.id, d.id, drv ? drv.name : null, d.vehicle_reg, Date.now(), b.lat ?? null, b.lng ?? null);
  hub.logEvent(d.id, 'info', 'ride', `Passenger ${req.rider.name} boarded ${d.name}${b.via === 'ble' ? ' (verified over Bluetooth)' : b.via === 'qr' ? ' (QR)' : ''}`);
  hub.sendCommand(d.id, 'rider', { name: req.rider.name, on: true }, 'app');
  hub.setViewerDevice(req.rider.id, d.id);
  hub.pushState(d.id);
  res.json(snapshot(req));
});
r.post('/ride/end', (req, res) => {
  const cur = currentRide(req.rider.id);
  if (cur) {
    const inc = hub.openIncident(cur.device_id);
    if (inc) return bad(res, 'Your SOS is still active. The control room must close it first.');
    run('UPDATE rides SET ended_at = ? WHERE id = ?', Date.now(), cur.id);
    run("UPDATE share_links SET expires_at = MIN(expires_at, ?) WHERE ride_id = ? AND kind = 'ride'", Date.now() + 15 * 60000, cur.id);
    hub.logEvent(cur.device_id, 'info', 'ride', `Passenger ${req.rider.name} ended the ride`);
    hub.sendCommand(cur.device_id, 'rider', { name: req.rider.name, on: false }, 'app');
    hub.setViewerDevice(req.rider.id, null);
  }
  res.json(snapshot(req));
});
r.get('/rides', (req, res) => res.json(all(`SELECT r.*, (SELECT COUNT(*) FROM incidents i WHERE i.ride_id = r.id) AS sos
  FROM rides r WHERE rider_id = ? ORDER BY id DESC LIMIT 50`, req.rider.id)));

// ---- share trip (non-emergency) ----
r.post('/share', async (req, res) => {
  const ride = currentRide(req.rider.id);
  if (!ride) return bad(res, 'Board a vehicle first');
  const l = linkFor({ kind: 'ride', deviceId: ride.device_id, rideId: ride.id, riderId: req.rider.id, hours: 12 });
  const url = `${baseUrl(req)}/t/${l.token}`;
  const notifyCircle = (req.body || {}).notify !== false;
  let results = [];
  if (notifyCircle) {
    results = await notify.alertContacts(req.rider.id, {
      title: `🚖 ${req.rider.name} is sharing a ride`, body: `${ride.vehicle_reg || 'ViGo cab'} · driver ${ride.driver_name || '—'}. Tap to follow the trip.`,
      html: `🚖 <b>${req.rider.name}</b> is sharing a ViGo ride with you.\n${ride.vehicle_reg || ''} · driver ${ride.driver_name || '—'}\nFollow live: ${url}`, url, tag: `vigo-ride-${ride.id}`,
    });
  }
  res.json({ url, results });
});

// ---- SOS from the app ----
r.post('/sos', (req, res) => {
  const b = req.body || {};
  const ride = currentRide(req.rider.id);
  if (!ride) return bad(res, 'Board a ViGo vehicle first (scan its QR code or connect over Bluetooth)');
  const silent = !!b.silent;
  const lat = Number.isFinite(Number(b.lat)) ? Number(b.lat) : null, lng = Number.isFinite(Number(b.lng)) ? Number(b.lng) : null;
  const before = hub.openIncident(ride.device_id);
  const inc = hub.startIncident(ride.device_id, b.via === 'ble' ? 'app-ble' : 'app', { silent, ride, lat, lng, escalate: !silent });
  if (lat != null) run('UPDATE incidents SET phone_lat = ?, phone_lng = ?, phone_acc = ?, phone_at = ? WHERE id = ?', lat, lng, Number(b.acc) || null, Date.now(), inc.id);
  const s = hub.getLive(ride.device_id);
  const fresh = get('SELECT * FROM incidents WHERE id = ?', inc.id);
  if (s.mode !== 'sos' || (before && before.silent && !silent)) hub.sendCommand(ride.device_id, 'sos_remote', { silent: !!fresh.silent, incident: inc.id, rider: req.rider.name }, 'app');
  hub.pushState(ride.device_id);
  const l = linkFor({ kind: 'incident', deviceId: ride.device_id, incidentId: inc.id, rideId: ride.id, riderId: req.rider.id });
  res.json({ incident: hub.viewerIncident(fresh), url: `${baseUrl(req)}/t/${l.token}`, existing: !!before });
});
r.post('/sos/location', (req, res) => {
  const ride = currentRide(req.rider.id);
  const inc = ride && hub.openIncident(ride.device_id);
  if (!inc) return res.json({ ok: false });
  const b = req.body || {};
  if (Number.isFinite(Number(b.lat))) {
    run('UPDATE incidents SET phone_lat = ?, phone_lng = ?, phone_acc = ?, phone_at = ? WHERE id = ?', Number(b.lat), Number(b.lng), Number(b.acc) || null, Date.now(), inc.id);
    hub.notifyViewers(inc.device_id, { t: 'phone', lat: Number(b.lat), lng: Number(b.lng), acc: Number(b.acc) || null, at: Date.now() });
    hub.broadcast({ t: 'phone', device_id: inc.device_id, lat: Number(b.lat), lng: Number(b.lng), acc: Number(b.acc) || null });
    const t = hub.getLive(inc.device_id).tel;
    if (!hub.getLive(inc.device_id).online || t.lat == null) notify.liveLocation(inc.id, Number(b.lat), Number(b.lng));
  }
  res.json({ ok: true });
});
r.post('/sos/safe', (req, res) => {
  const ride = currentRide(req.rider.id);
  const inc = ride && hub.openIncident(ride.device_id);
  if (!inc) return bad(res, 'No active SOS');
  run('UPDATE incidents SET rider_safe_at = ? WHERE id = ?', Date.now(), inc.id);
  insert('INSERT INTO incident_notes(incident_id, author, text, created_at) VALUES (?,?,?,?)', inc.id, `${req.rider.name} (passenger app)`, 'Passenger reports they are safe. Waiting for an operator to confirm and close the SOS.', Date.now());
  hub.logEvent(inc.device_id, 'warn', 'rider_safe', `Passenger ${req.rider.name} reports they are safe (SOS #${inc.id} still needs operator acknowledgement)`, { incident: inc.id });
  hub.incidentChanged(get('SELECT * FROM incidents WHERE id = ?', inc.id));
  hub.broadcast({ t: 'incident_note', incident_id: inc.id });
  res.json({ ok: true });
});

// ---- Bluetooth relay: the hub has lost its own internet; the phone forwards what the hub says over BLE ----
r.post('/relay', (req, res) => {
  const b = req.body || {};
  const ride = currentRide(req.rider.id);
  if (!ride || String(b.device_id || '').toUpperCase() !== ride.device_id.toUpperCase()) return bad(res, 'Not on this vehicle', 403);
  hub.relay(ride.device_id, b.tel || {}, req.rider.name);
  res.json({ ok: true });
});

// ---- 112 (DEMO ONLY: nothing is dialled or sent to any emergency service) ----
r.post('/demo112', (req, res) => {
  const ride = currentRide(req.rider.id);
  const b = req.body || {};
  hub.logEvent(ride ? ride.device_id : null, 'info', 'demo_112', `DEMO: passenger ${req.rider.name} opened the ${str(b.service, 40) || '112'} demo (no call placed)`);
  res.json({ ok: true });
});

// ======================================================================
// Safety circle invite (/api/circle/:code) — for emergency contacts, no login
// ======================================================================
const c = express.Router();
c.get('/:code', (req, res) => {
  const row = get('SELECT c.*, r.name AS rider_name, r.id AS rid FROM rider_contacts c JOIN riders r ON r.id = c.rider_id WHERE c.invite_code = ?', req.params.code);
  if (!row) return bad(res, 'This invite link is not valid any more', 404);
  const ride = currentRide(row.rid);
  const inc = ride && hub.openIncident(ride.device_id);
  let live = null;
  if (inc) live = `${baseUrl(req)}/t/${linkFor({ kind: 'incident', deviceId: inc.device_id, incidentId: inc.id, rideId: inc.ride_id, riderId: row.rid }).token}`;
  else if (ride) {
    const l = get("SELECT token FROM share_links WHERE kind = 'ride' AND ride_id = ? AND revoked = 0 AND expires_at > ? LIMIT 1", ride.id, Date.now());
    if (l) live = `${baseUrl(req)}/t/${l.token}`;
  }
  res.json({ contact: row.name, rider: row.rider_name, relation: row.relation, push: !!row.push_sub, telegram: !!row.telegram_chat_id,
    telegram_bot: notify.tg.username || null, vapid_public: getSettings().vapid_public, live, sos: !!inc, silent: !!(inc && inc.silent) });
});
c.post('/:code/push', (req, res) => {
  const row = get('SELECT * FROM rider_contacts WHERE invite_code = ?', req.params.code);
  if (!row) return bad(res, 'Invalid invite', 404);
  const sub = (req.body || {}).subscription;
  if (!sub || !sub.endpoint) return bad(res, 'Missing subscription');
  run('UPDATE rider_contacts SET push_sub = ?, push_at = ? WHERE id = ?', JSON.stringify(sub), Date.now(), row.id);
  notify.push({ ...row, push_sub: JSON.stringify(sub) }, { title: '✅ ViGo alerts are on', body: 'You will be notified here instantly if there is an SOS.', tag: 'vigo-joined', url: `/c/${row.invite_code}` }).catch(() => {});
  res.json({ ok: true });
});

// ======================================================================
// Family tracking portal (/api/portal/:token) and police packet (/api/police/:token)
// ======================================================================
const p = express.Router();
p.get('/:token', (req, res) => {
  const l = validLink(req.params.token);
  if (!l || l.kind === 'police') return bad(res, 'This tracking link has expired or was closed', 404);
  run('UPDATE share_links SET views = views + 1, last_view = ? WHERE token = ?', Date.now(), l.token);
  const inc = linkIncident(l);
  const rider = l.rider_id ? get('SELECT name FROM riders WHERE id = ?', l.rider_id) : null;
  const ride = l.ride_id ? get('SELECT started_at, ended_at FROM rides WHERE id = ?', l.ride_id) : null;
  const pr = inc ? get('SELECT id, status, created_at, family_name FROM police_requests WHERE incident_id = ? ORDER BY id DESC LIMIT 1', inc.id) : null;
  res.json({ kind: l.kind, rider: rider ? rider.name : null, ride, expires_at: l.expires_at, device: hub.viewerState(l.device_id, 'portal'),
    incident: inc ? hub.viewerIncident(inc) : null, police: pr });
});
p.post('/:token/police', (req, res) => {
  const l = validLink(req.params.token);
  if (!l || l.kind === 'police') return bad(res, 'Link expired', 404);
  const inc = linkIncident(l);
  if (!inc) return bad(res, 'Police help can be requested only while there is an SOS');
  const b = req.body || {};
  const name = str(b.family_name, 60), phone = normPhone(b.family_phone);
  if (!name || !phone) return bad(res, 'Your name and phone number are required');
  if (!b.consent) return bad(res, 'Please confirm consent to share these details');
  const id = insert('INSERT INTO police_requests(incident_id, device_id, family_name, family_phone, relation, note, created_at) VALUES (?,?,?,?,?,?,?)',
    inc.id, l.device_id, name, phone, str(b.relation, 30), str(b.note, 500), Date.now());
  const pl = linkFor({ kind: 'police', deviceId: l.device_id, incidentId: inc.id, rideId: inc.ride_id, riderId: l.rider_id, policeId: id, hours: 72 });
  run('UPDATE police_requests SET police_token = ? WHERE id = ?', pl.token, id);
  insert('INSERT INTO incident_notes(incident_id, author, text, created_at) VALUES (?,?,?,?)', inc.id, `${name} (family, via tracking link)`,
    `Requested police assistance (DEMO).${b.relation ? ` Relation: ${b.relation}.` : ''} Phone ${phone}.${b.note ? ` Note: ${b.note}` : ''}`, Date.now());
  hub.logEvent(l.device_id, 'critical', 'police', `Police assistance requested by ${name} (${b.relation || 'family'}) for SOS #${inc.id} — DEMO, not sent to 112`, { incident: inc.id, request: id });
  hub.broadcast({ t: 'police', id, incident_id: inc.id });
  hub.broadcast({ t: 'incident_note', incident_id: inc.id });
  res.json({ ok: true, id, status: 'new' });
});

const pol = express.Router();
pol.get('/:token', (req, res) => {
  const l = validLink(req.params.token);
  if (!l || l.kind !== 'police') return bad(res, 'Link expired', 404);
  run('UPDATE share_links SET views = views + 1, last_view = ? WHERE token = ?', Date.now(), l.token);
  const inc = get('SELECT * FROM incidents WHERE id = ?', l.incident_id);
  const pr = get('SELECT * FROM police_requests WHERE id = ?', l.police_request_id);
  const rider = inc && inc.rider_id ? get('SELECT name, phone, blood_group, medical_notes FROM riders WHERE id = ?', inc.rider_id) : null;
  const dev = get('SELECT * FROM devices WHERE id = ?', l.device_id);
  const drv = inc && inc.driver_id ? get('SELECT name, phone, license_no, badge_no, vehicle_type, address, photo FROM drivers WHERE id = ?', inc.driver_id) : null;
  res.json({ kind: 'police', incident: inc, request: pr, rider, driver: drv, vehicle: dev ? { id: dev.id, name: dev.name, vehicle_reg: dev.vehicle_reg } : null,
    device: hub.viewerState(l.device_id, 'police'),
    recordings: all('SELECT id, kind, started_at, duration_s, sha256, ended_at FROM recordings WHERE incident_id = ? ORDER BY id', l.incident_id),
    notes: all('SELECT author, text, created_at FROM incident_notes WHERE incident_id = ? ORDER BY id', l.incident_id) });
});
pol.get('/:token/recordings/:id', (req, res) => {
  const l = validLink(req.params.token);
  if (!l || l.kind !== 'police') return bad(res, 'Link expired', 404);
  const rec = get('SELECT * FROM recordings WHERE id = ? AND incident_id = ?', req.params.id, l.incident_id);
  if (!rec || !rec.ended_at) return bad(res, 'Not found', 404);
  res.sendFile(path.join(REC_DIR, path.basename(rec.file)));
});

// ---------------- sockets ----------------
function riderSocket(ws, req) {
  const rd = riderFromReq(req);
  if (!rd) return ws.close(4001, 'unauthorized');
  const ride = currentRide(rd.id);
  hub.addViewer(ws, { kind: 'rider', riderId: rd.id, deviceId: ride ? ride.device_id : null });
}
function portalSocket(ws, req) {
  const token = new URL(req.url, 'http://x').searchParams.get('token') || '';
  const l = validLink(token);
  if (!l) return ws.close(4001, 'expired');
  const kind = l.kind === 'police' ? 'police' : 'portal';
  hub.addViewer(ws, {
    kind, deviceId: l.device_id,
    canAudio: () => { const ll = validLink(token); if (!ll) return false; const i = ll.kind === 'police' ? get('SELECT * FROM incidents WHERE id = ?', ll.incident_id) : linkIncident(ll); return incidentOpen(i); },
  });
}

module.exports = { riderApi: r, circleApi: c, portalApi: p, policeApi: pol, riderSocket, portalSocket, baseUrl, linkFor, alertCircle };
