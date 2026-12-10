# ViGo hub ↔ Command Centre protocol (v1)

The ESP32 hub talks to the laptop server over **one WebSocket**. Text frames carry JSON, binary frames carry microphone audio. `tools/simulator.js` implements this exact protocol and is the reference.

## Connecting

```
ws://<laptop-ip>:8080/ws/device?id=<DEVICE_ID>&key=<DEVICE_KEY>          (same Wi-Fi as the laptop)
wss://<public-host>/ws/device?id=<DEVICE_ID>&key=<DEVICE_KEY>             (tunnel or cloud: TLS on port 443)
```

The hub keeps `ssid`, `pass`, `host`, `port`, `tls` in NVS. They can be changed over Bluetooth from the passenger app (see BLE below), so a new tunnel address never needs a reflash.

- Wrong id/key or a disabled device → server sends `{"t":"error","error":"unauthorized"}` and closes with code `4001`. The hub should retry every 5 s and show "SERVER AUTH" on the OLED.
- The server pings every 10 s; any message from the hub also counts as alive. A hub silent for `offline_timeout_s` (default 20 s) is marked offline.
- On disconnect: keep running, keep the current mode (an active SOS **must survive** reconnects and reboots — store it in NVS), reconnect with back-off (1 s → 5 s).

## Hub → server (JSON text frames)

| `t` | When | Fields |
|---|---|---|
| `hello` | right after connecting | `fw` (string), `sr` sample rate (8000), `bits` (16), `mode` (`normal`/`sos`/`tracking`), `boot` (`power_on`/`reconnect`/`watchdog`…), `caps` {audio,gps,mpu,oled} |
| `tel` | every 1 s | see below |
| `sos` | button events | `state`: `countdown` + `remaining` (3,2,1) · `cancelled` · `triggered` + `trigger` (`button`, `remote`, `app-ble`) + `silent` (0/1) · `cleared` + `mode` |
| `mode` | after a tracking change | `mode` |
| `evt` | anything notable | `kind` (`impact`, `gps_fix`, `gps_lost`, `power_lost`, `power_restored`, `btn_disconnected`, `error`…), `msg` |
| `cmd_ack` | after executing a command | `id`, `cmd`, `ok`, optional `msg` |

### Telemetry (`tel`)

```json
{"t":"tel","mode":"normal","silent":0,
 "lat":18.520412,"lng":73.856701,"fix":1,"sats":9,"hdop":0.9,"spd":27.4,"hdg":182,"alt":560,
 "bat":96.5,"chg":1,"vin":1,"rssi":-58,"up":3605,"heap":182344,
 "ax":0.02,"ay":-0.04,"az":1.01,"tilt":2.1,"temp":34.5,
 "btn":1,"mic":0,"hw":{"oled":1,"mpu":1,"gps":1,"fuel":0}}
```

`spd` km/h · `hdg` degrees · `ax/ay/az` in g (server computes g-force) · `bat` % from MAX17048 (omit if not fitted) · `vin` 1 = vehicle supply present · `up` seconds since boot · `btn` 1 = SOS module plugged in · `hw` = which peripherals answered at boot. Send `fix:0` (and no lat/lng) when the GPS has no fix.

## Server → hub (JSON text frames)

| `t` | Meaning |
|---|---|
| `welcome` | `time` (epoch ms), `info` {name, vehicle, driver}, `cfg` {tel_ms} |
| `cmd` | `id`, `cmd`, `args` — reply with `cmd_ack` |

Commands:

| `cmd` | Hub must… |
|---|---|
| `sos_remote` | Passenger pressed SOS in the app. `args` {silent, incident, rider}. Enter SOS and start the mic. **silent=1: no buzzer, LED stays steady, OLED keeps the normal screen.** silent=0: full alarm. If already in silent SOS and silent=0 arrives → escalate to the full alarm. Reply `{"t":"sos","state":"triggered","trigger":"remote","silent":0/1}` + `cmd_ack`. |
| `rider` | `args` {name, on}: a passenger linked/unlinked this vehicle in the app → small "Passenger linked" note on the OLED. |
| `ack_sos` | Leave SOS → normal: stop SOS buzzer/LED pattern, stop mic, clear NVS flag, send `{"t":"sos","state":"cleared","mode":"normal"}` then `cmd_ack`. **This is the only way out of SOS.** |
| `track_start` | Enter tracking: start mic streaming, OLED "TRACKING ACTIVE", tracking beep pattern; send `{"t":"mode","mode":"tracking"}`. Refuse (`ok:false`) while in SOS. |
| `track_stop` | Back to normal, stop mic; send `{"t":"mode","mode":"normal"}`. |
| `set_info` | `args` {name, vehicle, driver} → show on OLED. |
| `locate` | Short beep pattern so someone can find the hub. |
| `buzzer_test` | Run buzzer + LED test. |
| `reboot` | `cmd_ack` first, then `ESP.restart()`. |

`ack_sos`, `track_start`, `track_stop` and `set_info` are re-sent on reconnect until acknowledged, so handle them idempotently.

## Audio (binary frames)

- Only while mode is `sos` or `tracking` (the server ignores audio in normal mode).
- Raw PCM, **signed 16-bit little-endian, mono, 8000 Hz** (rate announced in `hello.sr`).
- 512 samples (1024 bytes, 64 ms) per frame is a good size. Centre the ADC value on 0 (`(adc - 2048) << 4`); the panel also removes DC drift.
- The server records every SOS/tracking session to WAV with a SHA-256 hash and relays it live to listening operators.

## Silent SOS on the hub

| | Normal SOS | Silent SOS |
|---|---|---|
| Buzzer | SOS pattern | **off** |
| SOS-module red LED | fast blink | **steady (as normal)** |
| OLED | "SOS INITIATED / Help arriving soon / Vehicle being tracked" | **normal "VEHICLE NORMAL" screen** |
| Mic → server | streaming | streaming |
| `tel.mode` / `tel.silent` | `sos` / 0 | `sos` / 1 |
| Hub SOS button held 3 s | — | escalates to normal SOS |
| `ack_sos` | stop alarm, back to normal | back to normal quietly (no beep) |

## Bluetooth LE (phone ↔ hub)

The hub advertises as `ViGo-<DEVICE_ID>` with one GATT service. All values are UTF-8 JSON. Ask for MTU ≥ 185 and keep STATUS under 180 bytes.

| Characteristic | UUID | Props | Content |
|---|---|---|---|
| service | `a1f0c0de-0001-4c5e-9a1b-76669f000001` | | |
| INFO | `a1f0c0de-0002-4c5e-9a1b-76669f000001` | read | `{"id":"VIGO-001","name":"ViGo 1","veh":"MH 12 AB 1234","fw":"1.1.0"}` |
| STATUS | `a1f0c0de-0003-4c5e-9a1b-76669f000001` | read, notify (every 2 s + on change) | `{"m":"normal","s":0,"net":1,"gps":1,"lat":18.52,"lng":73.85,"spd":24,"hdg":180,"sats":9,"bat":96,"btn":1}` |
| CMD | `a1f0c0de-0004-4c5e-9a1b-76669f000001` | write | see below |

CMD writes:

- `{"c":"hello","rider":"Steve"}`: the phone connected; show "Passenger linked" on the OLED.
- `{"c":"sos","silent":0|1,"rider":"Steve"}`: same as `sos_remote`, but it works **without any internet**. Enter SOS at once and report `triggered` with `trigger:"app-ble"` to the server when online.
- `{"c":"wifi","ssid":"…","pass":"…","host":"abc.trycloudflare.com","port":443,"tls":1}`: save to NVS and reconnect.
- `{"c":"locate"}`: short beep.

`net` in STATUS = 1 when the hub's own WebSocket is connected. When it is 0, the app relays STATUS to the server (`POST /api/rider/relay`), so the control room keeps seeing the cab through the passenger's phone.

## SOS state machine (hub)

```
NORMAL --button held 3 s--> SOS --ack_sos--> NORMAL
NORMAL --track_start-->  TRACKING --track_stop--> NORMAL
TRACKING --button held 3 s--> SOS        (SOS always wins)
NORMAL/TRACKING --sos_remote / BLE sos--> SOS (silent or loud)
SILENT SOS --button held 3 s or sos_remote silent=0--> SOS (loud)
```

While the button is held: send `countdown` 3 → 2 → 1 (one per second) and show the countdown on the OLED; releasing early sends `cancelled`.
