// Free, automatic alerts to a passenger's emergency contacts:
//  1. Web Push (contact opened their invite link once and allowed notifications) - no account needed
//  2. Telegram bot (optional; contact tapped "Connect Telegram" once) - message + live location pin
// Nothing here needs anyone to press "send" during an emergency.
const webpush = require('web-push');
const { get, all, run, insert, getSettings } = require('./db');

let vapidSet = false;
function vapid() {
  if (vapidSet) return;
  const s = getSettings();
  webpush.setVapidDetails('mailto:alerts@vigo.local', s.vapid_public, s.vapid_private);
  vapidSet = true;
}

async function push(contact, payload) {
  if (!contact.push_sub) return { ok: false, detail: 'not subscribed' };
  vapid();
  try {
    await webpush.sendNotification(JSON.parse(contact.push_sub), JSON.stringify(payload), { TTL: 3600, urgency: 'high' });
    return { ok: true, detail: 'delivered to push service' };
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) run('UPDATE rider_contacts SET push_sub = NULL WHERE id = ?', contact.id);
    return { ok: false, detail: e.body || e.message };
  }
}

// ---------------- Telegram ----------------
const tg = { token: '', username: '', offset: 0, polling: false, live: new Map() }; // live: incidentId -> [{chat, msg}]
async function tgCall(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${tg.token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(35000),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(j.description || 'telegram error');
  return j.result;
}
async function telegramConfigure() {
  const token = (getSettings().telegram_bot_token || '').trim();
  if (token === tg.token) return tg.username;
  tg.token = token; tg.username = '';
  if (!token) return '';
  try { tg.username = (await tgCall('getMe')).username; } catch (e) { console.log('Telegram bot token rejected:', e.message); tg.token = ''; }
  if (tg.username && !tg.polling) pollTelegram();
  return tg.username;
}
async function pollTelegram() {
  tg.polling = true;
  while (tg.token) {
    try {
      const ups = await tgCall('getUpdates', { offset: tg.offset, timeout: 25, allowed_updates: ['message'] });
      for (const u of ups) {
        tg.offset = u.update_id + 1;
        const m = u.message; if (!m || !m.text) continue;
        const code = (m.text.match(/^\/start\s+(\w+)/) || [])[1];
        if (!code) { tgCall('sendMessage', { chat_id: m.chat.id, text: 'Open the invite link you were sent and tap "Connect Telegram" to join a ViGo safety circle.' }).catch(() => {}); continue; }
        const c = get('SELECT c.*, r.name AS rider_name FROM rider_contacts c JOIN riders r ON r.id = c.rider_id WHERE c.invite_code = ?', code);
        if (!c) { tgCall('sendMessage', { chat_id: m.chat.id, text: 'That invite link is no longer valid.' }).catch(() => {}); continue; }
        run('UPDATE rider_contacts SET telegram_chat_id = ?, telegram_at = ? WHERE id = ?', String(m.chat.id), Date.now(), c.id);
        tgCall('sendMessage', { chat_id: m.chat.id, parse_mode: 'HTML',
          text: `✅ You're connected to <b>${esc(c.rider_name)}</b>'s ViGo safety circle.\n\nIf ${esc(c.rider_name)} triggers an SOS in a ViGo vehicle, you'll get a message here instantly with a live tracking link.` }).catch(() => {});
      }
    } catch (e) { await new Promise((r) => setTimeout(r, 5000)); }
  }
  tg.polling = false;
}
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

async function telegram(contact, html, incidentId, lat, lng) {
  if (!tg.token || !contact.telegram_chat_id) return { ok: false, detail: tg.token ? 'not connected' : 'bot not configured' };
  try {
    await tgCall('sendMessage', { chat_id: contact.telegram_chat_id, text: html, parse_mode: 'HTML', disable_web_page_preview: false });
    if (incidentId && lat != null) {
      const msg = await tgCall('sendLocation', { chat_id: contact.telegram_chat_id, latitude: lat, longitude: lng, live_period: 3600 });
      const arr = tg.live.get(incidentId) || []; arr.push({ chat: contact.telegram_chat_id, msg: msg.message_id }); tg.live.set(incidentId, arr);
    }
    return { ok: true, detail: 'sent' };
  } catch (e) { return { ok: false, detail: e.message }; }
}
// keep Telegram live-location pins moving during an SOS
let lastLive = 0;
function liveLocation(incidentId, lat, lng) {
  const arr = tg.live.get(incidentId);
  if (!arr || !tg.token || lat == null || Date.now() - lastLive < 8000) return;
  lastLive = Date.now();
  for (const x of arr) tgCall('editMessageLiveLocation', { chat_id: x.chat, message_id: x.msg, latitude: lat, longitude: lng }).catch(() => {});
}
function stopLive(incidentId) {
  const arr = tg.live.get(incidentId); if (!arr) return;
  for (const x of arr) tgCall('stopMessageLiveLocation', { chat_id: x.chat, message_id: x.msg }).catch(() => {});
  tg.live.delete(incidentId);
}

// ---------------- fan-out ----------------
async function alertContacts(riderId, { incidentId, title, body, html, url, lat, lng, tag, urgent }) {
  const contacts = all('SELECT * FROM rider_contacts WHERE rider_id = ?', riderId);
  const out = [];
  await Promise.all(contacts.map(async (c) => {
    const channels = [];
    if (c.push_sub) channels.push(['push', await push(c, { title, body, url, tag: tag || `vigo-${incidentId || 'x'}`, urgent: !!urgent })]);
    if (c.telegram_chat_id) channels.push(['telegram', await telegram(c, html || `${esc(title)}\n${esc(body)}\n${url}`, urgent ? incidentId : null, lat, lng)]);
    if (!channels.length) channels.push(['none', { ok: false, detail: 'contact has not joined (invite not opened yet)' }]);
    for (const [ch, r] of channels) {
      insert('INSERT INTO notifications(incident_id, rider_id, contact_name, phone, channel, status, detail, created_at) VALUES (?,?,?,?,?,?,?,?)',
        incidentId || null, riderId, c.name, c.phone, ch, r.ok ? 'sent' : 'failed', String(r.detail || '').slice(0, 300), Date.now());
      out.push({ contact: c.name, channel: ch, ok: r.ok, detail: r.detail });
    }
  }));
  return out;
}

module.exports = { alertContacts, telegramConfigure, liveLocation, stopLive, tg, push };
