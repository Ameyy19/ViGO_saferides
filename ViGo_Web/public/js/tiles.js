// Base map tiles. Default = Esri (no key needed). CARTO Dark Matter is used only if a free CARTO
// basemap key is set in Settings (CARTO started requiring keys in 2026; without one its tiles show "API key required").
let cfg = null;
export async function mapConfig() {
  if (!cfg) { try { cfg = await (await fetch('/api/map-config')).json(); } catch { cfg = {}; } }
  return cfg;
}
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
export function baseLayers(name, key) {
  const esriAttr = 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors';
  if (name === 'satellite') return [L.tileLayer(`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, { attribution: 'Tiles &copy; Esri', maxZoom: 19 })];
  if (name === 'streets') return [L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; OpenStreetMap contributors', maxZoom: 19 })];
  if (key) return [L.tileLayer(`https://basemaps.cartocdn.com/rastertiles/dark_all/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(key)}`, { attribution: '&copy; OpenStreetMap &copy; CARTO', maxZoom: 20 })];
  return [
    L.tileLayer(`${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`, { attribution: esriAttr, maxZoom: 16, maxNativeZoom: 16 }),
    L.tileLayer(`${ESRI}/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 16 }),
  ];
}
// Add the dark base to a map; returns a function that swaps styles.
export async function addBase(map, name = 'dark') {
  const { carto_key } = await mapConfig();
  let layers = [];
  const set = (n) => { layers.forEach((l) => map.removeLayer(l)); layers = baseLayers(n, carto_key); layers.forEach((l) => l.addTo(map)); };
  set(name);
  return set;
}
