#!/usr/bin/env node
// ViGo-1 device simulator. Speaks exactly the protocol the ESP32 firmware uses
// (docs/PROTOCOL.md), so the panel can be tested before the hardware is connected.
//
//   npm run sim                      (connects to localhost:8080 as VIGO-001)
//   node tools/simulator.js --host 192.168.1.20 --port 8080 --id VIGO-001 --key vigo-dev-key-001
//
// Keys:  s = hold SOS button 3 s   c = short press (cancelled)   i = impact
//        g = toggle GPS fix        b = drain battery              p = power cut (vehicle supply)
//        r = reconnect             q = quit
const WebSocket = require('ws');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const HOST = arg('host', 'localhost');
const PORT = arg('port', '8080');
const ID = arg('id', 'VIGO-001');
const KEY = arg('key', 'vigo-dev-key-001');
const AUTO = process.argv.includes('--auto');
const SR = 8000;
const FRAME = 512; // samples per audio frame (64 ms)

// Loop through central Pune, passing the sample risk zones
const ROUTE = [
  [18.5204, 73.8567], [18.5172, 73.8561], [18.5158, 73.8560], [18.5166, 73.8612], [18.5180, 73.8650],
  [18.5221, 73.8700], [18.5262, 73.8731], [18.5286, 73.8744], [18.5318, 73.8690], [18.5330, 73.8620],
  [18.5322, 73.8540], [18.5304, 73.8467], [18.5262, 73.8462], [18.5230, 73.8480], [18.5214, 73.8525],
];

const st = {
  mode: 'normal', seg: 0, t: 0, speed: 0, target: 30, stopUntil: 0, fix: true,
  bat: 96, vin: true, up: 0, holding: null, impact: false, ws: null, audioTimer: null, phase: 0, hdg: 0,
  info: { name: 'ViGo 1', vehicle: '', driver: '' }, silent: false, rider: null,
};

const log = (...a) => console.log(new Date().toLocaleTimeString(), '·', ...a);
const send = (o) => { if (st.ws && st.ws.readyState === 1) st.ws.send(JSON.stringify(o)); };

function dist(a, b) {
  const r = Math.PI / 180, R = 6371000;
  const h = Math.sin((b[0] - a[0]) * r / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin((b[1] - a[1]) * r / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function bearing(a, b) {
  const r = Math.PI / 180;
  const y = Math.sin((b[1] - a[1]) * r) * Math.cos(b[0] * r);
  const x = Math.cos(a[0] * r) * Math.sin(b[0] * r) - Math.sin(a[0] * r) * Math.cos(b[0] * r) * Math.cos((b[1] - a[1]) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

function step(dt) {
  const now = Date.now();
  if (now < st.stopUntil) st.target = 0;
  else if (Math.random() < 0.01) { st.stopUntil = now + 4000 + Math.random() * 8000; }
  else if (Math.random() < 0.05) st.target = 15 + Math.random() * 35;
  st.speed += Math.max(-8, Math.min(5, st.target - st.speed)) * dt;
  st.speed = Math.max(0, st.speed);
  let move = (st.speed / 3.6) * dt;
  while (move > 0) {
    const a = ROUTE[st.seg], b = ROUTE[(st.seg + 1) % ROUTE.length];
    const L = dist(a, b), left = L * (1 - st.t);
    if (move < left) { st.t += move / L; move = 0; }
    else { move -= left; st.seg = (st.seg + 1) % ROUTE.length; st.t = 0; }
  }
  const a = ROUTE[st.seg], b = ROUTE[(st.seg + 1) % ROUTE.length];
  st.hdg = bearing(a, b);
  return [a[0] + (b[0] - a[0]) * st.t, a[1] + (b[1] - a[1]) * st.t];
}

function telemetry() {
  st.up += 1;
  const [lat, lng] = step(1);
  if (!st.vin) st.bat = Math.max(0, st.bat - 0.05);
  else if (st.bat < 100) st.bat = Math.min(100, st.bat + 0.02);
  const n = () => (Math.random() - 0.5) * 0.06;
  let ax = n(), ay = n() + (st.speed > 1 ? 0.05 : 0), az = 1 + n();
  if (st.impact) { ax = 2.6; ay = -1.4; az = 1.9; st.impact = false; }
  send({
    t: 'tel', mode: st.mode, silent: st.mode === 'sos' && st.silent ? 1 : 0,
    lat: +lat.toFixed(6), lng: +lng.toFixed(6), fix: st.fix ? 1 : 0, sats: st.fix ? 8 + Math.round(Math.random() * 3) : 0,
    hdop: st.fix ? +(0.8 + Math.random() * 0.6).toFixed(2) : 99.9, spd: +st.speed.toFixed(1), hdg: Math.round(st.hdg), alt: 560,
    bat: +st.bat.toFixed(1), chg: st.vin && st.bat < 100 ? 1 : 0, vin: st.vin ? 1 : 0,
    rssi: -50 - Math.round(Math.random() * 12), up: st.up, heap: 182000 + Math.round(Math.random() * 4000),
    ax: +ax.toFixed(3), ay: +ay.toFixed(3), az: +az.toFixed(3), tilt: +(Math.random() * 3).toFixed(1), temp: 34.5,
    btn: 1, mic: st.mode === 'normal' ? 0 : 1,
    hw: { oled: 1, mpu: 1, gps: 1, fuel: 1 },
  });
}

// --- audio: cabin noise + engine hum + a voice-like warble, 16-bit PCM @ 8 kHz ---
function audioFrame() {
  const buf = Buffer.alloc(FRAME * 2);
  let pink = 0;
  for (let i = 0; i < FRAME; i++) {
    st.phase += 1 / SR;
    const t = st.phase;
    pink = 0.97 * pink + 0.03 * (Math.random() * 2 - 1);
    const hum = 0.18 * Math.sin(2 * Math.PI * 95 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.3 * t));
    const syll = Math.max(0, Math.sin(2 * Math.PI * 2.2 * t)) * (Math.sin(2 * Math.PI * 0.25 * t) > 0 ? 1 : 0);
    const f0 = 180 + 40 * Math.sin(2 * Math.PI * 1.3 * t);
    const voice = syll * 0.22 * (Math.sin(2 * Math.PI * f0 * t) + 0.5 * Math.sin(2 * Math.PI * f0 * 3 * t) + 0.25 * Math.sin(2 * Math.PI * f0 * 5 * t));
    const v = Math.max(-1, Math.min(1, pink * 0.9 + hum + voice));
    buf.writeInt16LE(Math.round(v * 12000), i * 2);
  }
  return buf;
}
function audio(on) {
  if (on && !st.audioTimer) {
    log('🎙  mic streaming ON');
    st.audioTimer = setInterval(() => { if (st.ws && st.ws.readyState === 1) st.ws.send(audioFrame(), { binary: true }); }, (FRAME / SR) * 1000);
  } else if (!on && st.audioTimer) {
    clearInterval(st.audioTimer); st.audioTimer = null; log('🎙  mic streaming OFF');
  }
}

function setMode(m) {
  if (st.mode === m) return;
  st.mode = m;
  log(`mode → ${m.toUpperCase()}`);
  audio(m !== 'normal');
}

function holdSOS(full) {
  if ((st.mode === 'sos' && !st.silent) || st.holding) return;
  log(full ? 'SOS button held…' : 'SOS button tapped (short)…');
  let rem = 3;
  send({ t: 'sos', state: 'countdown', remaining: rem });
  st.holding = setInterval(() => {
    rem -= 1;
    if (!full && rem === 2) {
      clearInterval(st.holding); st.holding = null;
      send({ t: 'sos', state: 'cancelled' }); log('released before 3 s → cancelled'); return;
    }
    if (rem > 0) send({ t: 'sos', state: 'countdown', remaining: rem });
    else {
      clearInterval(st.holding); st.holding = null;
      st.silent = false; setMode('sos');
      send({ t: 'sos', state: 'triggered', trigger: 'button' });
      log('🚨 SOS TRIGGERED — waiting for acknowledgement from the panel');
    }
  }, 1000);
}

function onCommand(c) {
  log(`⇐ command: ${c.cmd}`, Object.keys(c.args || {}).length ? JSON.stringify(c.args) : '');
  let ok = true, msg;
  switch (c.cmd) {
    case 'ack_sos':
      if (st.mode === 'sos') { setMode('normal'); st.silent = false; send({ t: 'sos', state: 'cleared', mode: 'normal' }); }
      break;
    case 'sos_remote': {
      const silent = !!(c.args && c.args.silent);
      if (st.mode === 'sos' && st.silent && !silent) { st.silent = false; log('🚨 SOS escalated from silent to LOUD'); }
      else if (st.mode !== 'sos') { st.silent = silent; setMode('sos'); }
      send({ t: 'sos', state: 'triggered', trigger: 'remote', silent: st.silent ? 1 : 0 });
      log(st.silent ? '🤫 SILENT SOS from passenger app — no buzzer, OLED shows normal screen, mic streaming' : '🚨 SOS from passenger app — buzzer + LED + OLED "SOS INITIATED"');
      break;
    }
    case 'rider': log(c.args.on ? `📱 passenger ${c.args.name} on board (OLED: "Passenger linked")` : `📱 passenger ${c.args.name} left`); break;
    case 'track_start':
      if (st.mode === 'sos') { ok = false; msg = 'in SOS'; } else { setMode('tracking'); send({ t: 'mode', mode: 'tracking' }); }
      break;
    case 'track_stop':
      if (st.mode === 'tracking') { setMode('normal'); send({ t: 'mode', mode: 'normal' }); }
      break;
    case 'set_info': st.info = { ...st.info, ...c.args }; log(`OLED info → ${st.info.name} · ${st.info.vehicle} · ${st.info.driver}`); break;
    case 'locate': log('🔊 locate beep'); break;
    case 'buzzer_test': log('🔊 buzzer test pattern'); break;
    case 'reboot':
      send({ t: 'cmd_ack', id: c.id, cmd: c.cmd, ok: true });
      log('rebooting…'); audio(false);
      setTimeout(() => { st.ws && st.ws.close(); }, 200);
      return;
    default: ok = false; msg = 'unknown';
  }
  send({ t: 'cmd_ack', id: c.id, cmd: c.cmd, ok, msg });
}

let telTimer = null, booted = false;
function connect() {
  const url = `ws://${HOST}:${PORT}/ws/device?id=${encodeURIComponent(ID)}&key=${encodeURIComponent(KEY)}`;
  log(`connecting ${url}`);
  const ws = new WebSocket(url);
  st.ws = ws;
  ws.on('open', () => {
    log('✅ connected');
    send({ t: 'hello', fw: 'sim-1.0.0', sr: SR, bits: 16, mode: st.mode, boot: booted ? 'reconnect' : 'power_on', caps: { audio: 1, gps: 1, mpu: 1, oled: 1 } });
    booted = true;
    clearInterval(telTimer); telTimer = setInterval(telemetry, 1000);
    if (st.mode !== 'normal') audio(true);
  });
  ws.on('message', (d, bin) => {
    if (bin) return;
    const m = JSON.parse(String(d));
    if (m.t === 'welcome') { st.info = m.info || st.info; log(`welcome · ${st.info.name} · ${st.info.vehicle} · driver ${st.info.driver || '—'}`); }
    else if (m.t === 'cmd') onCommand(m);
    else if (m.t === 'error') log('server error:', m.error);
  });
  ws.on('close', (code) => {
    clearInterval(telTimer); audio(false);
    log(`disconnected (${code}) — retrying in 3 s`);
    setTimeout(connect, 3000);
  });
  ws.on('error', (e) => log('socket error:', e.message));
}

connect();

if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', (k) => {
    const c = String(k);
    if (c === 'q' || c === '\u0003') process.exit(0);
    if (c === 's') holdSOS(true);
    if (c === 'c') holdSOS(false);
    if (c === 'i') { st.impact = true; log('💥 impact spike'); }
    if (c === 'g') { st.fix = !st.fix; log(`GPS fix ${st.fix ? 'restored' : 'lost'}`); send({ t: 'evt', kind: st.fix ? 'gps_fix' : 'gps_lost', msg: st.fix ? 'GPS fix acquired' : 'GPS fix lost' }); }
    if (c === 'b') { st.bat = 15; log('battery → 15%'); }
    if (c === 'p') { st.vin = !st.vin; log(`vehicle supply ${st.vin ? 'restored' : 'cut — on backup battery'}`); send({ t: 'evt', kind: st.vin ? 'power_restored' : 'power_lost', msg: st.vin ? 'Vehicle power restored' : 'Vehicle power lost — running on backup battery' }); }
    if (c === 'r') { st.ws && st.ws.close(); }
  });
  console.log('\n  keys: [s] SOS hold 3s  [c] short press  [i] impact  [g] GPS fix  [b] low battery  [p] power cut  [r] reconnect  [q] quit\n');
}
if (AUTO) setTimeout(() => holdSOS(true), 15000);
