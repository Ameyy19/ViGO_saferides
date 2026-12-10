#ifndef VIGO_SECRETS_H
#define VIGO_SECRETS_H
// Defaults used on first boot. The passenger app can later change Wi-Fi and server over Bluetooth
// (Me > ViGo hub > Set hub Wi-Fi / server); those settings are saved on the hub and win over these.

#define WIFI_SSID       "YourWiFiOrHotspot"
#define WIFI_PASSWORD   "YourPassword"

// Laptop on the same Wi-Fi:  SERVER_HOST "192.168.1.20", SERVER_PORT 8080, SERVER_TLS 0
// Cloudflare tunnel / cloud: SERVER_HOST "abc-xyz.trycloudflare.com", SERVER_PORT 443, SERVER_TLS 1
#define SERVER_HOST     "192.168.1.20"
#define SERVER_PORT     8080
#define SERVER_TLS      0

// From the admin panel: Devices > ViGo 1 > Connection
#define DEVICE_ID       "VIGO-001"
#define DEVICE_KEY      "vigo-dev-key-001"

#endif
