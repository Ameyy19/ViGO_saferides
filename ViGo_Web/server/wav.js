// Minimal streaming WAV writer (PCM 16-bit mono). Header sizes are patched on close.
const fs = require('fs');
const crypto = require('crypto');

function header(sampleRate, dataBytes) {
  const b = Buffer.alloc(44);
  b.write('RIFF', 0); b.writeUInt32LE(36 + dataBytes, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sampleRate, 24); b.writeUInt32LE(sampleRate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(dataBytes, 40);
  return b;
}

class WavWriter {
  constructor(file, sampleRate) {
    this.file = file; this.sampleRate = sampleRate; this.bytes = 0;
    this.fd = fs.openSync(file, 'w');
    fs.writeSync(this.fd, header(sampleRate, 0));
  }
  write(pcm) {
    if (this.fd == null) return;
    const n = pcm.length - (pcm.length % 2);
    if (n <= 0) return;
    fs.writeSync(this.fd, pcm, 0, n);
    this.bytes += n;
  }
  close() {
    if (this.fd == null) return null;
    fs.writeSync(this.fd, header(this.sampleRate, this.bytes), 0, 44, 0);
    fs.closeSync(this.fd); this.fd = null;
    const sha = crypto.createHash('sha256').update(fs.readFileSync(this.file)).digest('hex');
    return { bytes: this.bytes, duration: this.bytes / 2 / this.sampleRate, sha256: sha };
  }
}

module.exports = { WavWriter };
