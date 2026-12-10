#include "leds.h"
#include <pins.h>
#include <hub_state.h>

static SosLed sosMode = SosLed::ON;

void ledsBegin() {
  pinMode(PIN_SOS_LED, OUTPUT);
  pinMode(PIN_STATUS_LED, OUTPUT);
  digitalWrite(PIN_SOS_LED, HIGH);
  digitalWrite(PIN_STATUS_LED, LOW);
}

void ledsSetSos(SosLed mode) {
  sosMode = mode;
  if (mode == SosLed::ON) digitalWrite(PIN_SOS_LED, HIGH);
  if (mode == SosLed::OFF) digitalWrite(PIN_SOS_LED, LOW);
}

void ledsSyncSos(bool on) {
  if (sosMode == SosLed::SYNC) digitalWrite(PIN_SOS_LED, on ? HIGH : LOW);
}

void ledsLoop() {
  uint32_t t = millis();
  if (sosMode == SosLed::BLINK) digitalWrite(PIN_SOS_LED, (t / 120) % 2);

  // Status LED: fast blink = no Wi-Fi, slow blink = Wi-Fi but no server,
  // double flash = server refused the device key, solid = connected.
  bool on;
  if (!hub.wifiUp) on = (t / 150) % 2;
  else if (hub.authError) { uint32_t p = t % 1500; on = p < 100 || (p > 250 && p < 350); }
  else if (!hub.serverUp) on = (t / 700) % 2;
  else on = true;
  digitalWrite(PIN_STATUS_LED, on);
}
