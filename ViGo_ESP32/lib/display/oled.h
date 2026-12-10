#ifndef VIGO_OLED_H
#define VIGO_OLED_H
#include <Arduino.h>

struct ScreenData {
  bool gpsFix; uint8_t sats; float speedKmh;
  int rssi; bool hasBattery; float battery;
};

bool oledBegin();
bool oledOk();
void oledBootLogo();              // big "ViGo" splash
void oledMessage(const char* l1, const char* l2 = "");
void oledRender(const ScreenData& s);   // draws the screen for the current mode

#endif
