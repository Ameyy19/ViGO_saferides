#ifndef VIGO_HUB_STATE_H
#define VIGO_HUB_STATE_H
#include <Arduino.h>

enum class Mode : uint8_t { NORMAL = 0, SOS = 1, TRACKING = 2 };

struct NetConfig {
  char ssid[33];
  char pass[65];
  char host[96];
  uint16_t port;
  bool tls;
};

struct HubState {
  Mode mode = Mode::NORMAL;
  bool silent = false;          // silent SOS: no buzzer, normal screen, mic still streams
  int8_t countdown = 0;         // 3..1 while the SOS button is held
  uint32_t modeSince = 0;

  bool wifiUp = false;
  bool serverUp = false;
  bool authError = false;
  int bleClients = 0;

  char name[24] = "ViGo";       // pushed by the server (welcome / set_info)
  char vehicle[24] = "";
  char driver[32] = "";
  char rider[32] = "";          // passenger linked from the app
  bool riderOn = false;
};

extern HubState hub;
extern NetConfig net;

const char* modeName(Mode m);
void stateBegin();          // load saved mode, info and network config from flash (NVS)
void stateSaveMode();
void stateSaveInfo();
void stateSaveNet();

#endif
