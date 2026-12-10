const crypto = require('crypto');
const { run, get, insert } = require('./db');

const COOKIE = 'vigo_session';
const TTL_MS = 12 * 60 * 60 * 1000; // 12 h shift

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  run('INSERT INTO sessions(token, user_id, created_at, expires_at) VALUES (?,?,?,?)', token, userId, now, now + TTL_MS);
  run('DELETE FROM sessions WHERE expires_at < ?', now);
  return token;
}

function userFromToken(token) {
  if (!token) return null;
  const row = get(`SELECT u.id, u.username, u.name, u.role, u.active, s.expires_at FROM sessions s
    JOIN users u ON u.id = s.user_id WHERE s.token = ?`, token);
  if (!row || row.expires_at < Date.now() || !row.active) return null;
  return { id: row.id, username: row.username, name: row.name, role: row.role };
}

function userFromReq(req) {
  return userFromToken(parseCookies(req.headers.cookie)[COOKIE]);
}

function requireAuth(req, res, next) {
  const u = userFromReq(req);
  if (!u) return res.status(401).json({ error: 'Not signed in' });
  req.user = u;
  next();
}

// viewer < operator < admin
const RANK = { viewer: 0, operator: 1, admin: 2 };
function requireRole(role) {
  return (req, res, next) => {
    if (!req.user || RANK[req.user.role] < RANK[role]) {
      return res.status(403).json({ error: `Requires ${role} role` });
    }
    next();
  };
}

function audit(req, action, target, details) {
  insert('INSERT INTO audit(ts, username, action, target, details, ip) VALUES (?,?,?,?,?,?)',
    Date.now(), req && req.user ? req.user.username : 'system', action, target || null,
    details ? (typeof details === 'string' ? details : JSON.stringify(details)) : null,
    req ? (req.ip || null) : null);
}

module.exports = { COOKIE, TTL_MS, parseCookies, createSession, userFromToken, userFromReq, requireAuth, requireRole, audit };
