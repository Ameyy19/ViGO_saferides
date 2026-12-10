// Phone <-> ViGo hub over Bluetooth Low Energy (Web Bluetooth, Chrome on Android).
// GATT layout (the firmware implements the same UUIDs - see docs/PROTOCOL.md):
//   service  a1f0c0de-0001-4c5e-9a1b-76669f000001
//   INFO     a1f0c0de-0002-...  read    JSON {id,name,veh,fw}
//   STATUS   a1f0c0de-0003-...  notify  JSON {m,s,net,gps,lat,lng,spd,hdg,sats,bat,btn}
//   CMD      a1f0c0de-0004-...  write   JSON {c:"sos",silent,rider} | {c:"hello",rider} | {c:"wifi",ssid,pass,host,port,tls} | {c:"locate"}
export const UUID = {
  service: 'a1f0c0de-0001-4c5e-9a1b-76669f000001',
  info: 'a1f0c0de-0002-4c5e-9a1b-76669f000001',
  status: 'a1f0c0de-0003-4c5e-9a1b-76669f000001',
  cmd: 'a1f0c0de-0004-4c5e-9a1b-76669f000001',
};
const enc = new TextEncoder(), dec = new TextDecoder();
const subs = new Set();
export const ble = { supported: !!(navigator.bluetooth), device: null, info: null, status: null, connected: false, cmd: null };
export const onBle = (fn) => { subs.add(fn); return () => subs.delete(fn); };
const emit = () => subs.forEach((f) => { try { f(ble); } catch (e) { console.error(e); } });

export async function connectHub() {
  if (!navigator.bluetooth) throw new Error('Bluetooth needs Chrome on Android over HTTPS');
  const device = await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: 'ViGo' }, { services: [UUID.service] }], optionalServices: [UUID.service] });
  ble.device = device;
  device.addEventListener('gattserverdisconnected', () => { ble.connected = false; ble.cmd = null; emit(); reconnect(device); });
  await attach(device);
  return ble.info;
}
async function attach(device) {
  const server = await device.gatt.connect();
  const svc = await server.getPrimaryService(UUID.service);
  ble.info = JSON.parse(dec.decode(await (await svc.getCharacteristic(UUID.info)).readValue()));
  ble.cmd = await svc.getCharacteristic(UUID.cmd);
  const st = await svc.getCharacteristic(UUID.status);
  st.addEventListener('characteristicvaluechanged', (e) => {
    try { ble.status = { ...JSON.parse(dec.decode(e.target.value)), at: Date.now() }; emit(); } catch {}
  });
  await st.startNotifications();
  try { ble.status = { ...JSON.parse(dec.decode(await st.readValue())), at: Date.now() }; } catch {}
  ble.connected = true;
  emit();
}
let retrying = false;
async function reconnect(device) {
  if (retrying) return; retrying = true;
  for (let i = 0; i < 20 && !ble.connected && ble.device === device; i++) {
    await new Promise((r) => setTimeout(r, 2000 + i * 500));
    try { await attach(device); } catch {}
  }
  retrying = false;
}
export async function sendHub(obj) {
  if (!ble.cmd) return false;
  const data = enc.encode(JSON.stringify(obj));
  if (ble.cmd.writeValueWithResponse) await ble.cmd.writeValueWithResponse(data); else await ble.cmd.writeValue(data);
  return true;
}
export function disconnectHub() { const d = ble.device; ble.device = null; if (d && d.gatt.connected) d.gatt.disconnect(); ble.connected = false; emit(); }
