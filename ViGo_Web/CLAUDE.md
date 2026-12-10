# ViGo SafeRide — Command Centre, passenger app, family portal (Node.js)

ViGo is a vehicle location tracking + SOS system (VLTD) for auto-rickshaws / cabs in India, built by Steve (founder, final-year engineering student). This folder is the **server + all web front-ends**. The ESP32 hub firmware lives in the sibling folder `../ViGo_ESP32` (it has its own CLAUDE.md).

## Architecture

```
ViGo hub (ESP32) ──WebSocket /ws/device──┐
Passenger app (PWA, /app) ──REST + /ws/rider──┤
Admin panel (/) ──REST + /ws/live──────────────┼── server/ (Express + ws + SQLite)
Family tracking page (/t/<token>) ──/ws/portal─┤
Police packet (/p/<token>, DEMO) ──/ws/portal──┘
Phone ⇄ hub also talk directly over Bluetooth LE (Web Bluetooth, Android Chrome only).
```

- `server/index.js` – HTTP + WebSocket upgrade routing, static files, page routes. Listens on PORT (default 8080).
- `server/hub.js` – device connections, live state, SOS/incident lifecycle, silent SOS, tracking mode, audio relay + WAV recording (SHA-256), rule alerts (over-speed, zones, battery, impact), viewers (rider/portal/police sockets), BLE relay.
- `server/api.js` – admin REST API (cookie session, roles admin/operator/viewer).
- `server/rider.js` – passenger app API (`/api/rider`), safety-circle invites (`/api/circle`), family portal (`/api/portal`), police packet (`/api/police`), share links.
- `server/notify.js` – free automatic alerts to emergency contacts: Web Push (VAPID keys auto-generated in settings) + optional Telegram bot (long polling, live location).
- `server/db.js` – SQLite via built-in `node:sqlite` (Node ≥ 22.5), better-sqlite3 fallback. Data in `data/vigo.db`, audio in `data/recordings/`.
- `public/` – admin panel (vanilla ES modules, no build step), `public/app/` passenger PWA (+ `ble.js`, `sw.js`), `public/portal/` family + police pages, `public/c/` circle invite + push service worker, `public/js/tiles.js` map tiles.
- `tools/simulator.js` – virtual ViGo-1 hub speaking the exact device protocol (keys: s SOS hold, c short press, i impact, g GPS, b battery, p power cut, r reconnect, q quit).
- `docs/PROTOCOL.md` – hub ↔ server protocol and BLE GATT spec. **Firmware and server must stay in sync with this file.**

## Run

```bash
npm install
npm start              # admin http://localhost:8080  (admin / vigo@123)
npm run sim            # optional virtual hub VIGO-001 (stop it before the real hub connects: same ID)
npm run tunnel         # cloudflared quick tunnel -> https://xxx.trycloudflare.com (URL changes each run)
npm run reset-admin
```
Seed data: device `VIGO-001` key `vigo-dev-key-001`, driver Ramesh Patil, 3 sample risk zones in Pune.

## Product decisions (keep these)

- SOS from hub button (hold 3 s) or app; **only an operator acknowledgement ends an SOS** (survives hub reboot).
- **Silent SOS** (app only): hub stays quiet and keeps its normal OLED screen, mic still streams; admin alarm is purple with "don't call the driver"; family told "don't call them". Hub button escalates silent → loud.
- **112 / police is DEMO ONLY**: nothing dials 112 or sends data to ERSS/police. App 112 screens and the Police desk are labelled DEMO.
- **No SMS** (user's choice). Contacts are alerted via Web Push + optional Telegram. WhatsApp is only used to send the one-time invite link.
- Map tiles: Esri dark gray (no key). CARTO needs a key since 2026 (optional setting `carto_key`).
- Passenger app is a PWA (Android Chrome install). Bluetooth needs Android Chrome over HTTPS; iPhone works without BLE.

## Current status / open issues (as of 2026-12-10)

1. **OPEN – server not answering through the tunnel.** cloudflared logs show requests reaching it and being forwarded to `http://127.0.0.1:8080`, then `Incoming request ended abruptly: context canceled` (origin never answered; earlier a Cloudflare 524). `lsof -i :8080` showed one node server listening (IPv4). Next steps: restart `npm start`, check `curl -v http://127.0.0.1:8080/app/` and `/api/map-config` locally, check whether the event loop is blocked or the request hangs (add request logging), then retest via the tunnel. Note the project sits in iCloud-synced ~/Documents.
2. Recent fixes: `server.listen(PORT)` with no host (IPv4+IPv6); tunnel script uses 127.0.0.1.
3. Not yet tested on real devices: Web Push delivery to phones, Telegram bot, Web Bluetooth with the real hub.
4. Full flow (app register → contacts → board → silent SOS → admin alarm → family portal → police request → ack) passed in headless Playwright tests with the simulator.

## Deployment

Laptop + tunnel is enough for demos. For real use: Docker image (`Dockerfile`) on a cloud host with a persistent volume at `/data`, set Settings → Public URL, hubs use `wss://<domain>/ws/device` (TLS 443).
