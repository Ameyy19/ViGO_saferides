#ifndef VIGO_IMU_H
#define VIGO_IMU_H
#include <Arduino.h>

struct ImuData { bool ok; float ax, ay, az, g, tilt, temp; };

bool imuBegin();
void imuLoop();
ImuData imuGet();
bool imuTakeImpact(float* peakG);   // true once after a hard knock / crash-like spike

#endif
