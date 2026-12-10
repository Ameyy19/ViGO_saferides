#include "fuel_gauge.h"
#include <Wire.h>
#include <constants.h>

static bool ok = false;
static float pct = 0, volts = 0;
static uint32_t lastRead = 0;

static bool read16(uint8_t reg, uint16_t* v) {
  Wire.beginTransmission(FUEL_ADDR); Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((uint16_t)FUEL_ADDR, (uint8_t)2) != 2) return false;
  *v = (Wire.read() << 8) | Wire.read();
  return true;
}

static void refresh() {
  if (!ok || (lastRead && millis() - lastRead < 5000)) return;
  lastRead = millis();
  uint16_t v;
  if (read16(0x04, &v)) pct = constrain(v / 256.0f, 0.0f, 100.0f);
  if (read16(0x02, &v)) volts = v * 78.125e-6f;
}

bool fuelBegin() {
  uint16_t v;
  ok = read16(0x08, &v);   // VERSION register answers -> chip present
  refresh();
  return ok;
}
bool fuelOk() { return ok; }
float fuelPercent() { refresh(); return pct; }
float fuelVolts() { refresh(); return volts; }
