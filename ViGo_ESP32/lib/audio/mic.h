#ifndef VIGO_MIC_H
#define VIGO_MIC_H
#include <Arduino.h>

// INMP441 I2S microphone. Captures at 16 kHz and hands 8 kHz 16-bit PCM frames to a sink.
typedef void (*MicSink)(const int16_t* pcm, size_t samples);

bool micBegin(MicSink sink);
void micStart();      // start streaming (SOS / tracking)
void micStop();
bool micStreaming();
void micLoop();       // call often from loop()
int micLevel();       // 0..100 rough loudness of the last frame (for debugging)

#endif
