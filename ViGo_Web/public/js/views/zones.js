import { esc, icon, api, toast, $, $$, modal, formData, riskBadge, confirmBox } from '../util.js';
import { store, on } from '../live.js';
import { makeMap, drawZones, safeRemove } from '../map.js';

export default function zonesView(el, params, ctx) {
  ctx.setTitle('Risk zones', 'Green / orange / red areas shown on the live map');
  const canOp = store.user.role !== 'viewer';
  let zones = [], placing = false;
  if (canOp) ctx.actions(`<button class="btn primary" id="new">${icon('plus', 'sm')} New zone</button>`).querySelector('#new').onclick = () => {
    placing = true; $('#hint').classList.remove('hidden'); $('#zmap').style.cursor = 'crosshair';
  };
  el.innerHTML = `
  <div class="split">
    <div class="card" style="overflow:hidden;position:relative"><div id="zmap" style="height:calc(100vh - 170px);min-height:460px"></div>
      <div id="hint" class="hidden glass" style="position:absolute;top:12px;left:50%;transform:translateX(-50%);z-index:600;padding:8px 14px;border-radius:10px">${icon('target', 'sm')} Click on the map to place the zone centre</div></div>
    <div class="card"><div class="card-h"><h3>${icon('zone', 'sm')} Zones</h3><span class="grow"></span><span class="small muted" id="cnt"></span></div>
      <div id="list"></div>
      <div class="card-b small muted" style="border-top:1px solid var(--line)">Entering a high-risk zone raises a warning in the logs and on screen. Each SOS records the zone it started in. Zone colour flags past risk for extra attention; it does not predict a crime.</div></div>
  </div>`;
  const map = makeMap($('#zmap'));
  setTimeout(() => map.invalidateSize(), 60);

  async function load() {
    zones = await api('/zones');
    drawZones(map, zones, { interactive: true, onClick: (z) => canOp && edit(z) });
    $('#cnt').textContent = `${zones.length}`;
    $('#list').innerHTML = zones.map((z) => `<div class="row" style="padding:12px 16px;border-bottom:1px solid var(--line);cursor:pointer" data-id="${z.id}">
      <div class="grow"><div style="font-weight:700">${esc(z.name)} ${z.active ? '' : '<span class="badge off">OFF</span>'}</div><div class="small muted">${Math.round(z.radius_m)} m radius${z.notes ? ' · ' + esc(z.notes) : ''}</div></div>${riskBadge(z.risk)}</div>`).join('')
      || '<div class="empty">No zones yet.</div>';
    $$('#list [data-id]').forEach((r) => r.onclick = () => {
      const z = zones.find((x) => String(x.id) === r.dataset.id);
      map.setView([z.lat, z.lng], 15);
      if (canOp) edit(z);
    });
  }

  map.on('click', (e) => {
    if (!placing) return;
    placing = false; $('#hint').classList.add('hidden'); $('#zmap').style.cursor = '';
    edit({ lat: e.latlng.lat, lng: e.latlng.lng, radius_m: 300, risk: 'moderate', active: 1 });
  });

  function edit(z) {
    const preview = L.circle([z.lat, z.lng], { radius: z.radius_m, color: '#fff', weight: 1, dashArray: '3 3', fill: false }).addTo(map);
    const m = modal({
      title: z.id ? `Edit zone · ${esc(z.name)}` : 'New risk zone',
      body: `<div class="grid2">
        <div class="field span2"><label>Name</label><input class="input" name="name" value="${esc(z.name || '')}" placeholder="e.g. Station road underpass"></div>
        <div class="field"><label>Risk level</label><select class="input" name="risk">${['low', 'moderate', 'high'].map((r) => `<option ${z.risk === r ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
        <div class="field"><label>Radius (m)</label><input class="input" type="number" name="radius_m" value="${Math.round(z.radius_m)}" min="30" max="20000" step="10"></div>
        <div class="field"><label>Latitude</label><input class="input mono" name="lat" value="${Number(z.lat).toFixed(6)}"></div>
        <div class="field"><label>Longitude</label><input class="input mono" name="lng" value="${Number(z.lng).toFixed(6)}"></div>
        <div class="field span2"><label>Notes</label><input class="input" name="notes" value="${esc(z.notes || '')}" placeholder="Why this zone is rated this way"></div>
        <label class="check span2"><input type="checkbox" name="active" ${z.active ? 'checked' : ''}> Active</label></div>`,
      actions: [
        ...(z.id ? [{ label: `${icon('trash', 'sm')} Delete`, cls: 'ghost', onClick: async () => {
          if (!await confirmBox('Delete zone?', esc(z.name), 'Delete')) return false;
          await api(`/zones/${z.id}`, { method: 'DELETE' }); toast('Zone deleted', 'ok');
        } }] : []),
        { label: 'Cancel' },
        { label: z.id ? 'Save' : 'Create', cls: 'primary', onClick: async (mm) => {
          const b = formData(mm);
          if (z.id) await api(`/zones/${z.id}`, { method: 'PUT', body: b }); else await api('/zones', { method: 'POST', body: b });
          toast('Zone saved', 'ok');
        } },
      ],
    });
    const upd = () => {
      const f = formData(m.el);
      const ll = [Number(f.lat), Number(f.lng)];
      if (isFinite(ll[0]) && isFinite(ll[1])) preview.setLatLng(ll);
      preview.setRadius(Number(f.radius_m) || 30);
    };
    $$('input', m.el).forEach((i) => i.addEventListener('input', upd));
    const obs = new MutationObserver(() => { if (!document.body.contains(m.el)) { map.removeLayer(preview); obs.disconnect(); } });
    obs.observe(document.body, { childList: true });
  }

  load();
  const off = on('zones', load);
  return () => { off(); safeRemove(map); };
}
