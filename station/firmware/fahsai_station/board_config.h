// board_config.h: one source tree, the target is chosen at compile time from the macros
// the board package defines. Nothing here needs editing to switch boards.
//
//   Wio Terminal      Seeeduino:samd:seeed_wio_terminal      display (+ optional sensor input)
//   UNO R4 Minima     arduino:renesas_uno:minima             sensor node
//   UNO R4 WiFi       arduino:renesas_uno:unor4wifi          sensor node
//   ESP32-S3 N16R8    esp32:esp32:esp32s3:CDCOnBoot=cdc      sensor node (untested board)
//
// THE M702 DATA LINE: its logic-high voltage is not stated anywhere. Only the UNO R4 has
// 5 V tolerant pins. Never connect the sensor's TXD to a Wio Terminal or ESP32 pin before
// its high level has been measured (probe sketch, gate A) and, if it is above 3.6 V,
// divided down. See planning/03_WIRING_AND_BRINGUP.md.
#ifndef FAHSAI_BOARD_CONFIG_H
#define FAHSAI_BOARD_CONFIG_H

#define FAHSAI_FW "fahsai-station 0.1.0"
#define FAHSAI_SENSOR_NAME "M702-UART"
#define FAHSAI_HOST_BAUD 115200
#define FAHSAI_SENSOR_BAUD 9600  // 8N1, the module transmits by itself, it has no receive pin

#if defined(ARDUINO_UNOR4_MINIMA) || defined(ARDUINO_UNOR4_WIFI)

  // UNO R4. Serial = USB (Minima: native USB; WiFi: through the on-board bridge chip).
  // Sensor TXD -> D0 (Serial1 RX). D1 (Serial1 TX) stays unconnected.
  #define FAHSAI_BOARD_UNO_R4 1
  #define FAHSAI_BOARD_NAME "uno_r4"
  #define FAHSAI_HAS_DISPLAY 0
  #define FAHSAI_FIXED_SENSOR 1
  #define FAHSAI_SENSOR_SERIAL Serial1
  #define FAHSAI_SENSOR_BEGIN() Serial1.begin(FAHSAI_SENSOR_BAUD)
  #define FAHSAI_FRAME_LED LED_BUILTIN  // toggles on every valid frame
  #if defined(ARDUINO_UNOR4_MINIMA)
    // Native USB: availableForWrite() is the free space of the USB buffer (256 bytes).
    #define FAHSAI_TX_NEEDS_ROOM 1
  #else
    // UART to the bridge chip: a write always completes (about 17 ms for a 200-byte line),
    // with or without a USB host, so the board behaves the same on a wall charger.
    #define FAHSAI_TX_NEEDS_ROOM 0
    // UNO R4 WiFi: the same lines are also served over Wi-Fi (net_r4wifi.cpp, interface
    // section 10). Networks come from arduino_secrets.h; without that file Wi-Fi is "off".
    #define FAHSAI_HAS_NET 1
  #endif

#elif defined(ARDUINO_WIO_TERMINAL) || defined(WIO_TERMINAL)

  // Wio Terminal. Serial = USB. Serial1 RX = BCM15 = pin 10 of the 40-pin header.
  // In the installed core (Seeeduino:samd 1.8.6) variant.h picks the Serial1 pins with
  // `#if ROLE`; boards.txt sets -DROLE=0 for the default menu entry "Master", which gives
  // PIN_SERIAL1_RX = 41 = BCM15 (pin 10) and PIN_SERIAL1_TX = 40 = BCM14 (pin 8).
  // With "Slave" (-DROLE=1) the two swap, so that build is refused.
  #if defined(ROLE) && (ROLE != 0)
    #error "Wio Terminal: select Tools > Role > Master. With Slave, Serial1 RX moves to header pin 8."
  #endif
  #define FAHSAI_BOARD_WIO 1
  #define FAHSAI_BOARD_NAME "wio_terminal"
  #define FAHSAI_HAS_DISPLAY 1
  #define FAHSAI_FIXED_SENSOR 0  // display until valid frames arrive on Serial1
  #define FAHSAI_SENSOR_SERIAL Serial1
  #define FAHSAI_SENSOR_BEGIN() Serial1.begin(FAHSAI_SENSOR_BAUD)
  // The core drops writes itself while the host has the port closed (DTR low).
  #define FAHSAI_TX_NEEDS_ROOM 0

#elif defined(ARDUINO_ARCH_ESP32)

  // ESP32-S3 N16R8 core board, socket marked USB. Sensor TXD -> GPIO4 (Serial1 RX).
  // Not to be used on this board: GPIO 0, 3, 19, 20, 35-37, 43-46, 48.
  #include "sdkconfig.h"
  #if !defined(CONFIG_IDF_TARGET_ESP32S3)
    #error "Only the ESP32-S3 is supported among ESP32 boards."
  #endif
  #if !ARDUINO_USB_CDC_ON_BOOT && !defined(FAHSAI_ALLOW_UART0_SERIAL)
    #error "ESP32-S3: select Tools > USB CDC On Boot > Enabled (FQBN option CDCOnBoot=cdc), so that Serial is the socket marked USB."
  #endif
  #define FAHSAI_BOARD_ESP32S3 1
  #define FAHSAI_BOARD_NAME "esp32s3"
  #define FAHSAI_HAS_DISPLAY 0
  #define FAHSAI_FIXED_SENSOR 1
  #define FAHSAI_SENSOR_RX_PIN 4
  #define FAHSAI_SENSOR_SERIAL Serial1
  #define FAHSAI_SENSOR_BEGIN() Serial1.begin(FAHSAI_SENSOR_BAUD, SERIAL_8N1, FAHSAI_SENSOR_RX_PIN, -1)
  #define FAHSAI_TX_NEEDS_ROOM 1

#else
  #error "Unsupported board. Targets: Wio Terminal, UNO R4 Minima, UNO R4 WiFi, ESP32-S3."
#endif

#ifndef FAHSAI_BOARD_WIO
  #define FAHSAI_BOARD_WIO 0
#endif
#ifndef FAHSAI_BOARD_UNO_R4
  #define FAHSAI_BOARD_UNO_R4 0
#endif
#ifndef FAHSAI_BOARD_ESP32S3
  #define FAHSAI_BOARD_ESP32S3 0
#endif
#ifndef FAHSAI_HAS_NET
  #define FAHSAI_HAS_NET 0
#endif

#endif
