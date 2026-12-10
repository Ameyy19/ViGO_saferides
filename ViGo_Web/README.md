# ViGo SafeRide: Command Centre, Passenger App and Family Portal

One Node.js server runs the whole system:

| Who | Where | What |
|---|---|---|
| Control room | `/` | Admin panel: live map, SOS / Silent SOS alerts, incidents, police desk (demo), drivers, passengers, devices, logs |
| Passenger | `/app` | Installable Android app (PWA): board a cab, live ride, SOS, **Silent SOS**, safety circle, 112 demo, Bluetooth link to the hub |
| Emergency contacts | `/c/<invite>` | One-time "join my safety circle" page: turns on automatic alerts |
| Family | `/t/<link>` | Watch-only live tracking: map, cab audio during SOS, *Take me to them*, *Get police help* (demo) |
| Police (demo) | `/p/<link>` | Full incident packet: passenger, family contact, driver, vehicle, live map, audio, evidence |
| ViGo hub (ESP32) | `/ws/device` | WebSocket, see `docs/PROTOCOL.md` (includes the Bluetooth GATT spec) |

## 1. Run it on the laptop

Needs **Node.js 22.5+**.

```bash
cd ViGo_Web
npm install
npm start            # admin panel: http://localhost:8080   (admin / vigo@123)
npm run sim          # optional: a virtual ViGo 1 hub (keys: s = SOS, c, i, g, b, p, r, q)
```

## 2. Get an HTTPS address (needed for the phone app and family links)

Chrome only allows install, GPS, Bluetooth and notifications on HTTPS, and family members need a link that works from anywhere. The easiest free option is a Cloudflare quick tunnel (no account):

```bash
brew install cloudflared      # once
npm run tunnel                # prints https://something.trycloudflare.com
```

Open `https://…trycloudflare.com/app` on your Android phone in Chrome → menu → **Install app**. Family links, invites and QR stickers use this address automatically. To pin one address, put it in **Settings → Public URL**.

The quick-tunnel address changes each time you restart it. Send the new one to the hub from the app (**Me → ViGo hub → Set hub Wi-Fi / server**, over Bluetooth) and reprint the QR stickers.

## 3. How alerts reach family (free, automatic, no SMS)

1. In the app, add a contact and tap **Send invite** (WhatsApp/any app). This is a one-time step.
2. They open the link and tap **Allow alerts** (web push). If you set up a Telegram bot, they can also tap **Connect Telegram**.
3. From then on, any SOS sends them a notification with the live tracking link automatically. Telegram also gets a live-location pin that moves with the cab. Updates follow when the control room acknowledges and closes the SOS.

Telegram (optional): message @BotFather → `/newbot` → paste the token in **Settings → Telegram bot token**.

## 4. Silent SOS

Press the SOS button in the app → hold **Silent SOS** for 3 s. The hub does **not** beep or change its screen, so the driver isn't tipped off. The mic still streams. The control room gets a purple **SILENT SOS** alarm warning them not to call the driver. Family get "don't call them" alerts. The app switches to an ordinary-looking trip screen; hold its header for 2 s to see the SOS status. Holding the hub's button escalates a silent SOS to a full alarm.

## 5. Bluetooth (phone ↔ hub)

- **Board by Bluetooth**: this proves the passenger is physically in the cab.
- **SOS over Bluetooth**: reaches the hub instantly, even with no mobile data.
- **Relay**: if the hub loses internet, the phone forwards its GPS and SOS to the server.
- **Provisioning**: set the hub's Wi-Fi and server address from the phone.

Needs Chrome on Android over HTTPS, plus the BLE service in the firmware (next step).

## 6. 112: demonstration only

Nothing in this system dials 112 or any helpline, or sends data to ERSS/police. The app's 112 screens are labelled DEMO and show what would be said. "Get police help" from a family link creates a request on the **Police desk** with a police packet link. "Mark forwarded" only records the step.

## 7. Deployment: when you need it

| Situation | Use |
|---|---|
| Building / testing on one Wi-Fi | `npm start` on the laptop |
| Demo day: phone on mobile data, family elsewhere | laptop + `npm run tunnel` (keep the laptop awake) |
| Pilot in real cabs (24×7, fixed address, hubs on SIM/hotspot) | **Deploy** the Docker image to a cloud host with a persistent disk |

```bash
docker build -t vigo .
docker run -p 8080:8080 -v vigo-data:/data vigo
```

On a cloud host, mount a persistent volume at `/data` (database and audio evidence live there), set **Settings → Public URL** to your domain, and point the hubs at `wss://your-domain/ws/device` (TLS on port 443).

## Files

```
server/   index.js (HTTP+WS) · hub.js (devices, SOS, audio) · api.js (admin) · rider.js (app, portal, police) · notify.js (push + Telegram)
public/   admin panel · app/ (passenger PWA) · portal/ (family + police) · c/ (circle invite + push worker)
tools/    simulator.js
docs/     PROTOCOL.md: hub ↔ server and phone ↔ hub (BLE) protocol
```

Forgot the admin password? `npm run reset-admin`.
