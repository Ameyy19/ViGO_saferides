const http = require('http');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');
const os = require('os');

const { run, get, hashPassword } = require('./db');
const { userFromReq } = require('./auth');
const hub = require('./hub');
const api = require('./api');
const rider = require('./rider');
const notify = require('./notify');

const PORT = Number(process.env.PORT) || 8080;

if (process.argv.includes('--reset-admin')) {
  const u = get("SELECT id FROM users WHERE username = 'admin'");
  if (u) run('UPDATE users SET pass_hash = ?, active = 1, role = ? WHERE id = ?', hashPassword('vigo@123'), 'admin', u.id);
  else run('INSERT INTO users(username, name, role, pass_hash, created_at) VALUES (?,?,?,?,?)', 'admin', 'Administrator', 'admin', hashPassword('vigo@123'), Date.now());
  console.log('admin password reset to vigo@123');
  process.exit(0);
}

const app = express();
app.set('trust proxy', process.env.TRUST_PROXY ? (Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY) : 'loopback');
app.use(express.json({ limit: '1mb' }));
app.get('/api/map-config', (req, res) => res.json({ carto_key: require('./db').getSettings().carto_key || '' }));
app.use('/api/rider', rider.riderApi);
app.use('/api/circle', rider.circleApi);
app.use('/api/portal', rider.portalApi);
app.use('/api/police', rider.policeApi);
app.use('/api', api);
app.use('/vendor/leaflet', express.static(path.join(__dirname, '..', 'node_modules', 'leaflet', 'dist')));
app.use(express.static(path.join(__dirname, '..', 'public')));
const page = (f) => (req, res) => res.sendFile(path.join(__dirname, '..', 'public', f));
app.get(['/t/:token', '/p/:token'], page('portal/index.html'));
app.get('/c/:code', page('c/index.html'));
app.get(/^\/app(\/.*)?$/, page('app/index.html'));
app.get(/^\/(?!api|ws|vendor|app|t\/|p\/|c\/).*/, page('index.html'));

const server = http.createServer(app);
const deviceWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
const liveWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

function alive(ws) { ws._dead = false; ws.on('pong', () => { ws._dead = false; }); ws.on('message', () => { ws._dead = false; }); }

server.on('upgrade', (req, socket, head) => {
  const p = (req.url || '').split('?')[0];
  if (p === '/ws/device') {
    deviceWss.handleUpgrade(req, socket, head, (ws) => { alive(ws); hub.handleDevice(ws, req); });
  } else if (p === '/ws/live') {
    const user = userFromReq(req);
    if (!user) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
    liveWss.handleUpgrade(req, socket, head, (ws) => { alive(ws); hub.addBrowser(ws, user); });
  } else if (p === '/ws/rider') {
    liveWss.handleUpgrade(req, socket, head, (ws) => { alive(ws); rider.riderSocket(ws, req); });
  } else if (p === '/ws/portal') {
    liveWss.handleUpgrade(req, socket, head, (ws) => { alive(ws); rider.portalSocket(ws, req); });
  } else socket.destroy();
});

// keep-alive pings so dead Wi-Fi links are noticed
setInterval(() => {
  for (const wss of [deviceWss, liveWss]) {
    for (const ws of wss.clients) {
      if (ws._dead) { ws.terminate(); continue; }
      ws._dead = true; ws.ping();
    }
  }
}, 10000);

notify.telegramConfigure().then((u) => { if (u) console.log(`  Telegram bot : @${u}`); });

server.listen(PORT, () => {   // no host: IPv6 + IPv4 where available, so 'localhost' works either way
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) for (const n of list || []) if (n.family === 'IPv4' && !n.internal) ips.push(n.address);
  console.log('\n  ViGo Command Centre is running');
  console.log(`  Admin panel : http://localhost:${PORT}`);
  console.log(`  Passenger app: http://localhost:${PORT}/app  (use the HTTPS tunnel URL on your phone)`);
  for (const ip of ips) console.log(`  Devices use : ws://${ip}:${PORT}/ws/device`);
  console.log('  First login : admin / vigo@123  (change it in Settings)\n');
});

const stop = () => { hub.shutdown(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
