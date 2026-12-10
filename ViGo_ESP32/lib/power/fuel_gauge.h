#ifndef VIGO_FUEL_GAUGE_H
#define VIGO_FUEL_GAUGE_H
#include <Arduino.h>

// MAX17048 1S Li-ion fuel gauge (optional). If it is not fitted, battery is simply not reported.
bool fuelBegin();
bool fuelOk();
float fuelPercent();   // 0..100
float fuelVolts();

#endif
