// ViGo Hub firmware
// ESP32 + SOS module (button, red LED, INMP441 mic) + NEO GPS + MPU6050 + SSD1306 OLED + buzzer
// Talks to the ViGo server over Wi-Fi/WebSocket and to the passenger app over Bluetooth LE.
#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <ArduinoJson.h>

#include <pins.h>
#include <constants.h>
#include <secrets.h>
#include <vigo_debug.h>
#include <hub_state.h>
#include <leds.h>
#include <buzzer.h>
#include <sos.h>
#include <gps.h>
#include <imu.h>
#include <fuel_gauge.h>
#include <oled.h>
#include <mic.h>
#include <communication.h>
#include <ble_link.h>

static bool helloSent = false;
static bool firstConnect = true;
static const char* pendingTrigger = nullptr;   // SOS raised while offline: report when the server is back
static uint32_t lastTel = 0, lastBle = 0, lastDisp = 0;

// =====================================================================
// Mode changes: one place that drives buzzer, LEDs, mic and storage
// =====================================================================
static void applyMode(Mode m, bool silent) {
  Mode prev = hub.mode;
  hub.mode = m;
  hub.silent = (m == Mode::SOS) && silent;
  hub.modeSince = millis();
  hub.countdown = 0;
  stateSaveMode();

  // mic streams in SOS (silent too) and tracking
  if (m == Mode::NORMAL) micStop(); else micStart();

  if (m == Mode::SOS && !hub.silent) {
    ledsSetSos(SosLed::SYNC);      // red LED flashes in sync with the buzzer
    buzzerPlay(Tone::SOS);
  } else if (m == Mode::SOS) {     // silent: everything looks and sounds normal
    ledsSetSos(SosLed::ON);
    buzzerStop();
  } else if (m == Mode::TRACKING) {
    ledsSetSos(SosLed::ON);
    buzzerPlay(Tone::TRACKING);
  } else {
    ledsSetSos(SosLed::ON);
    if (prev != Mode::NORMAL) buzzerStop();
  }
  LOG("MODE", "%s -> %s%s", modeName(prev), modeName(m), hub.silent ? " (silent)" : "");
}

static void sendSos(const char* state, const char* trigger = nullptr) {
  JsonDocument d;
  d["t"] = "sos"; d["state"] = state;
  if (trigger) d["trigger"] = trigger;
  d["silent"] = hub.silent ? 1 : 0;
  if (!strcmp(state, "cleared")) d["mode"] = modeName(hub.mode);
  commSend(d);
}

static void sendMode() {
  JsonDocument d;
  d["t"] = "mode"; d["mode"] = modeName(hub.mode);
  commSend(d);
}

static void sendEvent(const char* kind, const char* msg) {
  JsonDocument d;
  d["t"] = "evt"; d["kind"] = kind; d["msg"] = msg;
  commSend(d);
}

// Raise / escalate an SOS from any source: "button", "remote" (app via server), "app-ble"
static void raiseSos(bool silent, const char* source) {
  if (hub.mode == Mode::SOS) {
    if (hub.silent && !silent) applyMode(Mode::SOS, false);   // escalate silent -> full alarm
    else if (!strcmp(source, "remote")) { sendSos("triggered", source); return; }
    else return;
  } else {
    applyMode(Mode::SOS, silent);
  }
  if (commConnected()) sendSos("triggered", source);
  else pendingTrigger = source;          // hub "hello" + this report go out once the link is back
}

// =====================================================================
// SOS button callbacks
// =====================================================================
static bool loudSos() { return hub.mode == Mode::SOS && !hub.silent; }

static void onCountdown(int remaining) {
  if (loudSos()) return;                 // already in full SOS: button does nothing
  hub.countdown = remaining;
  bool quiet = hub.mode == Mode::SOS && hub.silent;   // escalating a silent SOS: no ticks
  if (!quiet) { buzzerPlay(Tone::TICK); ledsSetSos(SosLed::BLINK); }
  JsonDocument d; d["t"] = "sos"; d["state"] = "countdown"; d["remaining"] = remaining;
  commSend(d);
  LOG("SOS", "button held, %d", remaining);
}
static void onCancel() {
  if (loudSos()) return;
  hub.countdown = 0;
  if (hub.mode == Mode::SOS && !hub.silent) ledsSetSos(SosLed::SYNC); else ledsSetSos(SosLed::ON);
  if (hub.mode == Mode::TRACKING) buzzerPlay(Tone::TRACKING);
  sendSos("cancelled");
  LOG("SOS", "released early, no alert");
}
static void onTrigger() {
  if (loudSos()) return;
  hub.countdown = 0;
  LOG("SOS", "TRIGGERED by button");
  raiseSos(false, "button");
}

// =====================================================================
// Commands from the server
// =====================================================================
static void onCommand(const char* cmd, JsonObjectConst args, uint32_t id) {
  bool quiet = hub.mode == Mode::SOS && hub.silent;

  if (!strcmp(cmd, "ack_sos")) {
    if (hub.mode == Mode::SOS) {
      bool wasLoud = !hub.silent;
      applyMode(Mode::NORMAL, false);
      if (wasLoud) buzzerPlay(Tone::ACK);
      sendSos("cleared");
    }
    commAck(id, cmd, true);
  } else if (!strcmp(cmd, "sos_remote")) {
    bool silent = args["silent"] | false;
    if (args["rider"].is<const char*>()) strlcpy(hub.rider, args["rider"].as<const char*>(), sizeof(hub.rider));
    raiseSos(silent, "remote");
    commAck(id, cmd, true);
  } else if (!strcmp(cmd, "track_start")) {
    if (hub.mode == Mode::SOS) { commAck(id, cmd, false, "in SOS"); return; }
    applyMode(Mode::TRACKING, false);
    sendMode();
    commAck(id, cmd, true);
  } else if (!strcmp(cmd, "track_stop")) {
    if (hub.mode == Mode::TRACKING) { applyMode(Mode::NORMAL, false); sendMode(); }
    commAck(id, cmd, true);
  } else if (!strcmp(cmd, "set_info")) {
    if (args["name"].is<const char*>()) strlcpy(hub.name, args["name"].as<const char*>(), sizeof(hub.name));
    strlcpy(hub.vehicle, args["vehicle"] | "", sizeof(hub.vehicle));
    strlcpy(hub.driver, args["driver"] | "", sizeof(hub.driver));
    stateSaveInfo();
    commAck(id, cmd, true);
  } else if (!strcmp(cmd, "rider")) {
    hub.riderOn = args["on"] | false;
    strlcpy(hub.rider, args["name"] | "", sizeof(hub.rider));
    commAck(id, cmd, true);
  } else if (!strcmp(cmd, "locate")) {
    if (!quiet) buzzerPlay(Tone::LOCATE);
    commAck(id, cmd, !quiet, quiet ? "silent SOS active" : nullptr);
  } else if (!strcmp(cmd, "buzzer_test")) {
    if (!quiet) { ledsSetSos(SosLed::SYNC); buzzerPlay(Tone::TEST); }
    commAck(id, cmd, !quiet, quiet ? "silent SOS active" : nullptr);
  } else if (!strcmp(cmd, "reboot")) {
    commAck(id, cmd, true);
    delay(300);
    ESP.restart();
  } else {
    commAck(id, cmd, false, "unknown command");
  }
}

// =====================================================================
// Bluetooth writes from the passenger app
// =====================================================================
static void onBle(JsonObjectConst m) {
  const char* c = m["c"] | "";
  if (!strcmp(c, "hello")) {
    strlcpy(hub.rider, m["rider"] | "", sizeof(hub.rider));
    hub.riderOn = hub.rider[0] != 0;
  } else if (!strcmp(c, "sos")) {
    bool silent = (m["silent"] | 0) != 0;
    if (m["rider"].is<const char*>()) strlcpy(hub.rider, m["rider"].as<const char*>(), sizeof(hub.rider));
    LOG("BLE", "SOS from phone%s", silent ? " (silent)" : "");
    raiseSos(silent, "app-ble");
  } else if (!strcmp(c, "wifi")) {
    if (m["ssid"].is<const char*>()) strlcpy(net.ssid, m["ssid"].as<const char*>(), sizeof(net.ssid));
    if (m["pass"].is<const char*>()) strlcpy(net.pass, m["pass"].as<const char*>(), sizeof(net.pass));
    if (m["host"].is<const char*>()) strlcpy(net.host, m["host"].as<const char*>(), sizeof(net.host));
    if (m["port"].is<int>()) net.port = m["port"].as<int>();
    if (!m["tls"].isNull()) net.tls = (m["tls"] | 0) != 0;
    stateSaveNet();
    commReconfigure();
  } else if (!strcmp(c, "locate")) {
    if (!(hub.mode == Mode::SOS && hub.silent)) buzzerPlay(Tone::LOCATE);
  }
}

// =====================================================================
// Server link up: hello (+ any SOS raised while offline)
// =====================================================================
static void onConnected() {
  JsonDocument d;
  d["t"] = "hello";
  d["fw"] = FW_VERSION;
  d["sr"] = MIC_SEND_RATE;
  d["bits"] = 16;
  d["mode"] = modeName(hub.mode);
  d["silent"] = hub.silent ? 1 : 0;
  if (!helloSent) {
    esp_reset_reason_t r = esp_reset_reason();
    d["boot"] = r == ESP_RST_POWERON ? "power_on" : r == ESP_RST_SW ? "restart" : r == ESP_RST_PANIC ? "crash" :
                r == ESP_RST_BROWNOUT ? "brownout" : (r == ESP_RST_INT_WDT || r == ESP_RST_TASK_WDT || r == ESP_RST_WDT) ? "watchdog" : "other";
  } else d["boot"] = "reconnect";
  JsonObject caps = d["caps"].to<JsonObject>();
  caps["audio"] = 1; caps["gps"] = 1; caps["mpu"] = imuGet().ok ? 1 : 0; caps["oled"] = oledOk() ? 1 : 0; caps["ble"] = 1;
  commSend(d);
  helloSent = true;
  if (pendingTrigger && hub.mode == Mode::SOS) { sendSos("triggered", pendingTrigger); }
  pendingTrigger = nullptr;
  if (hub.mode == Mode::TRACKING) sendMode();
  if (firstConnect && !(hub.mode == Mode::SOS && hub.silent) && !buzzerBusy()) buzzerPlay(Tone::CONNECTED);
  firstConnect = false;
}

static void onMicFrame(const int16_t* pcm, size_t n) { commSendAudio(pcm, n); }

// =====================================================================
// Periodic telemetry, BLE status, display
// =====================================================================
static void sendTelemetry() {
  GpsData g = gpsGet();
  ImuData im = imuGet();
  JsonDocument d;
  d["t"] = "tel";
  d["mode"] = modeName(hub.mode);
  d["silent"] = hub.silent ? 1 : 0;
  d["fix"] = g.fix ? 1 : 0;
  if (g.fix) { d["lat"] = serialized(String(g.lat, 6)); d["lng"] = serialized(String(g.lng, 6)); }
  d["sats"] = g.sats;
  d["hdop"] = serialized(String(g.hdop, 1));
  d["spd"] = serialized(String(g.speedKmh, 1));
  d["hdg"] = (int)g.course;
  d["alt"] = (int)g.altitude;
  if (fuelOk()) d["bat"] = serialized(String(fuelPercent(), 1));
  d["rssi"] = WiFi.RSSI();
  d["up"] = millis() / 1000;
  d["heap"] = ESP.getFreeHeap();
  if (im.ok) {
    d["ax"] = serialized(String(im.ax, 3)); d["ay"] = serialized(String(im.ay, 3)); d["az"] = serialized(String(im.az, 3));
    d["tilt"] = serialized(String(im.tilt, 1)); d["temp"] = serialized(String(im.temp, 1));
  }
  d["btn"] = 1;
  d["mic"] = micStreaming() ? 1 : 0;
  JsonObject hw = d["hw"].to<JsonObject>();
  hw["oled"] = oledOk() ? 1 : 0; hw["mpu"] = im.ok ? 1 : 0; hw["gps"] = g.alive ? 1 : 0; hw["fuel"] = fuelOk() ? 1 : 0;
  commSend(d);
}

static void updateBleStatus() {
  GpsData g = gpsGet();
  JsonDocument d;
  d["m"] = modeName(hub.mode);
  d["s"] = hub.silent ? 1 : 0;
  d["net"] = hub.serverUp ? 1 : 0;
  d["gps"] = g.fix ? 1 : 0;
  if (g.fix) { d["lat"] = serialized(String(g.lat, 6)); d["lng"] = serialized(String(g.lng, 6)); }
  d["spd"] = (int)g.speedKmh;
  d["hdg"] = (int)g.course;
  d["sats"] = g.sats;
  if (fuelOk()) d["bat"] = (int)fuelPercent();
  d["btn"] = 1;
  String s; serializeJson(d, s);
  bleSetStatus(s);
}

static void refreshDisplay() {
  GpsData g = gpsGet();
  ScreenData sd;
  sd.gpsFix = g.fix; sd.sats = g.sats; sd.speedKmh = g.speedKmh;
  sd.rssi = hub.wifiUp ? WiFi.RSSI() : -127;
  sd.hasBattery = fuelOk(); sd.battery = fuelOk() ? fuelPercent() : 0;
  oledRender(sd);
}

// =====================================================================
void setup() {
  Serial.begin(SERIAL_BAUD_RATE);
  delay(200);
  Serial.println();
  LOG("BOOT", "ViGo Hub fw %s, device %s", FW_VERSION, DEVICE_ID);

  stateBegin();
  ledsBegin();
  buzzerBegin();
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  Wire.setClock(400000);

  LOG("BOOT", "OLED %s", oledBegin() ? "ok" : "NOT FOUND");
  LOG("BOOT", "MPU6050 %s", imuBegin() ? "ok" : "NOT FOUND");
  LOG("BOOT", "MAX17048 %s", fuelBegin() ? "ok" : "not fitted");
  gpsBegin();
  micBegin(onMicFrame);

  // Start-up: logo + boot chime (red LED flashes with it)
  oledBootLogo();
  ledsSetSos(SosLed::SYNC);
  buzzerPlay(Tone::BOOT);
  uint32_t t0 = millis();
  while (millis() - t0 < BOOT_LOGO_MS) { buzzerLoop(); gpsLoop(); delay(5); }
  ledsSetSos(SosLed::ON);

  initSOS({onCountdown, onCancel, onTrigger});
  initCommunication(onCommand, onConnected);
  bleBegin(onBle);
  {
    JsonDocument d; d["id"] = DEVICE_ID; d["name"] = hub.name; d["veh"] = hub.vehicle; d["fw"] = FW_VERSION;
    String s; serializeJson(d, s); bleSetInfo(s);
  }

  // An SOS that was active before a power cut / reboot continues
  if (hub.mode == Mode::SOS) {
    LOG("BOOT", "resuming %sSOS saved before reboot", hub.silent ? "silent " : "");
    applyMode(Mode::SOS, hub.silent);
    pendingTrigger = "button";
  }
}

void loop() {
  uint32_t now = millis();
  updateSOS();
  gpsLoop();
  imuLoop();
  micLoop();
  updateCommunication();
  bleLoop();
  buzzerLoop();
  ledsLoop();
  hub.bleClients = bleClients();

  float peak;
  if (imuTakeImpact(&peak)) {
    char msg[48]; snprintf(msg, sizeof(msg), "Impact detected: %.1f g", peak);
    LOG("IMU", "%s", msg);
    sendEvent("impact", msg);
  }

  if (now - lastTel >= TELEMETRY_INTERVAL_MS) { lastTel = now; sendTelemetry(); }
  if (now - lastBle >= BLE_STATUS_INTERVAL_MS) { lastBle = now; updateBleStatus(); }
  if (now - lastDisp >= DISPLAY_INTERVAL_MS) { lastDisp = now; refreshDisplay(); }
}
