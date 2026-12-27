# Stage: data contract and test hooks

Owner: the coordinator. Agents read this file and do not edit it. If something here cannot work, say so in your status file and keep to the contract.

The stage is a static page. It reads only files under `stage/data/` and, optionally, the station bridge at `http://127.0.0.1:8787` (override with `?station=<base url>`). No other network access. Every JSON file carries `"fixture": false` when it holds real data. Nothing invented may be shown as real.

## Facts the stage is built on (verified read-only on 26 Dec)

- Chain: Arbitrum Sepolia (421614). Escrow `0x3026982b5c236d6894A14659d6FDda6BA727297c`. Test USDC, no value.
- Village A (agreement 1): 10 locked, 3 at signing, report clean, 7 released, certificate 1. Status Paid.
- Village B (agreement 2): 10 locked, 3 at signing, report burned, village challenged, Kleros case 25 ruled "Burned", 7 back to the funder. Status Refunded. The village kept its 3.
- Case 25: Kleros **development** court, court id 1. All three juror seats were the team's own test wallet; votes 3 to 0. The before/after pictures and the AI note were sent to the case **after** the ruling.
- The on-chain evidence hash of agreement 2 equals the SHA-256 of `evidence/village-b/evidence.json` in the repo: fire point 12 March 2025, images 4 and 14 March 2025, scar on 93.5% of the plot. **That is the case-25 evidence.**
- The teammate's dashboard is a clickable mock that shows a different field for its "Village B" (fire 21 March, images 14 and 24 March, 23.5%) with simulated payments, and says so itself ("Real case 25 used a different field"). The stage never shows those figures next to case 25.
- Infrared pictures exist only for public plots made by our evidence lab. They do not exist for Village A or B (their locations are private). The dramatic infrared comparison therefore uses the public example plot and is labelled as a different plot with no agreement and no payment.
- Villages, funders and agreements are invented. Satellite data is real, 2025 season. The air sensor readings are real, taken indoors at the hackathon venue on 26 December 2026, and say nothing about any plot.

## Files under `stage/data/` (written by `stage/tools/build-data.mjs` and `stage/tools/chain-snapshot.mjs`)

### `manifest.json`
`{"schema":"fahsai.stage-manifest/1","fixture":false,"generated_at":"…","files":[{"path":"chain.json","sha256":"0x…","origin":"Arbitrum Sepolia RPC, read-only"}, …]}`

### `chain.json`
```json
{
  "schema": "fahsai.stage-chain/1", "fixture": false,
  "fetched_at": "2026-12-26T19:00:00Z", "chain_id": 421614, "network": "Arbitrum Sepolia (test network)",
  "explorer": "https://sepolia.arbiscan.io",
  "contracts": {"escrow": "0x…", "certificate": "0x…", "market": "0x…", "usdc": "0x…"},
  "roles": {"0x…": "verifier", "0x…": "funder", "0x…": "village", "0x…": "juror (team test wallet)"},
  "checks": {"all_transactions_succeeded": true, "transaction_count": 23, "evidence_hash_matches": {"village-a": true, "village-b": true}},
  "agreements": {
    "village-a": {
      "id": 1, "status": "Paid", "amount_usdc": 10, "upfront_usdc": 3, "remainder_usdc": 7, "remainder_went_to": "village",
      "report": "clean", "certificate_id": 1, "certificate_owner_role": "funder", "certificate_retired": false,
      "evidence_hash_onchain": "0x…", "evidence_file_sha256": "0x…",
      "steps": [{"key": "fund", "label": "Funder locks 10 test USDC", "tx": "0x…", "link": "https://sepolia.arbiscan.io/tx/0x…", "block": 0, "time_utc": "…", "time_ict": "26 Dec 2026, 18:53:49", "from_role": "funder", "usdc": [{"amount": 10, "from": "funder", "to": "escrow"}]}]
    },
    "village-b": {
      "id": 2, "status": "Refunded", "amount_usdc": 10, "upfront_usdc": 3, "remainder_usdc": 7, "remainder_went_to": "funder",
      "report": "burned", "certificate_id": null,
      "evidence_hash_onchain": "0x…", "evidence_file_sha256": "0x…",
      "steps": [],
      "dispute": {
        "kleros_case": 25, "court_id": 1, "court_note": "Kleros development court on a test network",
        "url": "https://dev--kleros-v2-testnet.netlify.app/#/cases/25",
        "opened": {"tx": "0x…", "time_ict": "…"},
        "jurors": [{"seat": 1, "address": "0x…", "role": "juror (team test wallet)", "choice": 2, "choice_label": "Burned"}],
        "votes_for_burned": 3, "votes_total": 3, "all_seats_one_wallet": true,
        "ruling": 2, "ruling_label": "Burned",
        "executed": {"tx": "0x…", "link": "…", "block": 0, "time_utc": "…", "time_ict": "…", "usdc": [{"amount": 7, "from": "escrow", "to": "funder"}]},
        "minutes_from_challenge_to_ruling": 12.6,
        "evidence_submissions": [{"label": "Evidence file link", "time_ict": "…", "after_ruling": false}, {"label": "AI note", "time_ict": "…", "after_ruling": true}, {"label": "Before and after pictures", "time_ict": "…", "after_ruling": true}]
      }
    }
  },
  "not_in_repo": [{"what": "Agreement 3 on the same escrow, funded and signed, season 2027, active", "txs": ["0x…"]}],
  "market": {"certificate_1_listed": false, "note": "Sale and retirement were never run on the public test network"}
}
```
`steps[].key` values, in order: `fund`, `sign`, `report`, `challenge` (B only), `settle`. Every number comes from a receipt or a contract read. If the RPC cannot be reached, the tool keeps the previous file and says so; it never writes guessed values.

### `evidence/village-a/` and `evidence/village-b/`
Byte-identical copies of the repo's `evidence.json`, `before.png`, `after.png` (true colour, 480 × 480). Their hashes are on chain.

### `evidence/example-burn/`
From the evidence lab's `out/public-burned/`: `analysis.json` (unchanged), `falsecolor_before.png`, `falsecolor_after.png`, `truecolor_before.png`, `truecolor_after.png`, `nbr_before.png`, `nbr_after.png`, `dnbr.png`, plus `meta.json`:
`{"fixture":false,"label":"Example plot, public location","not_a_village":true,"no_agreement":true,"before":"2025-02-22","after":"2025-02-27","scar_share":0.945,"rule_result":"burned","land_cover_note":"84% tree cover: a hill fire, not crop residue","picked_as_clear_example":true,"picture_m":1200,"plot_m":400,"false_colour_bands":"short-wave infrared, near infrared, red"}`

### `evidence/plot-c/` (for the details panel only)
`analysis.json`, the same seven pictures, `meta.json` in the same style (`rule_result: "unclear"`).

### `sensor-recorded.json`
```json
{
  "schema": "fahsai.stage-sensor-recording/1", "fixture": false, "kind": "genuine_recording",
  "site": {"label": "Hackathon venue, Nimman, Chiang Mai (indoors)", "indoor": true},
  "device": "YYS M702 sensor on an Arduino UNO R4 WiFi, over USB",
  "recorded_from": "2026-12-26T14:36:15.389Z", "recorded_to": "2026-12-26T15:39:01.668Z",
  "count": 1874, "interval_s": 2, "rejected": 0,
  "source_log_sha256": "0x…",
  "columns": ["t_ms", "pm25", "pm10", "temp_c", "rh_pct", "ok"],
  "rows": [[1798295775389, 11, 13, 25.7, 65.4, 1]],
  "gaps": [{"from": "…", "to": "…", "seconds": 0}]
}
```
All real records, in order, none altered. `t_ms` is the laptop's receipt time in milliseconds since the epoch. The derived gas channels are left out on purpose.

### `reconciliation.json`
`{"fixture":false,"onchain":{"agreement":2,"kleros_case":25,"evidence_hash":"0x…","matches_repo_file":true,"fire_date":"2025-03-12","image_pair":["2025-03-04","2025-03-14"],"scar_pct":93.5},"teammate_mock":{"source":"reference/teammate-dashboard/index.html","fire_date":"2025-03-21","image_pair":["2025-03-14","2025-03-24"],"scar_pct":23.5,"evidence_hash_in_mock":"0x…","mock_says":"Real case 25 used a different field","payments":"simulated"},"conclusion":"…"}`

## Station bridge (optional, live)
Documented in `/path/to/fahsai-build/handoff/DASHBOARD_INTEGRATION.md`, section 1. The stage uses `GET /api/telemetry/latest`, `GET /api/telemetry/history?minutes=30&step_s=10` and `GET /api/health`.

Sensor display states, decided in this order:
| State | Condition | Label on screen |
|---|---|---|
| `live` | bridge answers, `mode: "live"`, `state: "live"`, `fixture: false`, `record.source.kind: "live_device"` | `LIVE` with the sample time |
| `replay` | bridge answers with `mode: "replay"` (tested **before** the fixture test: the replay tool also sets `fixture: true`) | `RECORDED` with the recording's own date and time, taken from `/api/health` → `replay.recorded_from` / `recorded_to`; in replay `host_ts` is the time the record was served again, not when it was measured, so it is never shown as the sample time |
| `simulated` | bridge answers with `mode: "simulated"`, or `fixture: true` in any other mode | `SIMULATED, not a measurement`; the number is never shown as a reading |
| `recorded` | anything else: bridge unreachable, `no_data`, or `stale` | the bundled genuine recording from `sensor-recorded.json`, labelled `RECORDED 26 Dec 2026` with its real times, plus `sensor not connected now` |

A record with `quality.ok: false` is never headlined. Derived gases (TVOC, eCO2, eCH2O) are never shown. The switch between states is automatic, checked every 2 s, with no reload.

## Test hooks (the capture and test scripts rely on these)
- `document.body.dataset.scene`: `"1"` to `"4"`. `document.body.dataset.ready`: `"1"` once data is loaded and the first frame is drawn.
- `document.body.dataset.sensor`: `live`, `simulated`, `replay` or `recorded`.
- `document.body.dataset.details`: `"1"` while the details layer is open.
- `data-testid` on: `sensor-status`, `sensor-pm25`, `sensor-time`, `scene-title`, `disclosure`, `details`, `progress`.
- `window.__stage`: `{goto(n), next(), prev(), play(), stop(), state()}`; `state()` returns `{scene, playing, sensor, details}`.
- URL parameters: `?scene=2` starts on a scene, `?autoplay=1` starts the timed journey, `?station=<url>`, `?nosensor=1` (never contact the bridge), `?capture=1` (hide the cursor and show the small permanent tag `RECORDED DEMONSTRATION` in a corner).
- Keys: Right, Space, PageDown next; Left, PageUp previous; `1` to `4` jump; `P` play or stop the timed journey; `D` details; `F` full screen; `R` restart; `Escape` closes details.
- Timed journey: scene durations 12, 14, 13, 13 seconds (52 s in all), then it rests on scene 4.
