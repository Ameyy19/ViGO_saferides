// Leaflet helpers shared by the dashboard, alert view, history and zones pages.
import { esc, riskColor } from './util.js';
import { store } from './live.js';
import { baseLayers, mapConfig } from './tiles.js';
mapConfig();


export function makeMap(el, { zoom, center, base = 'dark', controls = true } = {}) {
  const s = store.settings || {};
  const m = L.map(el, { zoomControl: controls, attributionControl: true, preferCanvas: false })
    .setView(center || [Number(s.map_lat) || 18.5204, Number(s.map_lng) || 73.8567], zoom || Number(s.map_zoom) || 13);
  m._layers_ = {};
  setBase(m, localStorage.getItem('vigo.base') || base);
  return m;
}
export function setBase(m, name) {
  if (!['dark', 'streets', 'satellite'].includes(name)) name = 'dark';
  if (m._base) m._base.forEach((l) => m.removeLayer(l));
  m._baseName = name;
  m._base = [];
  mapConfig().then((c) => { if (m._vigoDead || m._baseName !== name) return; m._base = baseLayers(name, c.carto_key); m._base.forEach((l) => l.addTo(m)); });
  try { localStorage.setItem('vigo.base', name); } catch {}
}

export function vehicleIcon(d) {
  const mode = !d.online ? 'offline' : d.mode;
  const hdg = (d.tel && d.tel.heading) || 0;
  return L.divIcon({
    className: '', iconSize: [44, 44], iconAnchor: [22, 22],
    html: `<div class="veh ${mode}"><div class="ring"></div><div class="core"><div class="arrow" style="transform:rotate(${hdg}deg)"></div></div>
      <div class="veh-label">${esc(d.name)}</div></div>`,
  });
}

export function drawZones(m, zones, { interactive = false, onClick } = {}) {
  if (m._zones) m._zones.forEach((z) => m.removeLayer(z));
  m._zones = zones.filter((z) => z.active !== 0).map((z) => {
    const c = L.circle([z.lat, z.lng], {
      radius: z.radius_m, color: riskColor(z.risk), weight: 1.5, opacity: 0.8, fillColor: riskColor(z.risk), fillOpacity: 0.13,
      interactive, dashArray: z.risk === 'high' ? null : '4 4',
    }).addTo(m);
    c.bindTooltip(`<b>${esc(z.name)}</b><br>${esc(z.risk)} risk`, { sticky: true });
    if (onClick) c.on('click', () => onClick(z));
    return c;
  });
}

export function speedColor(v) {
  if (v < 5) return '#60a5fa';
  if (v < 25) return '#2dd4bf';
  if (v < 45) return '#22c55e';
  if (v < 60) return '#f59e0b';
  return '#ef4444';
}

// Leaflet can fire queued animation callbacks after a map is removed (page change mid-animation); ignore them.
['_onZoomTransitionEnd', 'invalidateSize', '_move', 'panTo', 'setView', 'fitBounds', '_rawPanBy', '_resetView'].forEach((n) => {
  const orig = L.Map.prototype[n];
  L.Map.prototype[n] = function (...a) { if (this._vigoDead) return this; return orig.apply(this, a); };
});
export function safeRemove(m) { if (!m || m._vigoDead) return; try { m.stop(); m.off(); m.remove(); } catch {} m._vigoDead = true; }

export const gmaps = (lat, lng) => `https://www.google.com/maps?q=${lat},${lng}`;
