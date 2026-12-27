// net_r4wifi.h: wireless link of the UNO R4 WiFi (interface section 10). Compiled only there.
#ifndef FAHSAI_NET_R4WIFI_H
#define FAHSAI_NET_R4WIFI_H

#include "board_config.h"

#if FAHSAI_HAS_NET

#include <stddef.h>
#include <stdint.h>

#include "station.h"

// Call in setup() BEFORE Station::begin(), so the first hello already carries the wireless
// keys. `emit` is the sketch's one mirror function (USB and TCP).
void r4net_begin(fahsai::Station& station, fahsai::EmitFn emit, uint32_t now_ms);

// Call every loop pass. Joining a network blocks for seconds; everything else is short.
void r4net_tick(fahsai::Station& station, uint32_t now_ms);

// Sends one whole line to the TCP client if there is one. A failed write drops the client.
void r4net_send(const char* line, size_t len);

// True once after a network call kept the board busy for more than a second: the caller
// throws away the sensor bytes that piled up and tells the station (Station::note_blind).
bool r4net_take_blind(uint32_t* start_ms, uint32_t* end_ms);

#endif
#endif
