#include "ble_link.h"
#include <NimBLEDevice.h>
#include <constants.h>
#include <secrets.h>
#include <vigo_debug.h>

static NimBLEServer* server = nullptr;
static NimBLECharacteristic* chInfo = nullptr;
static NimBLECharacteristic* chStatus = nullptr;
static BleCommandHandler handler = nullptr;
static volatile int clients = 0;

// small queue of incoming writes (filled in the BLE task, drained in loop)
#define QN 4
static char queue[QN][300];
static volatile uint8_t qHead = 0, qTail = 0;
static portMUX_TYPE qMux = portMUX_INITIALIZER_UNLOCKED;

class ServerCB : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer* s) override {
    clients = s->getConnectedCount();
    LOG("BLE", "phone connected (%d)", clients);
    NimBLEDevice::startAdvertising();          // allow another phone too
  }
  void onDisconnect(NimBLEServer* s) override {
    clients = s->getConnectedCount();
    LOG("BLE", "phone disconnected (%d)", clients);
    NimBLEDevice::startAdvertising();
  }
};

class CmdCB : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic* c) override {
    std::string v = c->getValue();
    portENTER_CRITICAL(&qMux);
    uint8_t next = (qHead + 1) % QN;
    if (next != qTail) {
      strncpy(queue[qHead], v.c_str(), sizeof(queue[0]) - 1);
      queue[qHead][sizeof(queue[0]) - 1] = 0;
      qHead = next;
    }
    portEXIT_CRITICAL(&qMux);
  }
};

void bleBegin(BleCommandHandler h) {
  handler = h;
  String name = String("ViGo-") + DEVICE_ID;
  NimBLEDevice::init(name.c_str());
  NimBLEDevice::setPower(ESP_PWR_LVL_P9);
  NimBLEDevice::setMTU(185);
  server = NimBLEDevice::createServer();
  server->setCallbacks(new ServerCB());
  NimBLEService* svc = server->createService(BLE_SERVICE_UUID);
  chInfo = svc->createCharacteristic(BLE_INFO_UUID, NIMBLE_PROPERTY::READ);
  chStatus = svc->createCharacteristic(BLE_STATUS_UUID, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY);
  NimBLECharacteristic* chCmd = svc->createCharacteristic(BLE_CMD_UUID, NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR);
  chCmd->setCallbacks(new CmdCB());
  chInfo->setValue(std::string("{}"));
  chStatus->setValue(std::string("{}"));
  svc->start();
  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  adv->addServiceUUID(BLE_SERVICE_UUID);
  adv->setScanResponse(true);
  adv->start();
  LOG("BLE", "advertising as %s", name.c_str());
}

void bleSetInfo(const String& json) { if (chInfo) chInfo->setValue(std::string(json.c_str())); }

void bleSetStatus(const String& json) {
  if (!chStatus) return;
  chStatus->setValue(std::string(json.c_str()));
  if (clients > 0) chStatus->notify();
}

int bleClients() { return clients; }

void bleLoop() {
  while (true) {
    char buf[300];
    bool have = false;
    portENTER_CRITICAL(&qMux);
    if (qTail != qHead) { memcpy(buf, queue[qTail], sizeof(buf)); qTail = (qTail + 1) % QN; have = true; }
    portEXIT_CRITICAL(&qMux);
    if (!have) break;
    JsonDocument doc;
    if (deserializeJson(doc, buf)) { LOG("BLE", "bad write: %s", buf); continue; }
    LOG("BLE", "<- %s", (const char*)(doc["c"] | "?"));
    if (handler) handler(doc.as<JsonObjectConst>());
  }
}
