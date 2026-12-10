#include "sos.h"
#include <pins.h>
#include <constants.h>

static SosCallbacks cbs = {nullptr, nullptr, nullptr};
static bool stableDown = false, lastRaw = false, fired = false;
static uint32_t rawChangedAt = 0, pressedAt = 0;
static int lastRemaining = 0;

void initSOS(const SosCallbacks& cb) {
  cbs = cb;
  pinMode(PIN_SOS_BUTTON, INPUT_PULLUP);   // button to GND
}

bool sosButtonDown() { return stableDown; }

void updateSOS() {
  uint32_t now = millis();
  bool raw = digitalRead(PIN_SOS_BUTTON) == LOW;
  if (raw != lastRaw) { lastRaw = raw; rawChangedAt = now; }
  if (now - rawChangedAt < SOS_DEBOUNCE_MS) return;

  if (raw && !stableDown) {                 // pressed
    stableDown = true; fired = false; pressedAt = now; lastRemaining = 0;
  } else if (!raw && stableDown) {          // released
    stableDown = false;
    if (!fired && lastRemaining > 0 && cbs.onCancel) cbs.onCancel();
    lastRemaining = 0;
  }

  if (stableDown && !fired) {
    uint32_t held = now - pressedAt;
    if (held >= SOS_HOLD_MS) {
      fired = true; lastRemaining = 0;
      if (cbs.onTrigger) cbs.onTrigger();
    } else {
      int remaining = (SOS_HOLD_MS - held + 999) / 1000;   // 3, 2, 1
      if (remaining != lastRemaining) {
        lastRemaining = remaining;
        if (cbs.onCountdown) cbs.onCountdown(remaining);
      }
    }
  }
}
