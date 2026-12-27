"""QA station simulator core: transports and simulated devices.

Everything produced here is artificial test traffic. The simulated devices
always announce "sim": true in their hello, use the firmware name
"fahsai-qa-sim", and emit values on an obviously artificial sawtooth ramp.
Nothing produced by this module is a measurement.
"""
import fcntl
import json
import os
import random
import select
import socket
import struct
import termios
import threading
import time
import tty

import m702ref

SIM_FW = "fahsai-qa-sim 0.1.0"


# --------------------------------------------------------------------------- transports

class PtyTransport:
    """Pseudo-terminal. The bridge opens self.path with --port."""

    kind = "pty"

    def __init__(self):
        self.master, self.slave = os.openpty()
        tty.setraw(self.slave)
        os.set_blocking(self.master, False)
        self.path = os.ttyname(self.slave)
        self.lock = threading.Lock()
        self._unread_since = None

    def describe(self):
        return self.path

    def _queued(self):
        try:
            return struct.unpack("i", fcntl.ioctl(self.slave, termios.FIONREAD, b"\0\0\0\0"))[0]
        except OSError:
            return 0

    def write(self, data):
        """Like a USB serial port with no host: when nobody has read for a second, what is
        waiting is dropped, so a bridge that connects later does not get a backlog of old lines."""
        with self.lock:
            now = time.monotonic()
            if self._queued() == 0:
                self._unread_since = None
            elif self._unread_since is None:
                self._unread_since = now
            elif now - self._unread_since > 1.0:
                try:
                    termios.tcflush(self.slave, termios.TCIFLUSH)
                except OSError:
                    pass
                self._unread_since = None
            view = memoryview(data)
            progress = time.monotonic()
            while len(view):
                try:
                    n = os.write(self.master, view)
                    view = view[n:]
                    progress = time.monotonic()
                except BlockingIOError:
                    if time.monotonic() - progress > 0.3:      # the reader has stalled or is absent
                        try:
                            termios.tcflush(self.slave, termios.TCIFLUSH)
                        except OSError:
                            pass
                        self._unread_since = None
                        return
                    time.sleep(0.005)
                except OSError:
                    return

    def read(self):
        try:
            return os.read(self.master, 65536)
        except (BlockingIOError, OSError):
            return b""

    def close(self):
        for fd in (self.master, self.slave):
            try:
                os.close(fd)
            except OSError:
                pass


class TcpTransport:
    """TCP server. The bridge connects with --tcp host:port."""

    kind = "tcp"

    def __init__(self, host="127.0.0.1", port=0):
        self.host = host
        self.port = port
        self.lock = threading.Lock()
        self.clients = []
        self.srv = None
        self.accepts = 0
        self.listen()

    def listen(self):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind((self.host, self.port))
        s.listen(4)
        s.setblocking(False)
        self.port = s.getsockname()[1]
        self.srv = s

    def unplug(self):
        """Close the listener and every client: the device has gone away."""
        with self.lock:
            if self.srv:
                self.srv.close()
                self.srv = None
            for c in self.clients:
                try:
                    c.close()
                except OSError:
                    pass
            self.clients = []

    def replug(self):
        if not self.srv:
            self.listen()

    def describe(self):
        return "%s:%d" % (self.host, self.port)

    def _accept(self):
        if not self.srv:
            return
        try:
            while True:
                c, _ = self.srv.accept()
                c.setblocking(False)
                c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                self.clients.append(c)
                self.accepts += 1
        except (BlockingIOError, OSError):
            pass

    def write(self, data):
        with self.lock:
            self._accept()
            for c in list(self.clients):
                view = memoryview(data)
                deadline = time.monotonic() + 5.0
                try:
                    while len(view):
                        try:
                            view = view[c.send(view):]
                        except BlockingIOError:
                            if time.monotonic() > deadline:
                                raise OSError("peer is not reading")
                            select.select([], [c], [], 0.2)
                except OSError:
                    try:
                        c.close()
                    except OSError:
                        pass
                    self.clients.remove(c)

    def read(self):
        out = b""
        with self.lock:
            self._accept()
            for c in list(self.clients):
                try:
                    d = c.recv(65536)
                    if d == b"":
                        c.close()
                        self.clients.remove(c)
                    else:
                        out += d
                except BlockingIOError:
                    pass
                except OSError:
                    self.clients.remove(c)
        return out

    def close(self):
        self.unplug()


# --------------------------------------------------------------------------- devices

def new_boot(rng):
    return "%08x" % rng.getrandbits(32)


class Device:
    """Shared behaviour: background reader, '?' handling, 'D' recording."""

    role = "sensor"
    display = False

    def __init__(self, transport, board="uno_r4", seed=1, hello_every=30.0, answer_query=True,
                 announce_sim=True, log_path=None):
        self.tr = transport
        self.board = board
        self.rng = random.Random(seed)
        self.boot = new_boot(self.rng)
        self.t0 = time.monotonic()
        self.hello_every = hello_every
        self.answer_query = answer_query
        # announce_sim=False exists only for the adversarial TCP guard test in
        # qa/e2e; the CLI simulators never turn it off.
        self.announce_sim = announce_sim
        self.rxbuf = b""
        self.received = []        # every complete line from the host: (mono, wall, text)
        self.d_lines = []         # parsed D lines: (mono, wall, obj-or-None, text)
        self.queries = 0
        self.log_path = log_path
        self._stop = threading.Event()
        self._last_hello = 0.0
        self._wlock = threading.Lock()
        self._thread = None

    # -- wire helpers
    def up_ms(self):
        return int((time.monotonic() - self.t0) * 1000)

    def hello_obj(self):
        o = {"t": "hello", "v": 1, "fw": SIM_FW, "board": self.board, "role": self.role,
             "display": self.display, "sensor": "M702-UART", "boot": self.boot, "warmup_s": 120}
        if self.announce_sim:
            o["sim"] = True
        return o

    def send_raw(self, data):
        with self._wlock:
            self.tr.write(data)

    def send_line(self, obj_or_text):
        text = obj_or_text if isinstance(obj_or_text, str) else json.dumps(obj_or_text, separators=(",", ":"))
        self.send_raw(text.encode() + b"\n")

    def send_hello(self):
        self._last_hello = time.monotonic()
        self.send_line(self.hello_obj())

    # -- incoming
    def _handle_line(self, text):
        now = (time.monotonic(), time.time())
        self.received.append((now[0], now[1], text))
        if text.strip() == "?":
            self.queries += 1
            if self.answer_query:
                self.send_hello()
        elif text.startswith("D"):
            body = text[1:].strip()
            try:
                obj = json.loads(body)
            except ValueError:
                obj = None
            self.d_lines.append((now[0], now[1], obj, text))
            if self.log_path:
                with open(self.log_path, "a") as fh:
                    fh.write(json.dumps({"wall": now[1], "line": text, "note": "QA display simulator capture"}) + "\n")

    def poll(self):
        data = self.tr.read()
        if data:
            self.rxbuf += data
            while b"\n" in self.rxbuf:
                line, self.rxbuf = self.rxbuf.split(b"\n", 1)
                self._handle_line(line.decode("utf-8", "replace").rstrip("\r"))
        if self.hello_every and self.answer_query and time.monotonic() - self._last_hello > self.hello_every:
            self.send_hello()

    def tick(self):
        pass

    def _run(self):
        while not self._stop.is_set():
            try:
                self.poll()
                self.tick()
            except Exception as exc:  # keep the simulator alive, but say so
                print("sim error: %r" % (exc,), flush=True)
            time.sleep(0.02)

    def start(self):
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()
        return self

    def stop(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=2)


class DisplaySim(Device):
    """role: display. Records the D lines it receives; sends nothing but hello."""

    role = "display"
    display = True

    def __init__(self, transport, board="wio_terminal", **kw):
        super().__init__(transport, board=board, **kw)


class SensorSim(Device):
    """role: sensor. Emits r / e lines. `mode` selects what the ticker does."""

    role = "sensor"
    display = False

    def __init__(self, transport, period=2.0, **kw):
        super().__init__(transport, **kw)
        self.period = period
        self.mode = "silent"        # silent | normal | stuck | negtemp
        self.split = False          # deliver lines in fragments
        self.garbage = False        # junk between lines
        self.warm_for = 0.0         # seconds after boot during which "warm" is true
        self.seq = 0
        self.step = 0               # ramp position, survives resets
        self.sent = []              # log of everything emitted
        self._next = time.monotonic()

    # -- artificial values: slow sawtooth ramps
    def ramp(self, i=None):
        i = self.step if i is None else i
        return {"eco2": 400 + (i % 100), "ech2o": 5 + (i % 10), "tvoc": 100 + (i % 50),
                "pm25": 10 + (i % 40), "pm10": 15 + (i % 40),
                "tc10": 200 + (i % 100), "rh10": 400 + (i % 200)}

    def reset(self):
        """Simulated board reset: new boot id, seq restarts, uptime restarts."""
        self.boot = new_boot(self.rng)
        self.seq = 0
        self.t0 = time.monotonic()
        self.send_hello()

    def _emit(self, text):
        data = text.encode() + b"\n"
        if self.garbage:
            self.send_raw(self.junk())
        if self.split:
            cuts = sorted(self.rng.sample(range(1, len(data)), 3))
            parts = [data[a:b] for a, b in zip([0] + cuts, cuts + [len(data)])]
            for p in parts:
                self.send_raw(p)
                time.sleep(0.03)
        else:
            self.send_raw(data)

    def junk(self):
        choice = self.rng.randrange(5)
        if choice == 0:
            return bytes(self.rng.getrandbits(8) for _ in range(self.rng.randrange(1, 40))).replace(b"\n", b"\x00") + b"\n"
        if choice == 1:
            return b'{"t":"r","v":1,"boot":"' + b"\n"
        if choice == 2:
            return b"\xff\xfe\x00\x80 not json at all\r\n"
        if choice == 3:
            return b'{"t":"zzz","v":1}\n[1,2,3]\nnull\n"r"\n'
        return b"\n\n\r\n"

    def r_obj(self, vals, raw_hex, warm=False, seq=None, boot=None):
        return {"t": "r", "v": 1, "boot": boot or self.boot, "seq": self.seq if seq is None else seq,
                "up_ms": self.up_ms(), "raw": raw_hex,
                "pm25": vals["pm25"], "pm10": vals["pm10"],
                "tc": vals["tc10"] / 10.0, "rh": vals["rh10"] / 10.0,
                "tvoc": vals["tvoc"], "eco2": vals["eco2"], "ech2o": vals["ech2o"], "warm": warm}

    def _log(self, kind, obj, raw_hex, vals):
        self.sent.append({"kind": kind, "mono": time.monotonic(), "wall": time.time(), "boot": obj.get("boot"),
                          "seq": obj.get("seq"), "up_ms": obj.get("up_ms"), "raw": raw_hex, "vals": dict(vals) if vals else None,
                          "warm": obj.get("warm")})

    def send_valid(self, vals=None, warm=None, kind="valid", advance=True):
        """One honest r line: the raw frame really encodes the fields."""
        vals = vals or self.ramp()
        if warm is None:
            warm = self.up_ms() < self.warm_for * 1000
        raw = m702ref.encode(**vals).hex()
        obj = self.r_obj(vals, raw, warm=warm)
        self._log(kind, obj, raw, vals)
        self.last_text = json.dumps(obj, separators=(",", ":"))
        self._emit(self.last_text)
        self.seq += 1
        if advance:
            self.step += 1
        return obj

    def resend_last(self):
        """Replay the previous honest line byte for byte (same boot, seq, up_ms)."""
        self._emit(self.last_text)

    def send_bad_checksum(self, off80=False, with_e=True):
        """An r line whose raw frame fails the checksum (a faulty device), plus the
        e line an honest firmware would send instead."""
        vals = self.ramp()
        raw = (m702ref.encode(cksum_xor=0x80, **vals) if off80 else m702ref.encode(cksum_add=1 + self.rng.randrange(0x7E), **vals)).hex()
        obj = self.r_obj(vals, raw)
        kind = "off80" if off80 else "bad_checksum"
        self._log(kind, obj, raw, vals)
        self._emit(json.dumps(obj, separators=(",", ":")))
        self.seq += 1
        if with_e:
            self.send_line({"t": "e", "v": 1, "boot": self.boot, "up_ms": self.up_ms(),
                            "code": "cksum_off80" if off80 else "checksum", "raw": raw})
        return obj

    def send_mismatch(self, field="pm25", delta=7):
        """Valid raw frame, but one JSON field disagrees with it."""
        vals = self.ramp()
        raw = m702ref.encode(**vals).hex()
        obj = self.r_obj(vals, raw)
        key = {"tc10": "tc", "rh10": "rh"}.get(field, field)
        obj[key] = round(obj[key] + delta, 1)
        self._log("mismatch:" + field, obj, raw, vals)
        self._emit(json.dumps(obj, separators=(",", ":")))
        self.seq += 1
        return obj

    def send_frac_gt9(self, as_firmware=True):
        """A valid frame whose fraction bytes are 45 and 99. as_firmware: the fields say what the
        firmware says (a fraction byte above 9 is read as 9). Otherwise the fields claim the
        unclamped value, which the bridge must reject."""
        fr = bytearray(m702ref.encode(**self.ramp()))
        fr[13], fr[15] = 45, 99
        fr = bytes(fr[:16]) + bytes([m702ref.checksum(fr[:16])])
        vals = m702ref.fields(fr)
        obj = self.r_obj(vals, fr.hex())
        kind = "frac_gt9"
        if not as_firmware:
            obj["tc"] = round((fr[12] & 0x7F) + 4.5, 1)
            obj["rh"] = round(fr[14] + 9.9, 1)
            kind = "mismatch:frac_unclamped"
        self._log(kind, obj, fr.hex(), vals)
        self._emit(json.dumps(obj, separators=(",", ":")))
        self.seq += 1
        self.step += 1
        return obj

    def send_range(self, which="pm25"):
        """Valid frame carrying an out-of-range value."""
        vals = self.ramp()
        vals.update({"pm25": {"pm25": 1500}, "pm10": {"pm10": 1800}, "rh": {"rh10": 1205},
                     "hot": {"tc10": 1105}, "cold": {"tc10": -455}, "tvoc": {"tvoc": 2600},
                     "eco2": {"eco2": 6000}, "ech2o": {"ech2o": 1400}}[which])
        return self.send_valid(vals=vals, kind="range:" + which)

    def tick(self):
        now = time.monotonic()
        if now < self._next:
            return
        self._next = now + self.period
        if self.mode == "normal":
            self.send_valid()
        elif self.mode == "stuck":
            self.send_valid(vals=self.ramp(7), kind="stuck", advance=False)
        elif self.mode == "negtemp":
            v = self.ramp()
            v["tc10"] = -(5 + (self.step % 300))     # -0.5 .. -30.4
            self.send_valid(vals=v, kind="negtemp")
