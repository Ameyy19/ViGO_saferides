#ifndef VIGO_BLE_LINK_H
#define VIGO_BLE_LINK_H
#include <Arduino.h>
#include <ArduinoJson.h>

// Bluetooth LE link to the passenger app (GATT service in docs/PROTOCOL.md).
// Writes from the phone are queued and handed to the handler from loop(), never from the BLE task.
typedef void (*BleCommandHandler)(JsonObjectConst msg);

void bleBegin(BleCommandHandler handler);
void bleLoop();
void bleSetInfo(const String& json);     // INFO characteristic (read)
void bleSetStatus(const String& json);   // STATUS characteristic (read + notify)
int bleClients();

#endif
