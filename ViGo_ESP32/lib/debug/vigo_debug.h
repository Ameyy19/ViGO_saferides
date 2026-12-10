#ifndef VIGO_DEBUG_H
#define VIGO_DEBUG_H
#include <Arduino.h>
// Serial logging: LOG("GPS", "fix %d", n)
#define LOG(tag, fmt, ...) Serial.printf("[%7lu] %-5s " fmt "\n", (unsigned long)millis(), tag, ##__VA_ARGS__)
#endif
