#include "imu.h"
#include <Wire.h>
#include <constants.h>

static ImuData d = {false, 0, 0, 1, 1, 0, 0};
static uint32_t lastRead = 0, lastImpact = 0;
static bool impactFlag = false;
static float impactPeak = 0;

static bool wr(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(MPU_ADDR); Wire.write(reg); Wire.write(val);
  return Wire.endTransmission() == 0;
}

bool imuBegin() {
  Wire.beginTransmission(MPU_ADDR);
  if (Wire.endTransmission() != 0) { d.ok = false; return false; }
  wr(0x6B, 0x00);   // wake up
  wr(0x1A, 0x03);   // DLPF ~44 Hz
  wr(0x1C, 0x08);   // accel +-4 g  (8192 LSB/g)
  wr(0x1B, 0x00);   // gyro +-250 dps
  d.ok = true;
  return true;
}

void imuLoop() {
  if (!d.ok || millis() - lastRead < IMU_INTERVAL_MS) return;
  lastRead = millis();
  Wire.beginTransmission(MPU_ADDR); Wire.write(0x3B);
  if (Wire.endTransmission(false) != 0) return;
  if (Wire.requestFrom((uint16_t)MPU_ADDR, (uint8_t)8) != 8) return;
  int16_t raw[4];
  for (int i = 0; i < 4; i++) raw[i] = (int16_t)((Wire.read() << 8) | Wire.read());
  d.ax = raw[0] / 8192.0f; d.ay = raw[1] / 8192.0f; d.az = raw[2] / 8192.0f;
  d.temp = raw[3] / 340.0f + 36.53f;
  d.g = sqrtf(d.ax * d.ax + d.ay * d.ay + d.az * d.az);
  d.tilt = d.g > 0.1f ? acosf(constrain(fabsf(d.az) / d.g, 0.0f, 1.0f)) * 57.2958f : 0;
  if (d.g > IMPACT_G && millis() - lastImpact > IMPACT_COOLDOWN_MS) {
    lastImpact = millis(); impactFlag = true; impactPeak = d.g;
  }
}

ImuData imuGet() { return d; }

bool imuTakeImpact(float* peakG) {
  if (!impactFlag) return false;
  impactFlag = false;
  if (peakG) *peakG = impactPeak;
  return true;
}
