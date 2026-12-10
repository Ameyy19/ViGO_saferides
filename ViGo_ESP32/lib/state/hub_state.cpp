#include "hub_state.h"
#include <Preferences.h>
#include <secrets.h>

HubState hub;
NetConfig net;
static Preferences prefs;

const char* modeName(Mode m) {
  switch (m) {
    case Mode::SOS: return "sos";
    case Mode::TRACKING: return "tracking";
    default: return "normal";
  }
}

static void copyStr(char* dst, size_t n, const String& s) { strncpy(dst, s.c_str(), n - 1); dst[n - 1] = 0; }

void stateBegin() {
  prefs.begin("vigo", false);
  uint8_t m = prefs.getUChar("mode", 0);
  // An SOS survives power loss and reboots. Tracking does not (the server re-sends it if still wanted).
  hub.mode = (m == (uint8_t)Mode::SOS) ? Mode::SOS : Mode::NORMAL;
  hub.silent = hub.mode == Mode::SOS && prefs.getBool("silent", false);
  copyStr(hub.name, sizeof(hub.name), prefs.getString("name", "ViGo"));
  copyStr(hub.vehicle, sizeof(hub.vehicle), prefs.getString("vehicle", ""));
  copyStr(hub.driver, sizeof(hub.driver), prefs.getString("driver", ""));

  copyStr(net.ssid, sizeof(net.ssid), prefs.getString("ssid", WIFI_SSID));
  copyStr(net.pass, sizeof(net.pass), prefs.getString("pass", WIFI_PASSWORD));
  copyStr(net.host, sizeof(net.host), prefs.getString("host", SERVER_HOST));
  net.port = prefs.getUShort("port", SERVER_PORT);
  net.tls = prefs.getBool("tls", SERVER_TLS);
}

void stateSaveMode() {
  prefs.putUChar("mode", (uint8_t)hub.mode);
  prefs.putBool("silent", hub.silent);
}

void stateSaveInfo() {
  prefs.putString("name", hub.name);
  prefs.putString("vehicle", hub.vehicle);
  prefs.putString("driver", hub.driver);
}

void stateSaveNet() {
  prefs.putString("ssid", net.ssid);
  prefs.putString("pass", net.pass);
  prefs.putString("host", net.host);
  prefs.putUShort("port", net.port);
  prefs.putBool("tls", net.tls);
}
