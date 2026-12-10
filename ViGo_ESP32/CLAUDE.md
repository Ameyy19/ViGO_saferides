# ViGo Hub firmware (ESP32, PlatformIO)

Firmware for the ViGo SafeRide hub: ESP32-WROOM-32 DevKit + SOS module (button, red LED, INMP441 I2S mic) + NEO-6M GPS + MPU6050 + SSD1306 OLED + active buzzer (+ optional MAX17048 fuel gauge). The server, admin panel and passenger app are in the sibling folder `../ViGo_Web` (see its CLAUDE.md). **The protocol the firmware implements is `../ViGo_Web/docs/PROTOCOL.md`** — keep both sides in sync.

## Build / flash

PlatformIO: `pio run` (build), `pio run -t upload`, `pio device monitor -b 115200`.
- `platform = espressif32@^6.9.0` → Arduino-ESP32 core 2.0.17. `huge_app.csv` partitions (Wi-Fi + BLE + TLS).
- Libraries: WebSockets **2.4.1** (2.5+ needs core 3.x), ArduinoJson 7, TinyGPSPlus, Adafruit SSD1306/GFX, NimBLE-Arduino ~1.4.3 (1.4 API).
- `lib_ldf_mode = deep` + explicit `-I` paths to the framework WiFi/WiFiClientSecure libraries were needed: the LDF did not give the WebSockets library `WiFi.h`. **The project compiles (2026-12-09) but has not yet run on hardware.**

## Layout

Each `lib/<name>` is a PlatformIO library, included by header name (`#include <pins.h>`):
- `config/` pins.h, constants.h, secrets.h (Wi-Fi, server host/port/TLS, DEVICE_ID/KEY)
- `state/` hub_state.* – mode (NORMAL/SOS/TRACKING), silent flag, info, NVS persistence (SOS survives reboot; net config set over BLE overrides secrets.h)
- `sos/` button hold 3 s with countdown/cancel/trigger callbacks
- `buzzer/` non-blocking patterns (boot, Morse SOS with LED sync, tracking chirp, tick, locate, ack, test)
- `leds/` SOS red LED modes + status LED (GPIO2) connection blink codes
- `display/` oled.* screens (boot "ViGo" logo, normal, countdown, SOS, tracking; silent SOS shows the normal screen)
- `gps/`, `imu/`, `power/fuel_gauge.*`, `audio/mic.*` (INMP441 16 kHz capture → 8 kHz 16-bit PCM frames of 512 samples)
- `communication/` Wi-Fi + WebSocket client, JSON protocol, command dispatch
- `ble/` NimBLE GATT server (INFO/STATUS/CMD) for the passenger app
- `src/main.cpp` – orchestrator: applyMode(), raiseSos(), server commands, BLE commands, telemetry 1 Hz, BLE status 2 s, display 5 Hz
- `lib/debug/debug.cpp`, `lib/utils/` are old empty leftovers.

## Pins (pins.h)

SOS button GPIO33 (INPUT_PULLUP, active LOW) · SOS red LED GPIO13 · INMP441 WS 25 / SCK 26 / SD 27, L/R→GND · buzzer GPIO4 via 2N2222 · status LED GPIO2 · I2C SDA 21 / SCL 22 (OLED 0x3C, MPU6050 0x68, MAX17048 0x36) · GPS UART2 RX16 / TX17 @ 9600. GPIO13 and the INMP441 pins were chosen by Claude (the pin-map document didn't specify them) — confirm against Steve's actual wiring.

## Things to verify on first hardware run

1. Serial log shows OLED / MPU6050 found, Wi-Fi up, "server connected", welcome info.
2. Button hold → countdown on OLED + ticks → SOS (Morse buzzer, LED sync, OLED SOS screen); admin panel alarm; ack from panel returns to normal with a long beep.
3. Mic audio in admin panel: if silent, set `MIC_USE_RIGHT_CHANNEL 1`; adjust `MIC_GAIN_SHIFT` (lower = louder).
4. Silent SOS from the app: no buzzer, normal OLED, audio streams.
5. Tracking mode from admin: OLED "TRACKING ACTIVE", double chirp every 5 s.
6. BLE: app "Connect over Bluetooth" finds `ViGo-VIGO-001`; STATUS notify; `wifi` provisioning write; free heap with Wi-Fi + BLE + TLS.
7. wss (tunnel/cloud) with `SERVER_TLS 1`, port 443 — confirm WebSockets 2.4.1 `beginSSL` connects without a CA cert.
