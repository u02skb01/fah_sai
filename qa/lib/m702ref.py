"""Independent reference encoder/decoder for the M702 17-byte frame.

Written from the documented layout only (planning/CODEX_A_HARDWARE.md and the
coordinator's second-source note), not from the firmware or bridge code.

Zero-indexed layout:
  0-1   header 3C 02
  2-3   eCO2   (big-endian)
  4-5   eCH2O
  6-7   TVOC
  8-9   PM2.5
  10-11 PM10
  12    temperature integer, bit 7 = sign flag, magnitude = b & 0x7F
  13    temperature fraction, treated as tenths
  14    humidity integer
  15    humidity fraction, treated as tenths
  16    checksum = low 8 bits of the sum of bytes 0-15

Decision of 26 Dec (round two): a fraction byte above 9 is read as 9 on both the
device and the laptop, and counted (frac_gt9). The sources do not state the
scale of the fraction bytes.

All temperatures and humidities are handled as integer tenths so that
comparisons never depend on floating point formatting.
"""

FRAME_LEN = 17
HEADER = (0x3C, 0x02)

# Ranges stated by the second source (inclusive).
RANGES = {
    "pm25": (0, 999),
    "pm10": (0, 1000),
    "tvoc": (0, 2000),
    "eco2": (400, 5000),
    "ech2o": (0, 1000),
    "tc10": (-400, 1000),
    "rh10": (0, 1000),
}

MEASURED = ("pm25", "pm10", "tc10", "rh10")          # out of range -> flag `range`, ok false
VOC_DERIVED = ("tvoc", "eco2", "ech2o")              # out of range after warm-up -> flag `voc_range`, ok stays true

FIELDS = ("eco2", "ech2o", "tvoc", "pm25", "pm10", "tc10", "rh10")


def checksum(first16):
    return sum(first16) & 0xFF


def encode(eco2, ech2o, tvoc, pm25, pm10, tc10, rh10, cksum_xor=0, cksum_add=0):
    """Build a frame. tc10 and rh10 are integer tenths. cksum_xor / cksum_add
    deliberately corrupt the checksum (for negative tests)."""
    neg = tc10 < 0
    mag = -tc10 if neg else tc10
    ti, tf = divmod(mag, 10)
    if ti > 0x7F:
        raise ValueError("temperature magnitude does not fit in 7 bits")
    hi, hf = divmod(rh10, 10)
    b = [0x3C, 0x02]
    for v in (eco2, ech2o, tvoc, pm25, pm10):
        if not 0 <= v <= 0xFFFF:
            raise ValueError("16-bit field out of range")
        b += [(v >> 8) & 0xFF, v & 0xFF]
    b += [(0x80 if neg else 0) | ti, tf, hi & 0xFF, hf & 0xFF]
    c = (checksum(b) + cksum_add) & 0xFF
    c ^= cksum_xor
    b.append(c)
    return bytes(b)


def classify(frame):
    """Return 'ok', 'cksum_off80', 'checksum', 'header' or 'length'."""
    if len(frame) != FRAME_LEN:
        return "length"
    if frame[0] != 0x3C or frame[1] != 0x02:
        return "header"
    calc = checksum(frame[:16])
    if calc == frame[16]:
        return "ok"
    if (calc ^ frame[16]) == 0x80:
        return "cksum_off80"
    return "checksum"


def fields(frame):
    """Decode the fields of a 17-byte frame without judging the checksum."""
    b = frame
    mag10 = (b[12] & 0x7F) * 10 + min(b[13], 9)
    return {
        "eco2": (b[2] << 8) | b[3],
        "ech2o": (b[4] << 8) | b[5],
        "tvoc": (b[6] << 8) | b[7],
        "pm25": (b[8] << 8) | b[9],
        "pm10": (b[10] << 8) | b[11],
        "tc10": -mag10 if (b[12] & 0x80) else mag10,
        "rh10": b[14] * 10 + min(b[15], 9),
    }


def frac_gt9(frame):
    """True when a fraction byte is above 9 (it is then read as 9)."""
    return frame[13] > 9 or frame[15] > 9


def decode(frame):
    """Return (status, fields-or-None). Fields only for status 'ok'."""
    st = classify(frame)
    return st, (fields(frame) if st == "ok" else None)


def out_of_range(f):
    """Names of fields outside the stated ranges."""
    return [k for k, (lo, hi) in RANGES.items() if not lo <= f[k] <= hi]


def stream_decode(data):
    """Reference stream parser with maximum recovery: slide one byte after a
    failed candidate, so a false header inside garbage never costs a real frame.
    Returns a list of (offset, status, frame_bytes) for status in
    ok / cksum_off80 / checksum."""
    out = []
    i = 0
    n = len(data)
    while i + FRAME_LEN <= n:
        if data[i] == 0x3C and data[i + 1] == 0x02:
            fr = bytes(data[i:i + FRAME_LEN])
            st = classify(fr)
            out.append((i, st, fr))
            if st == "ok":
                i += FRAME_LEN
                continue
        i += 1
    return out


def to10(x):
    """Float with one decimal -> integer tenths."""
    return int(round(float(x) * 10))


def hexs(frame):
    return bytes(frame).hex()


if __name__ == "__main__":
    # Hand-summed vector: 3c+02+01+9c+00+08+00+67+00+0c+00+0f+1b+04+33+02 = 0x1b9 -> b9
    fr = encode(412, 8, 103, 12, 15, 274, 512)
    assert fr.hex() == "3c02019c00080067000c000f1b043302b9", fr.hex()
    assert decode(fr) == ("ok", {"eco2": 412, "ech2o": 8, "tvoc": 103, "pm25": 12, "pm10": 15, "tc10": 274, "rh10": 512})
    neg = encode(400, 0, 0, 1, 2, -273, 300)
    assert neg[12] == 0x9B and fields(neg)["tc10"] == -273
    assert classify(encode(400, 0, 0, 1, 2, 250, 300, cksum_xor=0x80)) == "cksum_off80"
    assert classify(encode(400, 0, 0, 1, 2, 250, 300, cksum_add=1)) == "checksum"
    assert [s for _, s, _ in stream_decode(b"\x3c\x02\x00" + fr + b"\xff" + neg) if s == "ok"] == ["ok", "ok"]
    print("m702ref self-check ok")
