// Live store: one WebSocket to the server, device states, recent events, pub/sub.
const subs = new Map(); // topic -> Set<fn>
export const store = { devices: new Map(), events: [], connected: false, serverSkew: 0, user: null, settings: {} };
let ws = null, retry = 0, closedByUs = false, audioSink = null;

export function on(topic, fn) {
  if (!subs.has(topic)) subs.set(topic, new Set());
  subs.get(topic).add(fn);
  return () => subs.get(topic).delete(fn);
}
export function emit(topic, data) { (subs.get(topic) || []).forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } }); }
export const setAudioSink = (fn) => { audioSink = fn; };
export function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }

const listening = new Set();
export function listen(deviceId, onOff) {
  if (onOff) listening.add(deviceId); else listening.delete(deviceId);
  send({ t: 'listen', device: deviceId, on: !!onOff });
}

export function connect() {
  closedByUs = false;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws/live`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    retry = 0; store.connected = true; emit('link', true);
    for (const d of listening) send({ t: 'listen', device: d, on: true });
  };
  ws.onclose = () => {
    store.connected = false; emit('link', false);
    if (!closedByUs) setTimeout(connect, Math.min(8000, 800 * 2 ** retry++));
  };
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') {
      const u8 = new Uint8Array(e.data);
      const n = u8[0];
      const id = new TextDecoder().decode(u8.subarray(1, 1 + n));
      const pcm = new Int16Array(e.data.slice(1 + n, 1 + n + ((u8.length - 1 - n) & ~1)));
      if (audioSink) audioSink(id, pcm);
      return;
    }
    const m = JSON.parse(e.data);
    switch (m.t) {
      case 'snapshot':
        store.devices.clear();
        for (const d of m.devices) if (d) store.devices.set(d.id, d);
        store.serverSkew = m.now - Date.now();
        emit('devices'); emit('incidents');
        break;
      case 'device':
        if (m.device) { store.devices.set(m.device.id, m.device); emit('device', m.device); emit('devices'); }
        break;
      case 'device_removed': store.devices.delete(m.id); emit('devices'); break;
      case 'tel': {
        const d = store.devices.get(m.id);
        if (d) {
          d.tel = m.tel; d.mode = m.mode; d.zone = m.zone; d.audio_live = m.audio_live; d.last_seen = m.last_seen; d.online = true;
          emit('tel', d);
        }
        break;
      }
      case 'countdown': {
        const d = store.devices.get(m.id);
        if (d) { d.sos_countdown = m.remaining; emit('tel', d); }
        break;
      }
      case 'event':
        store.events.unshift(m.event);
        if (store.events.length > 200) store.events.length = 200;
        emit('event', m.event);
        break;
      case 'incident': emit('incident', m); emit('incidents'); break;
      case 'incident_note': emit('incident_note', m); break;
      case 'recording': emit('recording', m); break;
      case 'cmd_ack': emit('cmd_ack', m); break;
      case 'zones': emit('zones'); break;
      case 'police': emit('police', m); break;
      case 'phone': emit('phone', m); break;
      case 'settings': emit('settings'); break;
    }
  };
}
export function disconnect() { closedByUs = true; if (ws) ws.close(); }

export const devices = () => [...store.devices.values()];
export const openIncidents = () => devices().filter((d) => d.incident).map((d) => ({ ...d.incident, device: d }));
