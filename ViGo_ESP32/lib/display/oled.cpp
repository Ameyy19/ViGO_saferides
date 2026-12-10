#include "oled.h"
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <constants.h>
#include <hub_state.h>

static Adafruit_SSD1306 oled(128, 64, &Wire, -1);
static bool ok = false;

bool oledBegin() {
  ok = oled.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR);
  if (ok) { oled.clearDisplay(); oled.setTextColor(SSD1306_WHITE); oled.display(); }
  return ok;
}
bool oledOk() { return ok; }

static void centered(const char* txt, int y, uint8_t size = 1, uint16_t color = SSD1306_WHITE) {
  int16_t x1, y1; uint16_t w, h;
  oled.setTextSize(size);
  oled.getTextBounds(txt, 0, y, &x1, &y1, &w, &h);
  oled.setTextColor(color);
  oled.setCursor((128 - (int)w) / 2, y);
  oled.print(txt);
  oled.setTextColor(SSD1306_WHITE);
}

void oledBootLogo() {
  if (!ok) return;
  oled.clearDisplay();
  centered("ViGo", 6, 4);                 // 4x scale = 24x32 px per glyph
  oled.fillRect(24, 42, 80, 2, SSD1306_WHITE);
  centered("SafeRide", 48, 1);
  oled.setTextSize(1);
  oled.setCursor(98, 56); oled.print(FW_VERSION);
  oled.display();
}

void oledMessage(const char* l1, const char* l2) {
  if (!ok) return;
  oled.clearDisplay();
  centered("ViGo", 4, 2);
  centered(l1, 30, 1);
  centered(l2, 44, 1);
  oled.display();
}

// ---- status bar: GPS | Wi-Fi bars | server | BLE | battery ----
static void statusBar(const ScreenData& s) {
  oled.setTextSize(1);
  oled.setCursor(0, 0);
  if (s.gpsFix) { oled.print("GPS"); oled.print(s.sats); } else oled.print((millis() / 500) % 2 ? "GPS-" : "GPS ");
  // Wi-Fi bars
  int bars = !hub.wifiUp ? 0 : s.rssi > -60 ? 3 : s.rssi > -72 ? 2 : 1;
  for (int i = 0; i < 3; i++) {
    int h = 2 + i * 2, x = 38 + i * 3;
    if (i < bars) oled.fillRect(x, 7 - h, 2, h, SSD1306_WHITE); else oled.drawPixel(x, 6, SSD1306_WHITE);
  }
  // server link
  if (hub.serverUp) oled.fillCircle(52, 3, 2, SSD1306_WHITE); else oled.drawCircle(52, 3, 2, SSD1306_WHITE);
  if (hub.bleClients > 0) { oled.setCursor(58, 0); oled.print("B"); }
  // clock (uptime-based placeholder until GPS time) / battery
  if (s.hasBattery) {
    oled.drawRect(104, 0, 20, 7, SSD1306_WHITE);
    oled.fillRect(124, 2, 2, 3, SSD1306_WHITE);
    int w = constrain((int)(s.battery * 18 / 100), 0, 18);
    oled.fillRect(105, 1, w, 5, SSD1306_WHITE);
    oled.setCursor(78, 0); oled.printf("%3d%%", (int)s.battery);
  }
  oled.drawFastHLine(0, 9, 128, SSD1306_WHITE);
}

static void netLine() {
  oled.setTextSize(1);
  oled.setCursor(0, 56);
  if (!hub.wifiUp) oled.print("Wi-Fi: connecting...");
  else if (hub.authError) oled.print("Server: key refused");
  else if (!hub.serverUp) oled.print("Server: connecting...");
  else if (hub.riderOn && hub.rider[0]) { oled.print("Passenger: "); oled.print(hub.rider); }
  else oled.print("Network OK");
}

static void normalScreen(const ScreenData& s) {
  oled.drawRoundRect(4, 13, 120, 17, 3, SSD1306_WHITE);
  centered("VEHICLE NORMAL", 18, 1);
  oled.setTextSize(1);
  oled.setCursor(0, 35); oled.print(hub.vehicle[0] ? hub.vehicle : hub.name);
  oled.setCursor(0, 45); oled.printf("%3d km/h", (int)s.speedKmh);
  oled.setCursor(64, 45); oled.print(s.gpsFix ? "GPS OK" : "GPS search");
  netLine();
}

static void countdownScreen(int n) {
  char b[4]; snprintf(b, sizeof(b), "%d", n);
  centered(b, 12, 4);
  centered("Hold for SOS", 46, 1);
  int w = (3 - n + 1) * 40;
  oled.drawRect(4, 56, 120, 6, SSD1306_WHITE);
  oled.fillRect(4, 56, min(w, 120), 6, SSD1306_WHITE);
}

static void sosScreen() {
  bool inv = (millis() / 500) % 2;
  if (inv) oled.fillRect(0, 11, 128, 20, SSD1306_WHITE);
  centered("! SOS !", 14, 2, inv ? SSD1306_BLACK : SSD1306_WHITE);
  centered("SOS Initiated", 34, 1);
  centered("Help arriving soon", 44, 1);
  centered("Vehicle being tracked", 55, 1);
}

static void trackingScreen(const ScreenData& s) {
  oled.fillRect(0, 12, 128, 13, SSD1306_WHITE);
  centered("TRACKING ACTIVE", 15, 1, SSD1306_BLACK);
  centered("Vehicle being", 30, 1);
  centered("monitored", 40, 1);
  char b[16]; snprintf(b, sizeof(b), "%d km/h", (int)s.speedKmh);
  oled.setCursor(0, 56); oled.setTextSize(1); oled.print(b);
  if ((millis() / 600) % 2) { oled.setCursor(98, 56); oled.print("REC"); }
}

void oledRender(const ScreenData& s) {
  if (!ok) return;
  oled.clearDisplay();
  if (hub.countdown > 0 && !(hub.mode == Mode::SOS && !hub.silent)) {
    countdownScreen(hub.countdown);
  } else {
    statusBar(s);
    // Silent SOS deliberately keeps the normal screen so the driver is not alerted.
    if (hub.mode == Mode::SOS && !hub.silent) sosScreen();
    else if (hub.mode == Mode::TRACKING) trackingScreen(s);
    else normalScreen(s);
  }
  oled.display();
}
