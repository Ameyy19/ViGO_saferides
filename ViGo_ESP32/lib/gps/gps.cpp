#include "gps.h"
#include <TinyGPSPlus.h>
#include <pins.h>
#include <constants.h>

static TinyGPSPlus tg;
static uint32_t lastCharsAt = 0, lastCount = 0;

void gpsBegin() {
  Serial2.begin(GPS_BAUD, SERIAL_8N1, PIN_GPS_RX, PIN_GPS_TX);
}

void gpsLoop() {
  while (Serial2.available()) tg.encode(Serial2.read());
  if (tg.charsProcessed() != lastCount) { lastCount = tg.charsProcessed(); lastCharsAt = millis(); }
}

GpsData gpsGet() {
  GpsData g = {};
  g.alive = lastCount > 0 && millis() - lastCharsAt < 3000;
  g.fix = tg.location.isValid() && tg.location.age() < 3000;
  if (g.fix) { g.lat = tg.location.lat(); g.lng = tg.location.lng(); }
  g.speedKmh = tg.speed.isValid() && g.fix ? tg.speed.kmph() : 0;
  if (g.speedKmh < 2.0f) g.speedKmh = 0;          // ignore GPS jitter when parked
  g.course = tg.course.isValid() ? tg.course.deg() : 0;
  g.altitude = tg.altitude.isValid() ? tg.altitude.meters() : 0;
  g.hdop = tg.hdop.isValid() ? tg.hdop.hdop() : 99.9f;
  g.sats = tg.satellites.isValid() ? tg.satellites.value() : 0;
  return g;
}
