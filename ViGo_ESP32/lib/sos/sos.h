#ifndef VIGO_SOS_H
#define VIGO_SOS_H
#include <Arduino.h>

// SOS push button on the SOS module. Holding it for SOS_HOLD_MS raises an SOS.
struct SosCallbacks {
  void (*onCountdown)(int remaining);   // 3, 2, 1 while held
  void (*onCancel)();                   // released early
  void (*onTrigger)();                  // held for the full time
};

void initSOS(const SosCallbacks& cb);
void updateSOS();
bool sosButtonDown();

#endif
