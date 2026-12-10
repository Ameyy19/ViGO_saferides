#include "communication.h"
#include <WiFi.h>
#include <WebSocketsClient.h>
#include <hub_state.h>
#include <secrets.h>
#include <vigo_debug.h>

static WebSocketsClient ws;
static CommandHandler cmdHandler = nullptr;
static ConnectHandler connectHandler = nullptr;
static bool wsBegun = false;
static uint32_t wifiStartedAt = 0;

static void startWifi() {
  LOG("NET", "Wi-Fi connecting to \"%s\"", net.ssid);
  WiFi.disconnect(true);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(net.ssid, net.pass);
  wifiStartedAt = millis();
}

static void handleText(uint8_t* payload, size_t len) {
  JsonDocument doc;
  if (deserializeJson(doc, (const char*)payload, len)) return;
  const char* t = doc["t"] | "";
  if (!strcmp(t, "welcome")) {
    JsonObjectConst info = doc["info"];
    const char* nm = info["name"].as<const char*>();
    if (nm) strlcpy(hub.name, nm, sizeof(hub.name));
    strlcpy(hub.vehicle, info["vehicle"] | "", sizeof(hub.vehicle));
    strlcpy(hub.driver, info["driver"] | "", sizeof(hub.driver));
    stateSaveInfo();
    LOG("NET", "welcome: %s / %s / driver %s", hub.name, hub.vehicle, hub.driver);
  } else if (!strcmp(t, "cmd")) {
    const char* cmd = doc["cmd"] | "";
    uint32_t id = doc["id"] | 0;
    LOG("CMD", "<- %s (#%lu)", cmd, (unsigned long)id);
    if (cmdHandler) cmdHandler(cmd, doc["args"].as<JsonObjectConst>(), id);
  } else if (!strcmp(t, "error")) {
    LOG("NET", "server error: %s", (const char*)(doc["error"] | "?"));
    if (!strcmp(doc["error"] | "", "unauthorized")) hub.authError = true;
  }
}

static void onWsEvent(WStype_t type, uint8_t* payload, size_t len) {
  switch (type) {
    case WStype_CONNECTED:
      LOG("NET", "server connected");
      hub.serverUp = true; hub.authError = false;
      if (connectHandler) connectHandler();
      break;
    case WStype_DISCONNECTED:
      if (hub.serverUp) LOG("NET", "server disconnected");
      hub.serverUp = false;
      break;
    case WStype_TEXT:
      handleText(payload, len);
      break;
    default: break;
  }
}

static void beginWs() {
  String url = String("/ws/device?id=") + DEVICE_ID + "&key=" + DEVICE_KEY;
  LOG("NET", "server %s://%s:%u", net.tls ? "wss" : "ws", net.host, net.port);
  if (net.tls) ws.beginSSL(net.host, net.port, url.c_str());
  else ws.begin(net.host, net.port, url.c_str());
  ws.onEvent(onWsEvent);
  ws.setReconnectInterval(3000);
  wsBegun = true;
}

void initCommunication(CommandHandler onCmd, ConnectHandler onConnect) {
  cmdHandler = onCmd;
  connectHandler = onConnect;
  startWifi();
}

void commReconfigure() {
  LOG("NET", "network settings changed, reconnecting");
  if (wsBegun) { ws.disconnect(); wsBegun = false; }
  hub.serverUp = false; hub.authError = false;
  startWifi();
}

void updateCommunication() {
  bool up = WiFi.status() == WL_CONNECTED;
  if (up != hub.wifiUp) {
    hub.wifiUp = up;
    if (up) LOG("NET", "Wi-Fi up, IP %s, RSSI %d", WiFi.localIP().toString().c_str(), WiFi.RSSI());
    else LOG("NET", "Wi-Fi lost");
  }
  if (!up) {
    hub.serverUp = false;
    if (millis() - wifiStartedAt > 20000) startWifi();   // retry
    return;
  }
  if (!wsBegun) beginWs();
  ws.loop();
}

bool commConnected() { return hub.serverUp; }

bool commSend(JsonDocument& doc) {
  if (!hub.serverUp) return false;
  String out;
  serializeJson(doc, out);
  return ws.sendTXT(out);
}

bool commSendAudio(const int16_t* pcm, size_t samples) {
  if (!hub.serverUp) return false;
  return ws.sendBIN((uint8_t*)pcm, samples * sizeof(int16_t));
}

void commAck(uint32_t id, const char* cmd, bool ok, const char* msg) {
  JsonDocument d;
  d["t"] = "cmd_ack"; d["id"] = id; d["cmd"] = cmd; d["ok"] = ok;
  if (msg) d["msg"] = msg;
  commSend(d);
}
