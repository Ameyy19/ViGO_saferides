import { esc, icon, api, toast, $, formData, copy } from '../util.js';
import { store } from '../live.js';
import { startSiren, stopSiren, unlockAudio, sirenOn } from '../audio.js';

export default function settings(el, params, ctx) {
  ctx.setTitle('Settings', 'Thresholds, alarm behaviour and your account');
  const isAdmin = store.user.role === 'admin';
  const s = store.settings;
  el.innerHTML = `
  <div class="split even">
    <div class="col" style="gap:16px">
      <form class="card" id="sf"><div class="card-h"><h3>${icon('settings', 'sm')} Alert rules</h3></div><div class="card-b grid2">
        <div class="field span2"><label>Organisation name</label><input class="input" name="org_name" value="${esc(s.org_name)}"></div>
        <div class="field"><label>Speed limit (km/h)</label><input class="input" type="number" name="speed_limit_kmh" value="${esc(s.speed_limit_kmh)}"><span class="hint">Over-speed warning after 5 s above this</span></div>
        <div class="field"><label>Offline after (s)</label><input class="input" type="number" name="offline_timeout_s" value="${esc(s.offline_timeout_s)}"><span class="hint">No data for this long marks a hub offline</span></div>
        <div class="field"><label>Low battery (%)</label><input class="input" type="number" name="low_battery_pct" value="${esc(s.low_battery_pct)}"></div>
        <div class="field"><label>Impact threshold (g)</label><input class="input" type="number" step="0.1" name="impact_g" value="${esc(s.impact_g)}"><span class="hint">From the MPU6050 accelerometer</span></div>
        <div class="field"><label>Keep GPS history (days)</label><input class="input" type="number" name="telemetry_keep_days" value="${esc(s.telemetry_keep_days)}"></div>
        <div></div>
        <label class="check span2"><input type="checkbox" name="siren_enabled" ${s.siren_enabled !== '0' ? 'checked' : ''}> Sound the alarm siren in the panel on SOS</label>
        <label class="check span2"><input type="checkbox" name="auto_listen_sos" ${s.auto_listen_sos !== '0' ? 'checked' : ''}> Start playing live cabin audio automatically when an SOS opens</label>
        <div class="section-title span2" style="margin-top:8px">Passenger app &amp; sharing</div>
        <div class="field span2"><label>Public URL</label><input class="input mono" name="public_url" value="${esc(s.public_url || '')}" placeholder="https://vigo.example.com"><span class="hint">Used in family tracking links, invites and QR stickers. Leave empty to auto-detect from the tunnel / domain the app is opened on.</span></div>
        <div class="field"><label>Tracking links last (hours)</label><input class="input" type="number" name="share_hours" value="${esc(s.share_hours || '24')}"></div>
        <div class="field"><label>Telegram bot token <span class="muted">(optional)</span></label><input class="input mono" name="telegram_bot_token" value="${esc(s.telegram_bot_token || '')}" placeholder="123456:ABC…"><span class="hint">${s.telegram_bot ? `Connected as @${esc(s.telegram_bot)}` : 'Create a free bot with @BotFather and paste its token'}</span></div>
        <div class="section-title span2" style="margin-top:8px">Default map view</div>
        <div class="field span2"><label>CARTO basemap key <span class="muted">(optional)</span></label><input class="input mono" name="carto_key" value="${esc(s.carto_key || '')}" placeholder="leave empty to use the free Esri dark map"><span class="hint">Only needed for the CARTO "Dark Matter" style. Free key at carto.com/basemaps/apikey. Reload the page after saving.</span></div>
        <div class="field"><label>Latitude</label><input class="input mono" name="map_lat" value="${esc(s.map_lat)}"></div>
        <div class="field"><label>Longitude</label><input class="input mono" name="map_lng" value="${esc(s.map_lng)}"></div>
        <div class="field"><label>Zoom</label><input class="input" type="number" name="map_zoom" value="${esc(s.map_zoom)}"></div>
      </div>${isAdmin ? `<div class="modal-f" style="position:static"><button class="btn primary" type="submit">${icon('check', 'sm')} Save settings</button></div>` : ''}</form>
    </div>
    <div class="col" style="gap:16px">
      <div class="card"><div class="card-h"><h3>${icon('siren', 'sm')} Alarm check</h3></div><div class="card-b col">
        <div class="small muted">Browsers only play sound after you have clicked on the page. Test it here before a shift.</div>
        <div class="row"><button class="btn danger" id="test">${icon('vol', 'sm')} Test siren (3 s)</button></div></div></div>
      <div class="card"><div class="card-h"><h3>${icon('wifi', 'sm')} Device connection</h3></div><div class="card-b col" id="si">Loading…</div></div>
      <form class="card" id="pf"><div class="card-h"><h3>${icon('lock', 'sm')} Change my password</h3></div><div class="card-b grid2">
        <div class="field span2"><label>Current password</label><input class="input" type="password" name="current" autocomplete="current-password"></div>
        <div class="field"><label>New password</label><input class="input" type="password" name="next" autocomplete="new-password"></div>
        <div class="field"><label>Repeat</label><input class="input" type="password" name="again" autocomplete="new-password"></div>
      </div><div class="modal-f" style="position:static"><button class="btn" type="submit">Update password</button></div></form>
    </div>
  </div>`;
  if (!isAdmin) el.querySelectorAll('#sf input').forEach((i) => { i.disabled = true; });

  $('#sf').onsubmit = async (e) => {
    e.preventDefault();
    const b = formData(e.target);
    b.siren_enabled = b.siren_enabled ? '1' : '0';
    b.auto_listen_sos = b.auto_listen_sos ? '1' : '0';
    try { store.settings = await api('/settings', { method: 'PUT', body: b }); toast('Settings saved', 'ok'); } catch (err) { toast(esc(err.message), 'crit'); }
  };
  $('#pf').onsubmit = async (e) => {
    e.preventDefault();
    const b = formData(e.target);
    if (b.next !== b.again) return toast('New passwords do not match', 'warn');
    try { await api('/me/password', { method: 'POST', body: b }); toast('Password changed', 'ok'); e.target.reset(); } catch (err) { toast(esc(err.message), 'crit'); }
  };
  $('#test').onclick = async () => {
    await unlockAudio();
    if (sirenOn()) return;
    startSiren(); setTimeout(stopSiren, 3000);
  };
  api('/server-info').then((i) => {
    const urls = i.ips.map((ip) => `ws://${ip}:${i.port}${i.device_path}`);
    $('#si').innerHTML = `<div class="small muted">ViGo hubs on the same Wi-Fi connect to:</div>
      ${urls.map((u) => `<div class="row"><code class="code grow" style="padding:8px 12px">${esc(u)}</code><button class="btn sm icon" data-u="${esc(u)}">${icon('copy', 'sm')}</button></div>`).join('') || '<div class="muted">No network interface found.</div>'}
      <div class="small muted">Host ${esc(i.hostname)} · Node ${esc(i.node)} · server up ${Math.round(i.uptime_s / 60)} min</div>
      <div class="small muted">If the hub cannot connect, allow Node through the macOS firewall and make sure the laptop and ESP32 are on the same network (a phone hotspot works).</div>`;
    el.querySelectorAll('[data-u]').forEach((b) => { b.onclick = () => copy(b.dataset.u); });
  });
}
