#ifndef VIGO_GPS_H
#define VIGO_GPS_H
#include <Arduino.h>

struct GpsData {
  bool alive;      // module is sending NMEA
  bool fix;
  double lat, lng;
  float speedKmh, course, altitude, hdop;
  uint8_t sats;
};

void gpsBegin();
void gpsLoop();
GpsData gpsGet();

#endif
