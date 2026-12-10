import { esc, icon, api, toast, $, $$, ago, modal, formData, copy } from '../util.js';
import { on, devices, store } from '../live.js';
import { modeOf, modeLabel } from './dashboard.js';

export function firmwareSnippet(dev, info) {
  const ip = (info && info.ips && info.ips[0]) || '192.168.1.10';
  return `// ViGo_ESP32/lib/config/secrets.h
#define WIFI_SSID      "your-wifi-or-hotspot"
#define WIFI_PASSWORD  "your-password"
#define SERVER_HOST    "${ip}"     // this laptop on the same network
#define SERVER_PORT    ${(info && info.port) || 8080}
#define DEVICE_ID      "${dev.id}"
#define DEVICE_KEY     "${dev.api_key || '••••••'}"`;
}

export default function devicesView(el, params, ctx) {
  ctx.setTitle('Devices', 'ViGo hubs registered to this command centre');
  const isAdmin = store.user.role === 'admin';
  if (isAdmin) ctx.actions(`<button class="btn primary" id="add">${icon('plus', 'sm')} Register device</button>`).querySelector('#add').onclick = addDevice;
  el.innerHTML = `<div class="card" style="overflow:auto"><table class="tbl"><thead><tr>
    <th>Device</th><th>Status</th><th>Vehicle</th><th>Driver</th><th>GPS</th><th>Battery</th><th>Firmware</th><th>Last seen</th><th></th></tr></thead><tbody id="tb"></tbody></table></div>
    <div class="small muted" style="margin-top:12px">${icon('key', 'sm')} Each hub authenticates with its device ID and key. Open a device to see the exact lines to put in the firmware.</div>`;

  function render() {
    const ds = devices();
    $('#tb').innerHTML = ds.length ? ds.map((d) => {
      const m = modeOf(d), t = d.tel || {};
      return `<tr class="click" data-id="${esc(d.id)}">
        <td><b>${esc(d.name)}</b><div class="small muted mono">${esc(d.id)}</div></td>
        <td><span class="mode-pill ${m}" style="padding:3px 9px;font-size:10.5px">${modeLabel[m]}</span>${!d.enabled ? ' <span class="badge off">DISABLED</span>' : ''}</td>
        <td>${esc(d.vehicle_reg || '—')}</td>
        <td>${esc(d.driver ? d.driver.name : '—')}</td>
        <td>${d.online ? (t.fix ? `<span class="badge ok">${t.sats} sats</span>` : '<span class="badge warn">No fix</span>') : '—'}</td>
        <td class="mono">${t.bat != null && d.online ? Math.round(t.bat) + '%' : '—'}</td>
        <td class="mono small">${esc(d.fw || '—')}</td>
        <td class="small">${d.online ? '<span style="color:#4ade80">now</span>' : esc(ago(d.last_seen))}</td>
        <td>${icon('chev')}</td></tr>`;
    }).join('') : `<tr><td colspan="9"><div class="empty">${icon('hub')}<div>No devices yet.</div></div></td></tr>`;
    $$('#tb tr[data-id]').forEach((tr) => tr.onclick = () => { location.hash = `#/devices/${tr.dataset.id}`; });
  }

  async function addDevice() {
    const drivers = await api('/drivers');
    const next = `VIGO-${String(devices().length + 1).padStart(3, '0')}`;
    modal({
      title: 'Register a ViGo hub',
      body: `<div class="grid2">
        <div class="field"><label>Device ID</label><input class="input mono" name="id" value="${next}"><span class="hint">Flashed into the firmware. Letters, numbers, - and _.</span></div>
        <div class="field"><label>Display name</label><input class="input" name="name" value="ViGo ${devices().length + 1}"></div>
        <div class="field"><label>Vehicle registration</label><input class="input" name="vehicle_reg" placeholder="MH 12 AB 1234"></div>
        <div class="field"><label>Driver</label><select class="input" name="driver_id"><option value="">— none —</option>
          ${drivers.map((d) => `<option value="${d.id}">${esc(d.name)}${d.device_id ? ` (on ${esc(d.device_id)})` : ''}</option>`).join('')}</select></div>
        <div class="field span2"><label>Notes</label><input class="input" name="notes" placeholder="Hardware revision, install location…"></div></div>`,
      actions: [{ label: 'Cancel' }, { label: 'Register', cls: 'primary', onClick: async (m) => {
        const b = formData(m);
        b.driver_id = b.driver_id ? Number(b.driver_id) : null;
        const dev = await api('/devices', { method: 'POST', body: b });
        if (b.driver_id) await api(`/devices/${dev.id}`, { method: 'PUT', body: { ...b, name: dev.name } });
        const info = await api('/server-info');
        modal({ title: `${esc(dev.name)} registered`, wide: true,
          body: `<p class="muted" style="margin-top:0">Put these lines in the firmware, then flash the ESP32. The key is shown on the device page any time.</p>
            <div class="code" id="snip">${esc(firmwareSnippet(dev, info))}</div>`,
          actions: [{ label: 'Copy', onClick: () => { copy(firmwareSnippet(dev, info)); return false; } }, { label: 'Done', cls: 'primary' }] });
      } }],
    });
  }

  render();
  const offs = [on('devices', render), on('device', render)];
  const t = setInterval(render, 5000);
  return () => { offs.forEach((f) => f()); clearInterval(t); };
}
