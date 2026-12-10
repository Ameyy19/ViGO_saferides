// Live audio playback (16-bit PCM from the hub mic, relayed by the server) and the alarm siren.
import { setAudioSink, listen } from './live.js';

let ctx = null;
export function audioCtx() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  return ctx;
}
export const audioReady = () => !!ctx && ctx.state === 'running';
export async function unlockAudio() {
  const c = audioCtx();
  if (c.state !== 'running') { try { await c.resume(); } catch {} }
  return c.state === 'running';
}
['pointerdown', 'keydown'].forEach((ev) => window.addEventListener(ev, () => { if (ctx && ctx.state !== 'running') ctx.resume(); }, { passive: true }));

// ---------------- live stream player ----------------
const players = new Map(); // deviceId -> player

class StreamPlayer {
  constructor(id, sampleRate = 8000) {
    this.id = id; this.sr = sampleRate;
    const c = audioCtx();
    this.gain = c.createGain(); this.gain.gain.value = 1.4;
    this.analyser = c.createAnalyser(); this.analyser.fftSize = 1024;
    this.hp = c.createBiquadFilter(); this.hp.type = 'highpass'; this.hp.frequency.value = 80;
    this.hp.connect(this.gain); this.gain.connect(this.analyser); this.analyser.connect(c.destination);
    this.next = 0; this.muted = false; this.level = 0; this.lastAt = 0;
    this.dc = 0;
  }
  push(pcm) {
    const c = audioCtx();
    this.lastAt = performance.now();
    if (c.state !== 'running') return;
    const f = new Float32Array(pcm.length);
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) {
      // remove DC offset (ESP32 ADC mic bias) with a slow running mean
      const v = pcm[i] / 32768;
      this.dc += (v - this.dc) * 0.0015;
      f[i] = v - this.dc;
      const a = Math.abs(f[i]); if (a > peak) peak = a;
    }
    this.level = Math.max(peak, this.level * 0.85);
    const buf = c.createBuffer(1, f.length, this.sr);
    buf.copyToChannel(f, 0);
    const src = c.createBufferSource();
    src.buffer = buf; src.connect(this.hp);
    const now = c.currentTime;
    if (this.next < now + 0.05 || this.next > now + 1.2) this.next = now + 0.25; // jitter buffer / resync
    src.start(this.next);
    this.next += buf.duration;
  }
  setVolume(v) { this.gain.gain.value = this.muted ? 0 : v; this.vol = v; }
  mute(m) { this.muted = m; this.gain.gain.value = m ? 0 : (this.vol ?? 1.4); }
  stop() { try { this.analyser.disconnect(); this.gain.disconnect(); this.hp.disconnect(); } catch {} }
}

setAudioSink((id, pcm) => { const p = players.get(id); if (p) p.push(pcm); });

export function startListening(id, sampleRate) {
  audioCtx();
  let p = players.get(id);
  if (!p) { p = new StreamPlayer(id, sampleRate || 8000); players.set(id, p); }
  p.refs = (p.refs || 0) + 1;
  listen(id, true);
  return p;
}
export function stopListening(id) {
  const p = players.get(id);
  if (!p) return;
  p.refs -= 1;
  if (p.refs <= 0) { p.stop(); players.delete(id); listen(id, false); }
}
export const player = (id) => players.get(id);

// Draws a scrolling waveform/level meter for a device stream into a canvas.
export function drawMeter(canvas, id, color = '#f87171') {
  let raf;
  const g = canvas.getContext('2d');
  const buf = new Uint8Array(1024);
  const loop = () => {
    raf = requestAnimationFrame(loop);
    const w = canvas.width = canvas.clientWidth * devicePixelRatio;
    const h = canvas.height = canvas.clientHeight * devicePixelRatio;
    g.clearRect(0, 0, w, h);
    const p = players.get(id);
    const live = p && performance.now() - p.lastAt < 1500;
    g.strokeStyle = live ? color : 'rgba(255,255,255,.15)';
    g.lineWidth = 2 * devicePixelRatio;
    g.beginPath();
    if (live) {
      p.analyser.getByteTimeDomainData(buf);
      for (let i = 0; i < buf.length; i++) {
        const x = (i / (buf.length - 1)) * w, y = h / 2 + ((buf[i] - 128) / 128) * h * 0.9;
        i ? g.lineTo(x, y) : g.moveTo(x, y);
      }
    } else { g.moveTo(0, h / 2); g.lineTo(w, h / 2); }
    g.stroke();
  };
  loop();
  return () => cancelAnimationFrame(raf);
}

// ---------------- siren ----------------
let siren = null;
export const sirenOn = () => !!siren;
export function startSiren() {
  if (siren) return;
  const c = audioCtx();
  const out = c.createGain(); out.gain.value = 0.0; out.connect(c.destination);
  out.gain.linearRampToValueAtTime(0.16, c.currentTime + 0.2);
  const o1 = c.createOscillator(); o1.type = 'sawtooth';
  const o2 = c.createOscillator(); o2.type = 'square';
  const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2400;
  o1.connect(lp); o2.connect(lp); lp.connect(out);
  // two-tone wail: 650 Hz <-> 1250 Hz
  const sweep = () => {
    if (!siren) return;
    const t = c.currentTime;
    for (const [o, k] of [[o1, 1], [o2, 1.005]]) {
      o.frequency.cancelScheduledValues(t);
      o.frequency.setValueAtTime(650 * k, t);
      o.frequency.linearRampToValueAtTime(1250 * k, t + 0.45);
      o.frequency.linearRampToValueAtTime(650 * k, t + 0.9);
    }
  };
  o1.start(); o2.start();
  siren = { o1, o2, out, timer: setInterval(sweep, 900) };
  sweep();
}
export function stopSiren() {
  if (!siren) return;
  const s = siren; siren = null;
  clearInterval(s.timer);
  const c = audioCtx();
  s.out.gain.linearRampToValueAtTime(0, c.currentTime + 0.15);
  setTimeout(() => { try { s.o1.stop(); s.o2.stop(); s.out.disconnect(); } catch {} }, 250);
}
