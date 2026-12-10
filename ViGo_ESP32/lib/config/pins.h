#ifndef VIGO_PINS_H
#define VIGO_PINS_H
// ViGo Hub pin map (ESP32-WROOM-32 DevKit V1). Change here if your wiring differs.

// ---- SOS module (JST) ----
#define PIN_SOS_BUTTON      33   // button to GND, INPUT_PULLUP (active LOW)
#define PIN_SOS_LED         13   // SOS module red LED (+) via 220-330 ohm resistor -> LED_CTRL (JST pin 5)

// ---- INMP441 I2S microphone ----
// INMP441: VDD -> 3V3, GND -> GND, L/R -> GND (left channel)
#define PIN_MIC_WS          25   // INMP441 WS  (LRCLK)
#define PIN_MIC_SCK         26   // INMP441 SCK (BCLK)
#define PIN_MIC_SD          27   // INMP441 SD  (data out)

// ---- Hub ----
#define PIN_BUZZER           4   // 1k -> 2N2222 base, buzzer on collector (5V active buzzer)
#define PIN_STATUS_LED       2   // on-board blue LED: connection status

// ---- Shared I2C: SSD1306 OLED (0x3C), MPU6050 (0x68), MAX17048 (0x36, optional) ----
#define PIN_I2C_SDA         21
#define PIN_I2C_SCL         22

// ---- GPS (NEO-6M / NEO-M8N) on UART2 ----
#define PIN_GPS_RX          16   // ESP32 RX2 <- GPS TX
#define PIN_GPS_TX          17   // ESP32 TX2 -> GPS RX

// ---- Reserved for later (SIM7600 4G modem, not used by this firmware yet) ----
#define PIN_MODEM_RX        18
#define PIN_MODEM_TX        19

#endif
