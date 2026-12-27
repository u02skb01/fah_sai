// Copy this file to arduino_secrets.h (which is gitignored) and fill in real values.
// These are placeholders. Never commit, print or share the real file.
//
// Used only on the UNO R4 WiFi. Without arduino_secrets.h the firmware still builds and runs
// over USB, with "wifi":"off" in its lines.
//
// Note: the Wi-Fi module takes the name and the password as one comma-separated command,
// so neither may contain a comma.
#ifndef FAHSAI_ARDUINO_SECRETS_H
#define FAHSAI_ARDUINO_SECRETS_H

// Networks to join, tried in this order. Only the first is required.
#define FAHSAI_WIFI_1_SSID "your-network-name"
#define FAHSAI_WIFI_1_PASS "your-network-password"
// #define FAHSAI_WIFI_2_SSID "phone-hotspot-name"
// #define FAHSAI_WIFI_2_PASS "phone-hotspot-password"
// #define FAHSAI_WIFI_3_SSID "third-network-name"
// #define FAHSAI_WIFI_3_PASS "third-network-password"

// The station's own network, opened when pin D7 is tied to GND at start.
// The password needs at least 8 characters.
#define FAHSAI_AP_SSID "fahsai-station"
#define FAHSAI_AP_PASS "change-this-password"

#endif
