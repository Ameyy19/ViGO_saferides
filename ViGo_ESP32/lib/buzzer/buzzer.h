#ifndef VIGO_BUZZER_H
#define VIGO_BUZZER_H
#include <Arduino.h>

enum class Tone : uint8_t { NONE, BOOT, SOS, TRACKING, TICK, LOCATE, ACK, TEST, CONNECTED };

void buzzerBegin();
void buzzerLoop();
void buzzerPlay(Tone t);    // starts a pattern (SOS and TRACKING repeat until stopped)
void buzzerStop();
bool buzzerBusy();

#endif
