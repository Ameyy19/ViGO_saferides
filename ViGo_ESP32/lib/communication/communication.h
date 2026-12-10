#ifndef VIGO_COMMUNICATION_H
#define VIGO_COMMUNICATION_H
#include <Arduino.h>
#include <ArduinoJson.h>

// Wi-Fi + WebSocket link to the ViGo server (protocol: ViGo_Web/docs/PROTOCOL.md)
typedef void (*CommandHandler)(const char* cmd, JsonObjectConst args, uint32_t id);
typedef void (*ConnectHandler)();   // called each time the server link comes up (send hello)

void initCommunication(CommandHandler onCmd, ConnectHandler onConnect);
void updateCommunication();
void commReconfigure();             // Wi-Fi / server settings changed (e.g. over Bluetooth)
bool commConnected();
bool commSend(JsonDocument& doc);
bool commSendAudio(const int16_t* pcm, size_t samples);
void commAck(uint32_t id, const char* cmd, bool ok, const char* msg = nullptr);

#endif
