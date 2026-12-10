#ifndef VIGO_CONSTANTS_H
#define VIGO_CONSTANTS_H

#define FW_VERSION              "1.1.0"
#define SERIAL_BAUD_RATE        115200

// SOS button
#define SOS_HOLD_MS             3000   // hold time to raise SOS
#define SOS_DEBOUNCE_MS         40

// Timing
#define TELEMETRY_INTERVAL_MS   1000
#define BLE_STATUS_INTERVAL_MS  2000
#define DISPLAY_INTERVAL_MS     200
#define IMU_INTERVAL_MS         20
#define BOOT_LOGO_MS            2200

// GPS
#define GPS_BAUD                9600   // NEO-6M default (NEO-M8N also defaults to 9600)

// Buzzer: 1 = active buzzer (on/off), 0 = passive buzzer (driven with a tone)
#define BUZZER_ACTIVE           1
#define BUZZER_TONE_HZ          2700

// Microphone (INMP441): captured at 16 kHz, sent to the server as 8 kHz 16-bit PCM
#define MIC_CAPTURE_RATE        16000
#define MIC_SEND_RATE           8000
#define MIC_FRAME_SAMPLES       512    // per WebSocket frame (64 ms)
#define MIC_GAIN_SHIFT          13     // lower = louder (11..15). 13 is a good start for speech in a cab
#define MIC_USE_RIGHT_CHANNEL   0      // set to 1 if L/R is tied to 3V3, or if you only get silence

// IMU
#define IMPACT_G                2.5f
#define IMPACT_COOLDOWN_MS      15000

// I2C addresses
#define OLED_ADDR               0x3C
#define MPU_ADDR                0x68
#define FUEL_ADDR               0x36

// BLE GATT (must match the passenger app: public/app/ble.js)
#define BLE_SERVICE_UUID        "a1f0c0de-0001-4c5e-9a1b-76669f000001"
#define BLE_INFO_UUID           "a1f0c0de-0002-4c5e-9a1b-76669f000001"
#define BLE_STATUS_UUID         "a1f0c0de-0003-4c5e-9a1b-76669f000001"
#define BLE_CMD_UUID            "a1f0c0de-0004-4c5e-9a1b-76669f000001"

#endif
