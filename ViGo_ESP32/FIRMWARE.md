# ViGo Hub firmware

ESP32 firmware for the ViGo Hub + SOS module. It talks to the ViGo server (`ViGo_Web`) over Wi-Fi and to the passenger app over Bluetooth LE.

## 1. Wiring

| Part | Pin | ESP32 |
|---|---|---|
| SOS button | one leg / other leg | **GPIO33** / GND (internal pull-up) |
| SOS red LED | + (through 220–330 Ω) / − | **GPIO13** / GND |
| INMP441 mic | VDD / GND / L/R | 3V3 / GND / GND |
| | WS / SCK / SD | **GPIO25 / GPIO26 / GPIO27** |
| Buzzer (5 V active) | via 2N2222 (1 kΩ to base) | **GPIO4** |
| Status LED | on-board blue LED | GPIO2 |
| OLED SSD1306 (0x3C) | SDA / SCL | GPIO21 / GPIO22 |
| MPU6050 (0x68) | SDA / SCL | GPIO21 / GPIO22 |
| MAX17048 (0x36, optional) | SDA / SCL | GPIO21 / GPIO22 |
| GPS NEO-6M | TX → / RX ← | GPIO16 (RX2) / GPIO17 (TX2) |

All pins live in `lib/config/pins.h`. The INMP441 replaces the old 74HC4051 + MAX4466 mic path, so it reuses GPIO25/26/27.

## 2. Set Wi-Fi and server

Edit `lib/config/secrets.h`:

- Laptop on the same Wi-Fi: `SERVER_HOST "192.168.x.x"`, `SERVER_PORT 8080`, `SERVER_TLS 0`. The address is printed by `npm start`.
- Tunnel or cloud: `SERVER_HOST "abc-xyz.trycloudflare.com"`, `SERVER_PORT 443`, `SERVER_TLS 1`.
- `DEVICE_ID` / `DEVICE_KEY`: from the admin panel, Devices → ViGo 1 → Connection.

You can change Wi-Fi and server later from the passenger app over Bluetooth, with no reflash. Settings sent from the app are saved on the hub and take priority over `secrets.h`.

## 3. Build and upload (VS Code + PlatformIO)

1. Open the `ViGo_ESP32` folder in VS Code.
2. PlatformIO sidebar → `esp32dev` → **Build**. Libraries download automatically on the first build.
3. Plug in the ESP32 → **Upload**. If it fails, hold the BOOT button when "Connecting…" appears, or set `upload_speed = 115200`.
4. **Monitor** at 115200 baud to see the logs.

## 4. What it does

| State | OLED | Buzzer | Red LED | Mic |
|---|---|---|---|---|
| Power on | "ViGo" logo | start-up chime | flashes with chime | off |
| Normal | VEHICLE NORMAL, GPS, Wi-Fi, server, battery | — | steady ON | off |
| Button held | 3 → 2 → 1 countdown | tick each second | fast blink | off |
| SOS | SOS Initiated / Help arriving soon / Vehicle being tracked | Morse SOS, looping | in sync with buzzer | streaming |
| Silent SOS | normal screen (unchanged) | silent | steady ON | streaming |
| Tracking (from admin) | TRACKING ACTIVE | double chirp every 5 s | steady ON | streaming |
| SOS acknowledged | back to normal | one long beep (not after silent) | steady ON | off |

- Only the control room's **Acknowledge** ends an SOS. An SOS survives power cuts and reboots.
- Holding the button during a Silent SOS escalates it to a full SOS.
- Status LED: fast blink = no Wi-Fi · slow blink = no server · double flash = device key refused · solid = connected.
- Bluetooth name: `ViGo-VIGO-001`.

## 5. Troubleshooting

- **No audio / only silence:** set `MIC_USE_RIGHT_CHANNEL 1` in `constants.h`, or check the L/R pin.
- **Audio too quiet or distorted:** lower or raise `MIC_GAIN_SHIFT` (lower = louder).
- **"Server: key refused" on OLED:** the `DEVICE_KEY` doesn't match the admin panel.
- **Can't reach the laptop:** use the laptop's Wi-Fi IP (not `localhost`) and allow Node through the macOS firewall.
- **GPS stays "search":** first fix outdoors can take 1–5 minutes. Check that GPS TX goes to GPIO16.
