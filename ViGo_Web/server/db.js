// SQLite storage. Uses Node's built-in node:sqlite (Node 22.5+), falling back to
// better-sqlite3 if it is installed. Both expose prepare().run/get/all and exec().
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DATA_DIR = process.env.VIGO_DATA || path.join(__dirname, '..', 'data');
const REC_DIR = path.join(DATA_DIR, 'recordings');
fs.mkdirSync(REC_DIR, { recursive: true });

let db;
try {
  const { DatabaseSync } = require('node:sqlite');
  db = new DatabaseSync(path.join(DATA_DIR, 'vigo.db'));
} catch (e) {
  const Better = require('better-sqlite3');
  db = new Better(path.join(DATA_DIR, 'vigo.db'));
}
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'operator',
  pass_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_login INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS drivers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  license_no TEXT,
  license_expiry TEXT,
  badge_no TEXT,
  vehicle_reg TEXT,
  vehicle_type TEXT DEFAULT 'Auto-rickshaw',
  address TEXT,
  emergency_name TEXT,
  emergency_phone TEXT,
  photo TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  notes TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  api_key TEXT NOT NULL,
  vehicle_reg TEXT,
  driver_id INTEGER REFERENCES drivers(id) ON DELETE SET NULL,
  notes TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  fw TEXT,
  last_seen INTEGER,
  last_lat REAL,
  last_lng REAL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  driver_id INTEGER,
  driver_name TEXT,
  vehicle_reg TEXT,
  trigger TEXT NOT NULL DEFAULT 'button',
  status TEXT NOT NULL DEFAULT 'active',
  triggered_at INTEGER NOT NULL,
  acknowledged_at INTEGER,
  acknowledged_by TEXT,
  device_cleared_at INTEGER,
  resolved_at INTEGER,
  resolved_by TEXT,
  outcome TEXT,
  start_lat REAL,
  start_lng REAL,
  zone_name TEXT,
  zone_risk TEXT
);
CREATE TABLE IF NOT EXISTS incident_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS recordings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  incident_id INTEGER,
  kind TEXT NOT NULL,
  file TEXT NOT NULL,
  sample_rate INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  duration_s REAL DEFAULT 0,
  bytes INTEGER DEFAULT 0,
  started_by TEXT,
  sha256 TEXT
);
CREATE TABLE IF NOT EXISTS telemetry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  lat REAL, lng REAL, speed REAL, heading REAL,
  sats INTEGER, hdop REAL, fix INTEGER,
  bat REAL, rssi INTEGER, mode TEXT, gforce REAL
);
CREATE INDEX IF NOT EXISTS idx_tel_dev_ts ON telemetry(device_id, ts);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  device_id TEXT,
  level TEXT NOT NULL DEFAULT 'info',
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  data TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  username TEXT,
  action TEXT NOT NULL,
  target TEXT,
  details TEXT,
  ip TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit(ts);
CREATE TABLE IF NOT EXISTS zones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  risk TEXT NOT NULL DEFAULT 'moderate',
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  radius_m REAL NOT NULL,
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// ---------- passenger app, sharing, police ----------
db.exec(`
CREATE TABLE IF NOT EXISTS riders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT UNIQUE NOT NULL,
  pin_hash TEXT NOT NULL,
  blood_group TEXT,
  medical_notes TEXT,
  created_at INTEGER NOT NULL,
  last_seen INTEGER
);
CREATE TABLE IF NOT EXISTS rider_sessions (
  token TEXT PRIMARY KEY,
  rider_id INTEGER NOT NULL REFERENCES riders(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rider_contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rider_id INTEGER NOT NULL REFERENCES riders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  relation TEXT,
  invite_code TEXT UNIQUE NOT NULL,
  push_sub TEXT,
  push_at INTEGER,
  telegram_chat_id TEXT,
  telegram_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rider_id INTEGER NOT NULL REFERENCES riders(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  driver_name TEXT,
  vehicle_reg TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  start_lat REAL, start_lng REAL
);
CREATE TABLE IF NOT EXISTS share_links (
  token TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  device_id TEXT NOT NULL,
  ride_id INTEGER,
  incident_id INTEGER,
  rider_id INTEGER,
  police_request_id INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  last_view INTEGER
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER,
  rider_id INTEGER,
  contact_name TEXT,
  phone TEXT,
  channel TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS police_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER,
  device_id TEXT NOT NULL,
  family_name TEXT NOT NULL,
  family_phone TEXT NOT NULL,
  relation TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  police_token TEXT,
  created_at INTEGER NOT NULL,
  handled_by TEXT,
  handled_at INTEGER
);
`);
// columns added to incidents for app / silent SOS
{
  const have = new Set(db.prepare('PRAGMA table_info(incidents)').all().map((c) => c.name));
  const add = [['silent', 'INTEGER NOT NULL DEFAULT 0'], ['rider_id', 'INTEGER'], ['rider_name', 'TEXT'], ['rider_phone', 'TEXT'],
    ['ride_id', 'INTEGER'], ['phone_lat', 'REAL'], ['phone_lng', 'REAL'], ['phone_acc', 'REAL'], ['phone_at', 'INTEGER'], ['rider_safe_at', 'INTEGER']];
  for (const [c, t] of add) if (!have.has(c)) db.exec(`ALTER TABLE incidents ADD COLUMN ${c} ${t}`);
}

// ---------- helpers ----------
const clean = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
const plain = (r) => (r ? { ...r } : r);

function run(sql, ...p) { return db.prepare(sql).run(...p.map(clean)); }
function get(sql, ...p) { return plain(db.prepare(sql).get(...p.map(clean))); }
function all(sql, ...p) { return db.prepare(sql).all(...p.map(clean)).map(plain); }
function insert(sql, ...p) { return Number(run(sql, ...p).lastInsertRowid); }
function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ---------- settings ----------
const DEFAULT_SETTINGS = {
  org_name: 'ViGo SafeRide',
  speed_limit_kmh: '50',
  offline_timeout_s: '20',
  low_battery_pct: '20',
  impact_g: '2.5',
  telemetry_keep_days: '30',
  map_lat: '18.5204',
  map_lng: '73.8567',
  map_zoom: '13',
  siren_enabled: '1',
  auto_listen_sos: '1',
  public_url: '',
  telegram_bot_token: '',
  carto_key: '',
  share_hours: '24',
};
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
  run('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)', k, v);
}
function getSettings() {
  const out = {};
  for (const r of all('SELECT key, value FROM settings')) out[r.key] = r.value;
  return out;
}
function setSetting(k, v) {
  run('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, String(v));
}

// ---------- passwords ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `${salt}:${h}`;
}
function verifyPassword(pw, stored) {
  const [salt, h] = String(stored).split(':');
  if (!salt || !h) return false;
  const test = crypto.scryptSync(pw, salt, 64);
  const ref = Buffer.from(h, 'hex');
  return ref.length === test.length && crypto.timingSafeEqual(ref, test);
}

// ---------- seed ----------
function seed() {
  const now = Date.now();
  if (!get('SELECT id FROM users LIMIT 1')) {
    insert('INSERT INTO users(username, name, role, pass_hash, created_at) VALUES (?,?,?,?,?)',
      'admin', 'Administrator', 'admin', hashPassword('vigo@123'), now);
  }
  if (!get('SELECT id FROM devices LIMIT 1')) {
    let driverId = null;
    if (!get('SELECT id FROM drivers LIMIT 1')) {
      driverId = insert(`INSERT INTO drivers(name, phone, license_no, license_expiry, badge_no, vehicle_reg, vehicle_type,
        address, emergency_name, emergency_phone, status, notes, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        'Ramesh Patil', '+91 98765 43210', 'MH12 20190012345', '2029-03-31', 'PMT-4471', 'MH 12 AB 1234',
        'Auto-rickshaw', 'Shivajinagar, Pune', 'Sunita Patil', '+91 98765 01234', 'active',
        'Sample driver. Edit or replace in the Drivers page.', now, now);
    }
    insert('INSERT INTO devices(id, name, api_key, vehicle_reg, driver_id, notes, created_at) VALUES (?,?,?,?,?,?,?)',
      'VIGO-001', 'ViGo 1', 'vigo-dev-key-001', 'MH 12 AB 1234', driverId, 'Prototype hub', now);
  }
  if (!get('SELECT id FROM zones LIMIT 1')) {
    // Sample risk zones around Pune (illustrative, matches the presentation's green/orange/red idea)
    const z = [
      ['Station Road underpass', 'high', 18.5286, 73.8744, 350, 'Poorly lit after 9 pm (sample)'],
      ['Old market lanes', 'moderate', 18.5158, 73.8560, 450, 'Crowded, frequent stops (sample)'],
      ['University corridor', 'low', 18.5304, 73.8467, 500, 'Well patrolled (sample)'],
    ];
    for (const r of z) insert('INSERT INTO zones(name, risk, lat, lng, radius_m, notes, created_at) VALUES (?,?,?,?,?,?,?)', ...r, now);
  }
}
seed();

// VAPID keys for web-push alerts to emergency contacts (generated once, kept in settings)
{
  const cur = getSettings();
  if (!cur.vapid_public) {
    const { generateVAPIDKeys } = require('web-push');
    const k = generateVAPIDKeys();
    setSetting('vapid_public', k.publicKey);
    setSetting('vapid_private', k.privateKey);
  }
}

module.exports = {
  db, run, get, all, insert, tx, DATA_DIR, REC_DIR,
  getSettings, setSetting, hashPassword, verifyPassword,
};
