# Worker Fatigue & Heat-Stress Risk Profiler

A prototype that combines wearable data (heart rate, HRV, skin temperature) with underground
temperatures to flag workers heading towards heat exhaustion.

**It is not a medical or safety device and has not been validated against any worker data.**
Do not use it to make decisions about real people.

## Run

No packages to install. Needs a modern browser; the server and tests need Node 20.10 or later.

| What | How |
|---|---|
| Replay in the browser | Open `index.html`. Starts with a simulated crew; can load a CSV. |
| Live demo | `node server.js --demo`, then open the link it prints. One shift minute per second. |
| Live monitoring | `node server.js --roster examples/roster.json`, then open the link. |
| Tests | `node --test tests/` |
| Browser test of every control | `node --experimental-websocket scripts/e2e.js` (needs Edge or Chrome) |

The demo shift lasts 240 minutes (4 real minutes). After that no more data arrives, so
workers show lost signal.

## Dashboard ("Heat Watch")

**Control room**

- **Priority strip:** the most urgent High or Critical worker and the first thing to do.
- **Status tiles:** counts by level; click one to filter the crew.
- **Heat runway:** minutes each worker has before the forecast reaches 38.5 °C. A short bar is
  urgent. "Over 30 min" is a forecast, not a safe period.
- **Section view:** zones with the highest wet bulb reported there and a lamp for each worker.
  It is a schematic, not a mine map.
- **Worker detail:** reasons, suggested actions, symptom report, trend charts (30 min, 90 min or
  whole shift), score drivers and a data table.

**Alerts** are raised when a worker moves to No data, High or Critical, and stay open until
acknowledged by a named person. The log exports to CSV. **Data & limits** loads CSV files (button
or drag and drop), offers a template and lists the thresholds in use.

Also: light, dark and system themes; an alarm sound in live mode; a **Connection lost** banner.
Withdrawing a symptom report asks for confirmation; making one does not. In replay mode,
acknowledgements and symptom reports last only while the page is open.

## Users and roles

By default the server uses one shared token, printed in the link it shows. For individual
sign-in, create a users file and start the server with it:

```bash
node scripts/add-user.js users.json "Shift supervisor" supervisor
node scripts/add-user.js users.json "Gateway 1" device
node server.js --users users.json --roster examples/roster.json
```

| Role | Can |
|---|---|
| `supervisor` | see the dashboard, report and withdraw symptoms, acknowledge alerts, register workers |
| `viewer` | see the dashboard only |
| `device` | send samples and zone readings only |

Tie each strap's token to its worker, so it cannot send readings for anyone else (days, then
worker IDs): `node scripts/add-user.js users.json "Strap 7" device 90 W-201`. A gateway that
sends zone readings with a tied token also needs a `"zones"` list added to its entry.

Each token is shown once; only its hash is stored. Tokens expire after 90 days (or the number
of days given as a fourth argument), and the dashboard warns during the last 24 hours. With a users file, acknowledgements and
symptom reports are recorded under the signed-in name. Restart the server after editing the file.
Remove a user to revoke access early.

## Live data

The server listens on this computer only (`127.0.0.1`). Every API call needs
`Authorization: Bearer <token>`. Without a users file, set `HEAT_TOKEN` to keep the same token
across restarts; otherwise a new one is printed at each start.

| Endpoint | Body (JSON object, or an array of them) |
|---|---|
| `POST /api/workers` | `worker_id`, and optionally `name`, `zone`, `age`, `acclimatized`, `rest_hr`, `base_rmssd`, `hours_slept` |
| `POST /api/samples` | `worker_id`, `hr_bpm`, `rr_ms` (array) or `rmssd_ms`, `skin_temp_c`, `metabolic_w`, temperatures, optional `time` |
| `POST /api/env` | `zone` and temperatures from a fixed sensor |
| `POST /api/symptoms` | `worker_id`, `on` |
| `POST /api/ack` | `id`, `by` |
| `GET /api/state?since=N` | workers, results from minute N, alerts |

Temperature fields: `wbgt_c` (or `tnwb_c` and `tg_c`), `wb_c`, `db_c`, in °C.

```bash
curl -H "Authorization: Bearer $HEAT_TOKEN" -d '{"worker_id":"W-201","hr_bpm":96,"skin_temp_c":34.1}' http://127.0.0.1:8080/api/samples
```

- Limits: 120 samples per worker per minute, 2,000 workers.
- Samples are averaged per minute, so a result appears when the minute ends. Symptom reports
  show at once.
- Readings are treated as current. A `time` more than 90 seconds old is refused.
- A zone reading applies to the minute it arrives in and is carried for up to 15 minutes.
- Everything received is journalled to `data/shift.jsonl`, so a restart restores the shift.
  Start each shift with `--new-shift`.

### Sensor bridge (Bluetooth heart rate straps)

`bridge.html`, served by the server, connects one strap that uses the standard Bluetooth Heart
Rate service and posts heart rate and beat intervals every 10 seconds with a `device` token.
It needs Chrome or Edge on `localhost` or HTTPS.

To try it: start `node server.js` (**not** `--demo`, where a second counts as a minute and a
strap would mostly show No data), open the printed link, choose **Data & limits**, then **Open the
sensor bridge**. Enter a worker ID and the token from the terminal. The first result appears
after about a minute; HRV needs a strap that sends beat intervals.
 Readings without skin contact are not sent,
and nothing is queued while the link is down. **It has been tested with a simulated strap
only**, not real hardware. A strap gives no skin temperature, and WBGT comes from zone sensors.
Other wearables need their own gateway posting the format above.

## Keeping it running

| Need | How |
|---|---|
| Second copy of the shift | `--mirror D:\heat-backup`. To restore, copy that `shift.jsonl` back into the data folder and start the server. |
| Uptime monitoring | `GET /healthz` (no token, no worker data) returns 503 if minutes are falling behind or saving fails |
| Storage failure | monitoring continues and the dashboard shows a banner |
| Two servers by mistake | the second refuses to start on the same data folder |

Nothing restarts the server if it stops and there is no standby. Use the operating system's
service manager and point an external monitor at `/healthz`.

## Medically approved thresholds

`--thresholds approved.json` applies a practitioner's values; see
[`examples/thresholds.example.json`](examples/thresholds.example.json). The file needs a name
and date and can only make the built-in values stricter. The dashboard shows who approved them,
or "Not medically approved". Changing them needs `--new-shift`. The name is not verified.

Set `hr_unreliable: true` on a worker (or in the CSV) when their heart rate cannot be trusted,
for example because of medication. They are always at least **Caution**, with a prompt to check
in person, and get no forecast. Alerts from a high estimate still apply. Record only the flag,
not the medical reason.

## Security and data

| Protection | How |
|---|---|
| HTTPS | `--cert cert.pem --key key.pem` (TLS 1.2 or later) |
| Encrypted journals | set `HEAT_JOURNAL_KEY` (16+ characters). Start with `--new-shift` when turning it on. Without the key the journal cannot be read: store it safely. |
| Audit log | `data/audit.jsonl` records sign-ins, symptom reports, acknowledgements, registrations and refused requests. Check it with `node scripts/verify-audit.js`. |
| Retention | `--retain-days 30` deletes archived shift journals older than that, at start-up |
| Tokens | hashed at rest, expiring, with roles. A shared `HEAT_TOKEN` must be 16+ characters. |

Limits of these: the audit log is not encrypted and holds names and worker IDs; its chain shows
edits but not lines cut from the end, and without `HEAT_JOURNAL_KEY` someone with file access
could rebuild it. Retention does not touch the audit log, exports or the current journal. There
is no single sign-on, request-rate limiting or key rotation. This has not had a security
review or penetration test.

## Capacity

`node scripts/load.js 200 480` on the development laptop, one 8-hour shift for 200 workers:

| Measure | Result |
|---|---|
| Server work per shift minute | about 0.1 s (0.2 s worst) |
| Dashboard first load / refresh | 5.9 MB / 0.3 MB before compression |
| Journal size / restart | 30 MB / 4 s |
| Server memory | 250 MB |

The dashboard redraws 200 workers in about 40 ms.

`node scripts/load-viewers.js 50 200`, dashboards polling over HTTP on the same computer:

| Dashboards (200 workers) | First load, worst | Refresh, 95th percentile | Failed |
|---|---|---|---|
| 10 | 1.2 s | under 0.1 s | none |
| 50 | about 5 s | under 0.5 s | none |
| 100 | the test did not finish | | unknown |

Whether the 100 case failed in the server or in the test program was not established; treat
50 as the most tested. Network delay was not tested. One server handles one site and one shift,
with no database or standby, so if the computer stops, monitoring stops.

## CSV format (replay and validation)

One row per worker per whole minute.

| Column | Required | Notes |
|---|---|---|
| `worker_id`, `minute`, `hr_bpm` | yes | `hr_bpm` may be blank for a dropout |
| `rr_ms` or `rmssd_ms` | no | `rr_ms` is semicolon-separated intervals, at least 21 |
| `skin_temp_c` | no | |
| `wbgt_c`, or `tnwb_c` and `tg_c`; `wb_c`, `db_c` | no | |
| `metabolic_w` | no | default 300 |
| `core_temp_c` | no | measured core temperature, used only by validation |
| `zone`, `age`, `acclimatized`, `rest_hr`, `base_rmssd`, `hours_slept`, `hr_unreliable` | no | read from the worker's first row |

Defaults: age 35, resting HR 65, baseline RMSSD 40, **not** acclimatised. Use real
per-worker baselines; the defaults can badly misjudge an individual.

## Validation

`node scripts/validate.js your-data.csv` compares the model with measured core temperature:
bias, error and limits of agreement, how many over-threshold minutes were flagged, false
alarms, and warning time per worker. No such data has been run through it yet.
A draft study and sign-off plan is in [`docs/validation-protocol.md`](docs/validation-protocol.md).

## How it works, and what has been checked

| Piece | Source | Checked? |
|---|---|---|
| 1-hour WBGT limits by work rate and acclimatisation | NIOSH 2016-106 | Matches the document |
| Underground bands: wet bulb above 25 monitor, 27.5-32.5 hot, above 32.5 or dry bulb above 37 abnormally hot | SA DMR thermal stress guideline, GN R146 (2016) | Matches; confirm it is still current |
| WBGT without solar load: 0.7 Tnwb + 0.3 Tg | OSHA Technical Manual, III.4 | Matches |
| Core temperature filter: 3 observation coefficients, observation SD 18.88, process SD 0.022, update equations | US patent 10,702,165 (Buller et al.) | Matches the patent text |
| Filter starting temperature 37.1 °C | Falcone et al. 2024, describing Buller | Secondary source; the patent text may use another value |
| Physiological Strain Index, fed the *estimated* core temperature | Moran et al. 1998, as quoted by Alele et al. 2021 | Secondary source |
| Sustained heart rate above 180 minus age | NIOSH 2016-106 | Matches; the 5-minute duration is ours |

**Matching a formula is not validation.** The filter estimates core temperature from heart rate
alone; its error for any individual underground can be large, and nothing here has been compared
with measured temperatures. Heart-rate-altering medicines, fever and some heart conditions
distort it: beta blockers can make a hot worker read low.

**Patent:** the core temperature method is covered by US patent 10,702,165. Get legal advice on
licensing before any commercial or operational use.

**Heuristics invented for this prototype** (not fitted, not validated): score weights and
scaling ranges, level cut-offs, the 38.5 °C action level, the 30-minute damped trend forecast
and its uncertainty band, the fatigue index, the HRV and skin rules, what each SA band does
to the alert level (hot: at least Caution; abnormally hot: at least High), treating globe
temperature of 37 °C or more as abnormally hot, and using natural wet bulb when no wet bulb
is sent. Tunable values are in `src/model.js`.

Safety behaviour:

- Without heart rate for more than 3 minutes a worker shows **No data**, or stays High or
  Critical if that was their last level.
- Reported symptoms force **Critical**.
- Alerts escalate immediately and step down after 5 minutes of sustained improvement.

## Files

| Path | Contents |
|---|---|
| `src/model.js` | The model |
| `src/data.js` | Simulated crew and CSV import |
| `src/alerts.js` | Alert log |
| `src/app.js`, `src/views.js`, `index.html`, `styles.css` | Dashboard |
| `server.js`, `lib/` | Live server, encryption, audit, thresholds and locking |
| `docs/` | Draft validation protocol |
| `bridge.html`, `src/ble.js`, `src/bridge.js` | Bluetooth sensor bridge |
| `scripts/` | Validation, users, audit check, load test, browser test |

## Before any real use

1. Validate against measured core temperature (ingestible sensor) from the target workforce.
2. Have an occupational medical practitioner set thresholds and actions, and fit them into the
   mine's mandatory code of practice on thermal stress.
3. Handle biometrics as sensitive personal information (in South Africa, under POPIA): consent,
   access control, retention limits, and no use for discipline.
4. Run it with `--users`, HTTPS and `HEAT_JOURNAL_KEY`; add backups, uptime monitoring and a
   fallback procedure; have it security tested. With the shared token any sender can also
   acknowledge alerts, and names are not verified.
5. Confirm the hardware and network are approved for underground use (intrinsic safety).
