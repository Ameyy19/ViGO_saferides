import { esc, icon, api, toast, $, $$, fmtDT, fmtTime, dur, dateInput, downloadCSV } from '../util.js';
import { devices } from '../live.js';
import { makeMap, drawZones, speedColor, safeRemove } from '../map.js';

const hav = (a, b) => {
  const r = Math.PI / 180, R = 6371;
  const h = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

export default function history(el, params, ctx) {
  ctx.setTitle('Trip history', 'Replay where a vehicle went');
  const ds = devices();
  let dev = ctx.query.device || (ds[0] && ds[0].id) || '';
  let pts = [], idx = 0, playing = null, mult = 8;
  el.innerHTML = `
  <div class="toolbar">
    <select class="input" id="dev" style="width:200px">${ds.map((d) => `<option value="${esc(d.id)}" ${d.id === dev ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
    <div class="seg" id="pre"><button data-h="1">1 h</button><button data-h="6">6 h</button><button data-h="today" class="on">Today</button><button data-h="24">24 h</button><button data-h="168">7 days</button></div>
    <input class="input" type="datetime-local" id="from" style="width:200px"><span class="muted">→</span><input class="input" type="datetime-local" id="to" style="width:200px">
    <button class="btn primary" id="go">${icon('search', 'sm')} Load</button>
    <span class="grow"></span><button class="btn" id="csv">${icon('download', 'sm')} CSV</button>
  </div>
  <div class="split">
    <div class="card" style="overflow:hidden"><div id="hmap" style="height:520px"></div>
      <div class="card-b"><div class="playback">
        <button class="btn icon" id="play">${icon('play', 'sm')}</button>
        <input type="range" id="scrub" min="0" max="0" value="0">
        <div class="seg" id="mult"><button data-m="1">1×</button><button data-m="8" class="on">8×</button><button data-m="32">32×</button></div>
      </div><div class="row between small" style="margin-top:8px"><span class="mono" id="ptime">—</span><span class="mono" id="pspd">—</span></div>
      <canvas class="chart" id="chart" style="margin-top:10px"></canvas></div></div>
    <div class="col" style="gap:16px">
      <div class="card"><div class="card-h"><h3>${icon('activity', 'sm')} Summary</h3></div><div class="card-b"><div class="tiles" id="stats" style="grid-template-columns:1fr 1fr"></div></div></div>
      <div class="card"><div class="card-h"><h3>${icon('gauge', 'sm')} Speed colours</h3></div><div class="card-b col small" style="gap:6px">
        ${[[0, '< 5 km/h (stopped)'], [10, '5–25 km/h'], [30, '25–45 km/h'], [50, '45–60 km/h'], [70, '> 60 km/h']].map(([v, l]) => `<div class="row"><i style="width:26px;height:5px;border-radius:3px;background:${speedColor(v)}"></i>${l}</div>`).join('')}
        <div class="row"><i style="width:12px;height:12px;border-radius:50%;background:#ef4444;border:2px solid #fff"></i>Point recorded during SOS</div></div></div>
    </div>
  </div>`;

  const map = makeMap($('#hmap'));
  api('/zones').then((z) => drawZones(map, z)).catch(() => {});
  let layer = L.layerGroup().addTo(map);
  const cursor = L.circleMarker([0, 0], { radius: 8, color: '#fff', weight: 2, fillColor: '#2dd4bf', fillOpacity: 1 });

  const setRange = (h) => {
    const to = Date.now();
    let from;
    if (h === 'today') { const d = new Date(); d.setHours(0, 0, 0, 0); from = d.getTime(); } else from = to - Number(h) * 3600000;
    $('#from').value = dateInput(from); $('#to').value = dateInput(to);
  };
  setRange('today');
  $$('#pre button').forEach((b) => b.onclick = () => { $$('#pre button').forEach((x) => x.classList.toggle('on', x === b)); setRange(b.dataset.h); load(); });
  $$('#mult button').forEach((b) => b.onclick = () => { mult = Number(b.dataset.m); $$('#mult button').forEach((x) => x.classList.toggle('on', x === b)); });
  $('#dev').onchange = (e) => { dev = e.target.value; load(); };
  $('#go').onclick = load;
  $('#csv').onclick = () => downloadCSV(`vigo-${dev}-track.csv`, pts, [['time', (p) => new Date(p.ts).toISOString()], ['lat', (p) => p.lat], ['lng', (p) => p.lng], ['speed_kmh', (p) => p.speed], ['heading', (p) => p.heading], ['mode', (p) => p.mode], ['battery', (p) => p.bat]]);

  async function load() {
    stop();
    if (!dev) return;
    const from = new Date($('#from').value).getTime(), to = new Date($('#to').value).getTime() + 59999;
    pts = (await api(`/telemetry?device=${encodeURIComponent(dev)}&from=${from}&to=${to}`)).filter((p) => p.lat != null);
    layer.clearLayers();
    idx = 0;
    $('#scrub').max = Math.max(0, pts.length - 1); $('#scrub').value = 0;
    if (!pts.length) { $('#stats').innerHTML = '<div class="muted small" style="grid-column:1/-1">No positions recorded in this range.</div>'; drawChart(); $('#ptime').textContent = '—'; $('#pspd').textContent = '—'; return; }
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (b.ts - a.ts > 120000) continue; // gap: device was off
      L.polyline([[a.lat, a.lng], [b.lat, b.lng]], { color: speedColor(b.speed || 0), weight: 4, opacity: 0.9 }).addTo(layer);
    }
    pts.filter((p) => p.mode === 'sos').forEach((p, i) => { if (i % 5 === 0) L.circleMarker([p.lat, p.lng], { radius: 5, color: '#fff', weight: 1.5, fillColor: '#ef4444', fillOpacity: 1 }).addTo(layer); });
    L.circleMarker([pts[0].lat, pts[0].lng], { radius: 7, color: '#fff', weight: 2, fillColor: '#22c55e', fillOpacity: 1 }).addTo(layer).bindTooltip(`Start · ${fmtDT(pts[0].ts)}`);
    const z = pts[pts.length - 1];
    L.circleMarker([z.lat, z.lng], { radius: 7, color: '#fff', weight: 2, fillColor: '#ef4444', fillOpacity: 1 }).addTo(layer).bindTooltip(`End · ${fmtDT(z.ts)}`);
    cursor.addTo(layer);
    map.fitBounds(pts.map((p) => [p.lat, p.lng]), { padding: [30, 30] });
    // stats
    let km = 0, moving = 0, movKm = 0, stops = 0, wasStopped = false, max = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (b.ts - a.ts > 120000) continue;
      const d = hav(a, b); km += d;
      if ((b.speed || 0) > 3) { moving += (b.ts - a.ts) / 1000; movKm += d; wasStopped = false; } else if (!wasStopped) { stops++; wasStopped = true; }
      max = Math.max(max, b.speed || 0);
    }
    const tile = (k, v) => `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div></div>`;
    $('#stats').innerHTML = tile('Distance', `${km.toFixed(2)} <small>km</small>`) + tile('Duration', dur((z.ts - pts[0].ts) / 1000)) +
      tile('Moving time', dur(moving)) + tile('Avg moving', `${moving ? (movKm / (moving / 3600)).toFixed(0) : 0} <small>km/h</small>`) +
      tile('Top speed', `${max.toFixed(0)} <small>km/h</small>`) + tile('Stops', stops) +
      tile('SOS points', pts.filter((p) => p.mode === 'sos').length) + tile('Samples', pts.length);
    seek(0);
  }

  function seek(i) {
    if (!pts.length) return;
    idx = Math.max(0, Math.min(pts.length - 1, i));
    const p = pts[idx];
    cursor.setLatLng([p.lat, p.lng]);
    cursor.setStyle({ fillColor: p.mode === 'sos' ? '#ef4444' : p.mode === 'tracking' ? '#a78bfa' : '#2dd4bf' });
    $('#scrub').value = idx;
    $('#ptime').textContent = fmtDT(p.ts);
    $('#pspd').textContent = `${(p.speed || 0).toFixed(0)} km/h · ${p.mode}`;
    drawChart();
  }
  $('#scrub').oninput = (e) => seek(Number(e.target.value));

  function stop() { if (playing) { clearInterval(playing); playing = null; } $('#play').innerHTML = icon('play', 'sm'); }
  $('#play').onclick = () => {
    if (playing) return stop();
    if (idx >= pts.length - 1) seek(0);
    $('#play').innerHTML = icon('pause', 'sm');
    let simT = pts[idx] ? pts[idx].ts : 0;
    playing = setInterval(() => {
      simT += 100 * mult;
      let j = idx;
      while (j < pts.length - 1 && pts[j + 1].ts <= simT) j++;
      if (j !== idx) { seek(j); if (!map.getBounds().contains(cursor.getLatLng())) map.panTo(cursor.getLatLng()); }
      if (j >= pts.length - 1) stop();
    }, 100);
  };

  function drawChart() {
    const c = $('#chart'); if (!c) return;
    const w = c.width = c.clientWidth * devicePixelRatio, h = c.height = c.clientHeight * devicePixelRatio;
    const g = c.getContext('2d'); g.clearRect(0, 0, w, h);
    if (pts.length < 2) return;
    const max = Math.max(40, ...pts.map((p) => p.speed || 0));
    const t0 = pts[0].ts, t1 = pts[pts.length - 1].ts || t0 + 1;
    const X = (t) => ((t - t0) / (t1 - t0 || 1)) * w, Y = (v) => h - (v / max) * (h - 14 * devicePixelRatio) - 2;
    g.strokeStyle = 'rgba(255,255,255,.06)'; g.lineWidth = 1;
    for (let v = 0; v <= max; v += 20) { g.beginPath(); g.moveTo(0, Y(v)); g.lineTo(w, Y(v)); g.stroke(); }
    // SOS shading
    g.fillStyle = 'rgba(239,68,68,.18)';
    pts.forEach((p, i) => { if (p.mode === 'sos' && pts[i + 1]) g.fillRect(X(p.ts), 0, Math.max(1, X(pts[i + 1].ts) - X(p.ts)), h); });
    g.beginPath(); g.strokeStyle = '#2dd4bf'; g.lineWidth = 1.5 * devicePixelRatio;
    pts.forEach((p, i) => { const x = X(p.ts), y = Y(p.speed || 0); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke();
    const p = pts[idx];
    g.strokeStyle = '#fff'; g.beginPath(); g.moveTo(X(p.ts), 0); g.lineTo(X(p.ts), h); g.stroke();
    g.fillStyle = '#7d8b9d'; g.font = `${10 * devicePixelRatio}px Inter`; g.fillText(`${max.toFixed(0)} km/h`, 4, 11 * devicePixelRatio);
  }
  $('#chart').onclick = (e) => {
    if (!pts.length) return;
    const r = e.target.getBoundingClientRect(), f = (e.clientX - r.left) / r.width;
    const t = pts[0].ts + f * (pts[pts.length - 1].ts - pts[0].ts);
    let j = 0; while (j < pts.length - 1 && pts[j].ts < t) j++;
    seek(j);
  };

  setTimeout(() => { map.invalidateSize(); load(); }, 50);
  return () => { stop(); safeRemove(map); };
}
