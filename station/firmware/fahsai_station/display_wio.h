// display_wio.h: the Wio Terminal screen (320x240, landscape). Compiled only for the Wio.
#ifndef FAHSAI_DISPLAY_WIO_H
#define FAHSAI_DISPLAY_WIO_H

#include "board_config.h"

#if FAHSAI_BOARD_WIO

#include <stdint.h>

#include "station.h"

void wio_display_begin();

// Polls button A (toggles the diagnostics page) and redraws when due. Call every loop pass.
void wio_display_tick(const fahsai::Station& station, uint32_t now_ms, uint32_t tx_dropped);

#endif
#endif
