#include "buzzer.h"
#include <pins.h>
#include <constants.h>
#include <leds.h>

// Patterns: alternating ON/OFF durations in ms, starting with ON.
static const uint16_t P_BOOT[]      = {90, 70, 90, 70, 380, 0};
// Morse "SOS": ... --- ...  (dot 150 ms, dash 450 ms)
static const uint16_t P_SOS[]       = {150, 150, 150, 150, 150, 450, 450, 150, 450, 150, 450, 450, 150, 150, 150, 150, 150, 1200};
static const uint16_t P_TRACKING[]  = {70, 110, 70, 4750};          // double chirp every 5 s
static const uint16_t P_TICK[]      = {60, 0};
static const uint16_t P_LOCATE[]    = {100, 100, 100, 100, 100, 100, 100, 100, 100, 0};
static const uint16_t P_ACK[]       = {600, 0};
static const uint16_t P_TEST[]      = {200, 100, 200, 100, 200, 300, 800, 0};
static const uint16_t P_CONNECTED[] = {40, 60, 40, 0};

struct Pattern { const uint16_t* steps; uint8_t n; bool loop; bool ledSync; };
static Pattern cur = {nullptr, 0, false, false};
static uint8_t step = 0;
static uint32_t stepAt = 0;
static Tone curTone = Tone::NONE;

static void out(bool on) {
#if BUZZER_ACTIVE
  digitalWrite(PIN_BUZZER, on ? HIGH : LOW);
#else
  ledcWriteTone(0, on ? BUZZER_TONE_HZ : 0);
#endif
  if (cur.ledSync) ledsSyncSos(on);
}

void buzzerBegin() {
#if BUZZER_ACTIVE
  pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_BUZZER, LOW);
#else
  ledcSetup(0, BUZZER_TONE_HZ, 8);
  ledcAttachPin(PIN_BUZZER, 0);
  ledcWriteTone(0, 0);
#endif
}

void buzzerPlay(Tone t) {
  switch (t) {
    case Tone::BOOT:      cur = {P_BOOT, sizeof(P_BOOT) / 2, false, true}; break;
    case Tone::SOS:       cur = {P_SOS, sizeof(P_SOS) / 2, true, true}; break;
    case Tone::TRACKING:  cur = {P_TRACKING, sizeof(P_TRACKING) / 2, true, false}; break;
    case Tone::TICK:      cur = {P_TICK, sizeof(P_TICK) / 2, false, false}; break;
    case Tone::LOCATE:    cur = {P_LOCATE, sizeof(P_LOCATE) / 2, false, true}; break;
    case Tone::ACK:       cur = {P_ACK, sizeof(P_ACK) / 2, false, false}; break;
    case Tone::TEST:      cur = {P_TEST, sizeof(P_TEST) / 2, false, true}; break;
    case Tone::CONNECTED: cur = {P_CONNECTED, sizeof(P_CONNECTED) / 2, false, false}; break;
    default: buzzerStop(); return;
  }
  curTone = t;
  step = 0;
  stepAt = millis();
  out(true);
}

void buzzerStop() {
  out(false);
  cur = {nullptr, 0, false, false};
  curTone = Tone::NONE;
}

bool buzzerBusy() { return cur.steps != nullptr; }

void buzzerLoop() {
  if (!cur.steps) return;
  uint32_t now = millis();
  if (now - stepAt < cur.steps[step]) return;
  stepAt = now;
  step++;
  if (step >= cur.n) {
    if (!cur.loop) { buzzerStop(); return; }
    step = 0;
  }
  out(step % 2 == 0);   // even steps are ON
}
