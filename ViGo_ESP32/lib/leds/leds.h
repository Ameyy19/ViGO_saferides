#ifndef VIGO_LEDS_H
#define VIGO_LEDS_H
#include <Arduino.h>

enum class SosLed : uint8_t { OFF, ON, SYNC, BLINK };   // SYNC = follows the buzzer pattern

void ledsBegin();
void ledsLoop();
void ledsSetSos(SosLed mode);
void ledsSyncSos(bool on);      // called by the buzzer when a synced pattern toggles

#endif
