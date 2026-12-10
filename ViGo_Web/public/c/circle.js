// Emergency-contact onboarding: allow push alerts / connect Telegram once, then alerts arrive automatically.
import { icon, esc } from '/js/util.js';
const $ = (s) => document.querySelector(s);
const code = location.pathname.split('/')[2];
const root = $('#root');
const toast = (m, t = '') => { const el = document.createElement('div'); el.className = `toast ${t}`; el.innerHTML = m; $('#toast').appendChild(el); setTimeout(() => el.remove(), 4000); };
const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...raw].map((c) => c.charCodeAt(0))); };
let D = null;

async function load() {
  const r = await fetch(`/api/circle/${code}`);
  if (!r.ok) { root.innerHTML = `<h2>Invite not valid</h2><p class="muted">Ask the person who sent it to send a new one from the ViGo app.</p>`; return; }
  D = await r.json();
  render();
}
function render() {
  const pushOn = D.push && Notification.permission === 'granted';
  root.innerHTML = `
    <div class="row"><img src="/img/favicon.svg" width="30" alt=""><b style="font-size:18px">Vi<span style="color:var(--accent)">Go</span> SafeRide</b></div>
    ${D.sos ? `<a class="banner crit" style="margin-top:18px;display:flex" href="${esc(D.live)}">${icon('siren')}<div><b>${esc(D.rider)} has an active ${D.silent ? 'SILENT ' : ''}SOS.</b> Tap to track live.${D.silent ? " Please don't call them." : ''}</div></a>`
      : D.live ? `<a class="banner info" style="margin-top:18px;display:flex" href="${esc(D.live)}">${icon('car')}<div>${esc(D.rider)} is sharing a ride. Tap to follow.</div></a>` : ''}
    <h1 style="font-size:28px;line-height:1.15;margin:26px 0 10px">Hi ${esc(D.contact.split(' ')[0])}, ${esc(D.rider)} added you to their safety circle.</h1>
    <p class="muted" style="line-height:1.6">If ${esc(D.rider)} ever presses SOS in a ViGo cab, you'll get an alert <b>instantly and automatically</b>, with a live map, the cab's audio and a "take me to them" button. Set it up once below. It's free.</p>
    <div class="card" style="margin-top:18px">
      <div class="row"><div class="avatar round">${icon('bell')}</div><div class="grow"><b>Phone alerts</b><div class="small muted">Works even when this page is closed</div></div>${pushOn ? '<span class="chip ok">On</span>' : ''}</div>
      ${pushOn ? `<button class="btn block" id="test" style="margin-top:14px">Send me a test alert</button>`
        : `<button class="btn primary block" id="allow" style="margin-top:14px">${icon('bell')} Allow alerts</button>`}
    </div>
    ${D.telegram_bot ? `<div class="card"><div class="row"><div class="avatar round">${icon('send')}</div><div class="grow"><b>Telegram</b><div class="small muted">Message + live location pin</div></div>${D.telegram ? '<span class="chip ok">Connected</span>' : ''}</div>
      ${D.telegram ? '' : `<a class="btn block" style="margin-top:14px" href="https://t.me/${esc(D.telegram_bot)}?start=${esc(code)}">${icon('send')} Connect Telegram</a>`}</div>` : ''}
    <p class="tiny muted" style="margin-top:20px;line-height:1.6">Tip: on Android, keep Chrome's notifications allowed. Add this page to your home screen to find it quickly. You can't trigger an SOS from here; only ${esc(D.rider)} can.</p>`;
  const a = $('#allow'); if (a) a.onclick = subscribe;
  const t = $('#test'); if (t) t.onclick = async () => { const reg = await navigator.serviceWorker.ready; reg.showNotification('🔔 ViGo test', { body: `Alerts from ${D.rider} will look like this.`, icon: '/app/icon-192.png' }); };
}
async function subscribe() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return toast('This browser cannot receive alerts. Open the link in Chrome' + (D.telegram_bot ? ' or use Telegram.' : '.'), 'warn');
  try {
    const reg = await navigator.serviceWorker.register('/c/sw.js', { scope: '/c/' });
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return toast('Notifications were blocked. Allow them in Chrome site settings and try again.', 'warn');
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(D.vapid_public) });
    const r = await fetch(`/api/circle/${code}/push`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: sub }) });
    if (!r.ok) throw new Error((await r.json()).error);
    D.push = true; render(); toast(`${icon('check', 'sm')} You're in ${esc(D.rider)}'s safety circle.`, 'ok');
  } catch (e) { toast(esc(e.message), 'crit'); }
}
load();
setInterval(() => { if (document.visibilityState === 'visible') load(); }, 15000);
