#include "mic.h"
#include <driver/i2s.h>
#include <pins.h>
#include <constants.h>
#include <vigo_debug.h>

#define MIC_PORT I2S_NUM_0

static MicSink sinkFn = nullptr;
static bool ready = false, streaming = false;
static int16_t frame[MIC_FRAME_SAMPLES];
static size_t fill = 0;
static int32_t rawBuf[256];
static int32_t dcAcc = 0;      // DC removal state
static int level = 0;
static int32_t pairSum = 0; static bool havePair = false;

bool micBegin(MicSink sink) {
  sinkFn = sink;
  i2s_config_t cfg = {};
  cfg.mode = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_RX);
  cfg.sample_rate = MIC_CAPTURE_RATE;
  cfg.bits_per_sample = I2S_BITS_PER_SAMPLE_32BIT;            // INMP441 sends 24-bit data in 32-bit slots
  cfg.channel_format = MIC_USE_RIGHT_CHANNEL ? I2S_CHANNEL_FMT_ONLY_RIGHT : I2S_CHANNEL_FMT_ONLY_LEFT;
  cfg.communication_format = I2S_COMM_FORMAT_STAND_I2S;
  cfg.intr_alloc_flags = ESP_INTR_FLAG_LEVEL1;
  cfg.dma_buf_count = 8;
  cfg.dma_buf_len = 256;
  cfg.use_apll = false;
  cfg.tx_desc_auto_clear = false;
  cfg.fixed_mclk = 0;

  i2s_pin_config_t pins = {};
  pins.mck_io_num = I2S_PIN_NO_CHANGE;
  pins.bck_io_num = PIN_MIC_SCK;
  pins.ws_io_num = PIN_MIC_WS;
  pins.data_out_num = I2S_PIN_NO_CHANGE;
  pins.data_in_num = PIN_MIC_SD;

  if (i2s_driver_install(MIC_PORT, &cfg, 0, nullptr) != ESP_OK) { LOG("MIC", "i2s install failed"); return false; }
  if (i2s_set_pin(MIC_PORT, &pins) != ESP_OK) { LOG("MIC", "i2s pins failed"); return false; }
  i2s_stop(MIC_PORT);
  ready = true;
  LOG("MIC", "INMP441 ready (WS %d, SCK %d, SD %d)", PIN_MIC_WS, PIN_MIC_SCK, PIN_MIC_SD);
  return true;
}

void micStart() {
  if (!ready || streaming) return;
  i2s_zero_dma_buffer(MIC_PORT);
  i2s_start(MIC_PORT);
  fill = 0; havePair = false;
  streaming = true;
  LOG("MIC", "streaming ON");
}

void micStop() {
  if (!ready || !streaming) return;
  i2s_stop(MIC_PORT);
  streaming = false;
  level = 0;
  LOG("MIC", "streaming OFF");
}

bool micStreaming() { return streaming; }
int micLevel() { return level; }

void micLoop() {
  if (!streaming) return;
  size_t got = 0;
  // non-blocking: take whatever the DMA has collected
  while (i2s_read(MIC_PORT, rawBuf, sizeof(rawBuf), &got, 0) == ESP_OK && got > 0) {
    size_t n = got / 4;
    for (size_t i = 0; i < n; i++) {
      int32_t s = rawBuf[i] >> 8;              // 24-bit signed sample
      dcAcc += (s - dcAcc) >> 10;              // slow DC tracker
      s -= dcAcc;
      // 16 kHz -> 8 kHz: average pairs (simple low-pass + decimate)
      if (!havePair) { pairSum = s; havePair = true; continue; }
      int32_t v = (pairSum + s) >> (MIC_GAIN_SHIFT - 7);   // scale 24-bit to 16-bit with gain
      havePair = false;
      if (v > 32767) v = 32767; else if (v < -32768) v = -32768;
      frame[fill++] = (int16_t)v;
      if (fill == MIC_FRAME_SAMPLES) {
        int32_t peak = 0;
        for (size_t k = 0; k < fill; k++) { int32_t a = abs(frame[k]); if (a > peak) peak = a; }
        level = peak * 100 / 32768;
        if (sinkFn) sinkFn(frame, fill);
        fill = 0;
      }
    }
    if (got < sizeof(rawBuf)) break;
  }
}
