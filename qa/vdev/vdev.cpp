// QA virtual station: the firmware's own board-independent code (station.cpp, proto.cpp,
// m702.cpp, compiled unchanged) driven the way fahsai_station.ino drives it, with
//   Serial1 (the M702)  replaced by bytes given on stdin,
//   Serial  (USB)       replaced by one TCP connection (the bridge connects with --tcp),
//   millis()            replaced by the host's monotonic clock (plus an explicit jump command).
// Everything the firmware emits is the firmware's real line. Nothing here is a measurement:
// the bytes fed in are synthetic test frames.
//
// Not covered by this program: the sketch glue (UART at 9600, USB CDC, dropped-line logic,
// boot id generation, LED), the screen drawing (display_wio.cpp), and any real timing.
//
//   vdev --board uno_r4|wio_terminal|esp32s3 [--fw "<text>"]
// stdin, one command per line:
//   B <hex>   these sensor bytes arrive now
//   J <ms>    the device clock jumps ahead by <ms> (as if that long passed with no sensor bytes)
//   R         board reset: new Station, new boot id, clock back to 0, connection kept
//   X         drop the host connection (unplug), keep listening
//   V         print the screen model (what the display code would be asked to show)
//   Q         quit
// stdout: "PORT <n>", then "OUT <up_ms> <line>" for every line the firmware emits,
//         "VIEW ..." for V, "HOST connected|closed".
#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <chrono>
#include <csignal>
#include <cstdio>
#include <cstring>
#include <random>
#include <string>

#include "station.h"

static int g_client = -1;
static unsigned long g_tx_dropped = 0;
static uint32_t g_now = 0;

static void host_write(void*, const char* line, size_t len) {
  // like the sketch: a line the host side cannot take is dropped, never queued
  printf("OUT %u %.*s", (unsigned)g_now, (int)len, line);
  if (len == 0 || line[len - 1] != '\n') printf("\n");
  fflush(stdout);
  if (g_client < 0) {
    g_tx_dropped++;
    return;
  }
  ssize_t n = send(g_client, line, len, 0);
  if (n != (ssize_t)len) g_tx_dropped++;
}

static int hexval(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static uint64_t mono_ms() {
  using namespace std::chrono;
  return (uint64_t)duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count();
}

static void print_view(const fahsai::Station& st, uint32_t now) {
  fahsai::View v;
  st.view(now, &v);
  static const char* kinds[] = {"NO_LINK", "NO_SENSOR_DATA", "LIVE", "STALE"};
  static const char* srcs[] = {"NONE", "LOCAL", "HOST"};
  printf("VIEW kind=%s source=%s simulated=%d role=%s", kinds[v.kind], srcs[v.source], v.simulated ? 1 : 0,
         st.role() == fahsai::ROLE_SENSOR ? "sensor" : "display");
  if (v.has_pm25) printf(" pm25=%d", (int)v.pm25); else printf(" pm25=-");
  if (v.has_pm10) printf(" pm10=%d", (int)v.pm10); else printf(" pm10=-");
  if (v.has_tc) printf(" tc_x10=%d", (int)v.tc_x10); else printf(" tc_x10=-");
  if (v.has_rh) printf(" rh_x10=%d", (int)v.rh_x10); else printf(" rh_x10=-");
  if (v.age_known) printf(" age_ms=%u", (unsigned)v.age_ms); else printf(" age_ms=-");
  printf(" quality_bad=%d voc_warming=%d", v.quality_bad ? 1 : 0, v.voc_warming ? 1 : 0);
  if (v.has_seq) printf(" seq=%u", (unsigned)v.seq); else printf(" seq=-");
  printf(" d_ok=%u d_bad=%u queries=%u\n", (unsigned)st.host_counters().d_ok, (unsigned)st.host_counters().d_bad,
         (unsigned)st.host_counters().queries);
  fflush(stdout);
}

int main(int argc, char** argv) {
  std::string board = "uno_r4";
  std::string fw = "fahsai-station 0.1.0 qa-virtual";
  for (int i = 1; i + 1 < argc; i += 2) {
    if (!strcmp(argv[i], "--board")) board = argv[i + 1];
    else if (!strcmp(argv[i], "--fw")) fw = argv[i + 1];
  }
  const bool wio = board == "wio_terminal";
  static fahsai::Config cfg;
  cfg.fw = fw.c_str();
  cfg.board = board.c_str();
  cfg.sensor = "M702-UART";
  cfg.has_display = wio;      // board_config.h: only the Wio Terminal has a screen
  cfg.fixed_sensor = !wio;    // the Wio starts as a display and becomes a sensor when frames arrive

  int srv = socket(AF_INET, SOCK_STREAM, 0);
  int one = 1;
  setsockopt(srv, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
  sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = 0;
  if (bind(srv, (sockaddr*)&addr, sizeof(addr)) != 0 || listen(srv, 2) != 0) {
    perror("listen");
    return 1;
  }
  socklen_t alen = sizeof(addr);
  getsockname(srv, (sockaddr*)&addr, &alen);
  printf("PORT %d\n", (int)ntohs(addr.sin_port));
  fflush(stdout);
  signal(SIGPIPE, SIG_IGN);

  std::random_device rd;
  fahsai::Station* st = new fahsai::Station();
  uint64_t epoch = mono_ms();
  uint64_t jump = 0;
  g_now = 0;
  st->begin(cfg, (uint32_t)rd(), g_now, host_write, 0);

  std::string inbuf;
  bool running = true;
  while (running) {
    pollfd fds[3];
    fds[0].fd = 0; fds[0].events = POLLIN;
    fds[1].fd = srv; fds[1].events = POLLIN;
    fds[2].fd = g_client; fds[2].events = POLLIN;
    poll(fds, g_client >= 0 ? 3 : 2, 5);
    g_now = (uint32_t)(mono_ms() - epoch + jump);

    if (fds[1].revents & POLLIN) {
      int c = accept(srv, 0, 0);
      if (c >= 0) {
        if (g_client >= 0) close(g_client);
        g_client = c;
        setsockopt(c, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
        printf("HOST connected\n");
        fflush(stdout);
      }
    }
    if (g_client >= 0 && (fds[2].revents & (POLLIN | POLLHUP | POLLERR))) {
      char buf[512];
      ssize_t n = recv(g_client, buf, sizeof(buf), 0);
      if (n <= 0) {
        close(g_client);
        g_client = -1;
        printf("HOST closed\n");
        fflush(stdout);
      } else {
        for (ssize_t i = 0; i < n; i++) st->host_byte((uint8_t)buf[i], g_now);
      }
    }
    if (fds[0].revents & (POLLIN | POLLHUP)) {
      char buf[4096];
      ssize_t n = read(0, buf, sizeof(buf));
      if (n <= 0) break;
      inbuf.append(buf, (size_t)n);
      size_t pos;
      while ((pos = inbuf.find('\n')) != std::string::npos) {
        std::string line = inbuf.substr(0, pos);
        inbuf.erase(0, pos + 1);
        if (line.empty()) continue;
        const char cmd = line[0];
        const std::string arg = line.size() > 2 ? line.substr(2) : "";
        if (cmd == 'B') {
          for (size_t i = 0; i + 1 < arg.size(); i += 2) {
            int hi = hexval(arg[i]), lo = hexval(arg[i + 1]);
            if (hi < 0 || lo < 0) break;
            st->sensor_byte((uint8_t)(hi * 16 + lo), g_now);
          }
        } else if (cmd == 'J') {
          jump += (uint64_t)strtoull(arg.c_str(), 0, 10);
          g_now = (uint32_t)(mono_ms() - epoch + jump);
        } else if (cmd == 'R') {
          delete st;
          st = new fahsai::Station();
          epoch = mono_ms();
          jump = 0;
          g_now = 0;
          st->begin(cfg, (uint32_t)rd(), g_now, host_write, 0);
        } else if (cmd == 'X') {
          if (g_client >= 0) {
            close(g_client);
            g_client = -1;
            printf("HOST closed\n");
            fflush(stdout);
          }
        } else if (cmd == 'V') {
          print_view(*st, g_now);
        } else if (cmd == 'Q') {
          running = false;
        }
      }
    }
    st->tick(g_now);
  }
  if (g_client >= 0) close(g_client);
  close(srv);
  delete st;
  return 0;
}
