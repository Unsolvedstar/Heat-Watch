# Heat Watch: technical guide

For whoever looks after the program. Installing it at a mine has [its own guide](install.md). It uses no packages. Node 20.10 or
later; tested on 20, 24 and 26. A `node.exe` in the folder is used first, so nothing has to be installed.

## Starting it

| Command | What it does |
|---|---|
| `Install Heat Watch.cmd` | Installs it on Windows for everyone who uses the computer. `--show` lists every command and changes nothing |
| `Start Heat Watch.cmd` or `npm start` | Starts the server, opens the dashboard, restarts the server if it stops or hangs, and keeps Windows awake |
| `Try the demo.cmd` or `npm run demo` | The same with a simulated crew at 60 times the speed, and four weeks of made-up shifts behind it. Nothing is kept |
| `npm run server` | The server alone, for running under a service manager |
| `npm run pack -- --node FOLDER` | Makes the zip file for a mine in `dist/`. FOLDER has `node.exe` and `LICENSE` from the Windows zip file of nodejs.org; use the LTS version |
| `Practice strap.cmd` | This computer acts as a Bluetooth heart rate strap, marked as practice. `-Seconds N` stops it by itself. Windows only |

Options go after `--`, for example `npm start -- --port 9000`. `node server.js --help` lists them all.

| Option | Use |
|---|---|
| `--port`, `--host` | Dashboard address. Default 8080, or the next free one, on this computer only |
| `--phone-port`, `--phone-host` | Address for phones and other computers. Default 8443 on every network, once switched on in **Set up** |
| `--phone-cert`, `--phone-key` | A certificate of your own for phones (PEM files), instead of the one made here |
| `--data DIR` | Data folder, default `data/` |
| `--mirror DIR` | Keeps a second copy on another disk. The folder can also be chosen in **Set up** |
| `--thresholds FILE` | Approved, stricter thresholds |
| `--users FILE` | Named sign-ins from a file |
| `--roster FILE` | Workers to add at the start |
| `--new-shift` | Closes the current shift and starts another |
| `--retain-days N` | Deletes closed shifts older than that |
| `--cert`, `--key` | HTTPS for the dashboard itself |
| `--no-browser` | Launcher only: do not open the dashboard |

**Firewall.** Phones reach the computer on TCP port 8443. The installer opens it for this program. Without installing, Windows
asks once, and only an administrator can allow it.

**The installed copy** is started by the task **Heat Watch** as `scripts/run.js --service "C:\ProgramData\Heat Watch"`. Everything
it needs is in that folder: `data`, `settings.json` with more [options](install.md#settings-for-administrators), `log.txt`, and
`open\link.json`. The last one has the address and the token of the dashboard. The icon on the desktop reads it, so whoever may
read it may open the dashboard.

**A dashboard nobody looks at.** Behind another tab or window, browsers stop a page after five minutes, and with it the alarm. The
dashboard prevents this with a lock it never gives back, and lets a worker (`src/clock.js`) count the seconds. In Edge on Windows 11,
on battery, it then went on checking every second. On phones this has not been tested.

**Uptime.** `GET /healthz` needs no token and holds nothing about workers. It answers 503 if minutes are falling
behind or saving fails. Nothing watches it: there is no paging, and no second computer standing by. What covers an
outage instead:

- **It starts itself again.** The task's time trigger repeats every minute with `IgnoreNew`, so a crash, a killed
  process or a power cut costs about a minute, not a shift. The trigger is the watchdog.
- **A crash cannot leave half a file.** The journal is one appended line per event, and `site.json` is written to
  `site.json.tmp` and renamed (`lib/secure.js`). A torn last line in the journal is dropped on the next start; a
  corrupt line anywhere earlier stops the program rather than guessing.
- **The phones carry the shift.** A phone judges its own worker (`src/phone.js` runs the same `src/model.js`), warns
  them, keeps every minute it could not send, and sends them when the server answers again. Minutes already shown to
  the control room are not rewritten.
- **The dashboard stops claiming to be live.** CONNECTION LOST in the banner and the tab title, a notification, and
  "check on workers by radio".

`scripts/e2e.js restart` kills the server in the middle of a shift, holds the outage, and starts another on the same
folder and port: it checks that the phone goes on warning alone, that the crew, the settings and the minutes from
before the crash come back, and that the hole in the history is filled in without anyone touching either screen.

**What is still not covered.** If the computer or its disk is destroyed, the shift goes with it unless a **second
copy** was set up (Set up → second copy, or `--mirror`). Nobody is paged when the server is unhealthy but running.

## Who can do what

| Role | Can | How they get in |
|---|---|---|
| `admin` | Everything, except answer for a worker's phone and open health records | The link shown when Heat Watch starts |
| `supervisor` | The same, without site settings, alerts on locked phones, invitations and sending readings | **Who may open Heat Watch**, or `--users` |
| `viewer` | See the control room and alerts | The same |
| `manager` | See **Trends**: numbers by shift and by place. No names, worker numbers or readings | The same |
| `medical` | See the control room, alerts and **Health records**: one person's closed shifts, minute by minute. Each look goes into the audit log | The same |
| `device` | Send one worker's readings, reports and answers | **Pair phone** |

The full list is in `lib/accounts.js`. An admin can invite anybody as `medical`, also themselves; the audit log shows it.

Only hashes of tokens are stored. **A worker's code works once**: when they agree, their phone gets a token of its own and the
code stops working. An unused one stops after 30 days, and a new one cancels the old one. Set `HEAT_TOKEN` (16 or more
characters) to keep the same admin token between starts.

`--users` replaces the shared link with a file, made with
`node scripts/add-user.js users.json "Name" supervisor|viewer|manager|medical|device [days] [worker ids]`. Nobody is `admin`
then, so set up the site and phones in a normal start first.

In the demo, a request with the admin token may add `X-Heat-As: manager` (or another role, or `device W-101`) and then gets
exactly the rights of that role. That is how **Look at it as** works. A real site ignores the header.

## What is kept, in `data/`

| File | Contents |
|---|---|
| `shift.jsonl` | The running shift: every reading and action, one per line. A restart replays it |
| `shift-<time>.jsonl`, `report-<time>.json` | Closed shifts and their reports |
| `site.json` | Site settings, crew list with each person's days in the heat, how hard the work is in each place, languages, how often alerts were right, token hashes, the address for alerts on locked phones |
| `audit.jsonl` | Sign-ins, actions, refusals, downloads of readings and opened health records, with names |
| `audit.jsonl.head` | How long that log should be, and its last hash, sealed with `HEAT_JOURNAL_KEY`. Delete it and a cut log reads as "nothing says" instead of intact |
| `phone-certificates.json` | The certificates for phones and their private keys |

- **Second copy:** the shifts, reports, `site.json` and the certificates, but not the audit log. When the other disk was away
  and comes back, what is missing is added within ten minutes. To restore, copy the files back into `data/`, or install with
  `--data FOLDER`.
- **Trends and records** are worked out from the saved reports. Nothing else is kept for them.
- **Closing:** a shift nobody closed is closed after four hours without any event: by itself if everyone has signed
  off, otherwise at the next start. The dashboard then names whoever was left on duty.
- **Deleting:** closed shifts older than the site's limit are deleted, here and in the backup. The audit log is not.
- **One person's records** cannot be deleted from closed shifts on their own.
- **Never kept or sent:** how much someone moves. The server only hears whether their phone can feel movement, and when
  nobody answered it. A question that a phone asked by itself and that was answered in time leaves no trace.

## Security

| Protection | How |
|---|---|
| Phones and other computers | Always HTTPS (TLS 1.2 or later), with a certificate this computer makes itself (`lib/cert.js`). Its root is valid for ten years. The key of the root is thrown away at once. What remains can only sign for private addresses and this computer's own name. The certificate the phones see is renewed by itself, every year or when the address changes |
| The page on a worker's phone | A prepared phone keeps the page itself (`sw.js`), so that it opens without signal. Besides that it remembers only what belongs to its owner: their name and code, what they agreed to, and readings that are not sent yet |
| Encrypted files | Set `HEAT_JOURNAL_KEY` (16 or more characters) between shifts, or add `--new-shift`. Shifts closed before that stay unencrypted. Without the key the files cannot be read |
| Audit log | Each entry is chained to the one before, and `audit.jsonl.head` beside it holds how long the log should be, sealed with `HEAT_JOURNAL_KEY`, so lines cut from the end show as well. Check it with `node scripts/verify-audit.js` |
| Tokens | Hashed, tied to a role, and for phones to one worker. Twenty wrong ones from one address within a minute and that address is refused before the token is looked at, so guessing costs a wait and this computer does no work for it. One that works clears the count. Refusals are logged once per address per 10 s |

Limits: the audit log is not encrypted; a rewritten or deleted `.head` cannot be told from one that was never
written, so a cut log then reads as "nothing says", not as intact; and without `HEAT_JOURNAL_KEY` someone with file
access could rebuild the whole thing. Nothing limits how fast a token that works may be used, and there is no single sign-on. The
certificate is not from a public authority, so a phone cannot tell this computer from an impostor on the same network
the first time. That is why its fingerprint is shown in **Set up**. **It has not had a security review or penetration test.**

## Alerts on a locked phone

A web page can wake a locked phone only with a certificate from a public authority, which a computer inside a mine cannot
easily get. So these alerts go through [ntfy](https://docs.ntfy.sh), an app that shows whatever is sent to an address. They
are off until an admin switches them on. The demo never sends any.

| | |
|---|---|
| What leaves the site | Worker number, place, level, how long an alert has waited, and how many people in a place are in trouble. Never a name or a reading |
| Where it goes | The server in the address. On `ntfy.sh` messages are [kept for 12 hours, and up to 14 days in backups](https://docs.ntfy.sh/privacy/). They also pass through Google and, for iPhones, Apple. The country is not stated |
| Who can read it | Whoever knows the address, so its end is long and random. The dashboard shows it to the admin only, and the audit log hides it. To shut someone out, switch off and make a new address |
| What is sent | High and Critical, but not a lost signal, nor a place that is only hot. Alerts that arise together make one message. One that nobody answers is repeated after 2 minutes (Critical) or 5 (High), three messages at most |
| If it fails | It tries again every 15 seconds, and the dashboard says so until it works. Nothing shows whether a phone received a message |

**Your own server** keeps the messages with you. ntfy's server [also runs on Windows](https://docs.ntfy.sh/install/). Enter an
address on it, such as `https://ntfy.example.org/` followed by a name. `http://` is accepted for computers on your own network
only. Android phones then get the alerts straight from it. iPhones need the setting `upstream-base-url` in
[its configuration](https://docs.ntfy.sh/config/).

## Capacity

Measured on the development laptop with 200 workers and an 8-hour shift (`npm run load-test`):

| Measure | Result |
|---|---|
| Server work per shift minute | 0.1 s (worst 0.25 s) |
| Journal, restart | 30 MB, 3 s |
| Server memory | 250 MB |
| 200 phones back after an hour without signal | under 2 s |
| Opening one person's old shift, crew of 14 or 60 | 0.15 s or 0.5 s, during which the server does nothing else |

With a phone per worker sending as well (`node scripts/load-viewers.js 100 200`):

| Dashboards open | First load, worst | Refresh, 95th percentile | Failed |
|---|---|---|---|
| 10 | 0.23 s | 13 ms | none |
| 50 | 0.38 s | 10 ms | none |
| 100 | 0.52 s | 10 ms | none |

All on one computer, so network delay is not included. One server handles one site and one shift at a time.

## Sending readings from other devices

`POST` JSON to `/api/...` with `Authorization: Bearer <token>`. Bodies may be one object or an array. What the screens call a
place is `zone` here.

```bash
curl -H "Authorization: Bearer $HEAT_TOKEN" -d '{"worker_id":"W-201","hr_bpm":96,"skin_temp_c":34.1}' http://127.0.0.1:8080/api/samples
```

| Endpoint | Fields |
|---|---|
| `samples` | `worker_id`, `hr_bpm`, `rr_ms` (list) or `rmssd_ms`, `skin_temp_c`, `core_sensor_c`, `metabolic_w`, temperatures, `battery`, `moves` (can it feel movement?), and `time` or `ago_s` |
| `env` | `zone` and temperatures; `manual: true` for one typed in by hand |
| `workers` | `worker_id`, `name`, `zone`, `age`, `acclimatized`, `back` (from leave), `rest_hr`, `base_rmssd`, `hours_slept`, `hr_unreliable`, `sex` (`female` or `male`), `body_kg`, `kit_kg` (protective gear), `clothing` (`ordinary`, `thin`, `coated`, `double`, `sealed` or `closed`), `height_m`, `restricted` (a doctor has limited their work in heat). `null` takes back what was said |
| `baseline` | `worker_id`, and `rest_hr` or `hours_slept` (last 24 h), `slept_before` (the 24 h before that), `hours_awake` |
| `work` | `zone`, `kind`: `light`, `moderate`, `heavy` or `very` (210, 300, 415 or 525 W) |
| `symptoms`, `cooling`, `duty` | `worker_id`, `on` |
| `check` | `worker_id`, `on`: asks whether they are all right, or says that they have been reached |
| `answer` | Their own device only: `worker_id`, `said` (`fine`, `unwell`, `silent` when nobody reacts, `helped` by whoever found them), `asked` (true if the control room had asked) |
| `help` | `worker_id`, `on`: asks workmates nearby to help, or stops asking |
| `going` | `worker_id` of the helper, `helps` (who needs it), `answer` (`going`, `there`, `cannot`) |
| `ack` | `id`, `by`, `action` (`checked`, `cooling`, `medical`, `sensor`, `other`), `note`, `right` (was the person too hot: true, false or null) |
| `language` | `language`, `key`, `text`, or `remove: true`. The phrases are in `src/words.js` |

| `GET` | Returns |
|---|---|
| `state?since=N` | Workers, results from minute N on, alerts, zones |
| `history?worker=ID` | One worker's whole shift |
| `shifts`, `shifts?id=ID` | Closed shifts, or one report (`id=now` for the running shift) |
| `shifts?id=ID&readings` | Every reading of that shift, as rows for a CSV file |
| `trends?days=N` | What the closed shifts of the last N days add up to, by shift and by place, and what stands out |
| `records`, `records?worker=ID`, `records?worker=ID&shift=ID` | Everyone with a closed shift, one person's shifts, or every minute of one of them. For the role `medical` only |

Without a token: `/healthz`, `/heat-watch.crt` (what phones are told to trust), `/check.html` (is this phone good enough?) and
`/guide/index.html` (these guides).

- Temperatures in °C: `wbgt_c`, or `tnwb_c` (natural wet bulb) and `tg_c` (globe), or `wb_c` and `db_c` (wet and dry bulb).
- Readings are averaged per minute, so a result appears when the minute ends.
- A reading older than 90 seconds must say so with `ago_s`, up to 14 hours. It corrects the estimate and may raise
  an alert, but never changes a level already shown.
- A reading of a sensor in a place counts for up to 15 minutes, one typed in by hand for two hours.
- Limits: 120 readings per worker per minute, 2,000 workers.

For a device that belongs to one worker, use the token at the end of the link **Pair phone** makes, after `#pair=`. With a
`--users` file, give it an entry with the role `device` and the worker's ID instead.

If that device has a screen, add `?mine` to its requests. The reply then says what the worker should see. Heat Watch relies
on it as that worker's phone from then on, so it has to show all of these:

- the `level`;
- which workmate needs help (`others`), and send `going`;
- the question "Are you all right?" while `check` has a `by` but no `said`, and send `answer`.

## How the warning is worked out

1. **Core temperature** is estimated from heart rate, minute by minute (Buller's Kalman filter), adjusted for the
   person's resting heart rate. After a long gap, or a strap put on mid-work, it trusts new readings more.
2. **Risk** within 20 minutes comes from that estimate, how hard the heart is working for the person's age, and skin
   temperature if there is one. The formula was fitted to laboratory data by `npm run tune`.
3. **Rules** can only raise the level: high estimated or measured core temperature, strain, sustained heart rate, heat
   load over the limit, a hot place, and reported symptoms.
4. A level rises at once and falls after five minutes of improvement. A lost heart rate never lowers it. An alert is
   raised again for anybody still Critical 10 minutes, or still High 20 minutes, after the last answer about them: an
   answer says what was done, not that it worked. A lost signal and a place that is only hot never repeat.
   A temperature measured by hand counts for two hours; once it has run out the place stops warning anybody, so the
   control room is told to measure it again.
5. **Time in the heat** counts minutes at 25 °C WBGT or more for people who are not used to it. Past the day's advice they
   show at least Caution. Someone away for seven days starts again and is judged as not acclimatised (`lib/heat.js`).
   A day in the heat is one spell of work, counted when that person signs off, not a shift and not a date: where crews
   overlap a shift can stay open for days, and a date would cut a night shift in two. Two spells on one date are one day.
   A spell is fresh after six hours off duty, and a strap that starts sending brings somebody back on duty by itself, so
   `Site.freshSpells` looks at what is advised for anyone the shift started again, not only for who was pressed on.
   Only a person can end somebody's day, so after sixteen hours on duty the control room is asked to sign them off.
6. **Workmates** are asked at Critical: on duty in the same place, with a phone heard from in the last minute, and
   not unwell, resting, High or Critical themselves.
7. **No answer** makes someone Critical until they answer or somebody has reached them, whatever their heart rate says
   (`src/still.js`). A phone counts as not moving while its smoothed accelerometer stays within 0.5 m/s², about 3 degrees of
   tilt, of where it was. It asks after 5 minutes of that and waits 1 minute. A question from the control room waits 2
   minutes on the phone, and the server raises the alarm by itself after 3. The 5 minutes are a site setting (2-30, or
   never) with no study behind them, so **Trends** counts how often the phones raised the alarm by themselves and how
   many of those people were all right: a site with nothing but false ones is told to give people longer. A question
   somebody answers in time is not counted and nothing is sent for it: only the alarm reaches the server.
8. **A whole area** is in trouble when three people in one place are High or Critical at once, or two where at most four are
   on duty. Their own readings, reports and missing answers count. A hot place or a lost signal alone does not.
9. **Work and rest** turn the NIOSH limit round: the most heat a body may make on average at that temperature, shared
   between work and sitting still in the same place (117 W), rounded down to 5 minutes. How hard the work is also sets the
   limit behind "WBGT over limit". Until someone has said it, moderate work is assumed there and no times are shown.
10. **Recovery** from a cooling break is denied while the heart rate is above 90 or 10 above resting, whichever is higher,
    the core temperature is 38 °C or more, or symptoms stand. It is never confirmed.
11. **Tiredness** gives 4 points for each hour of sleep under 5 in the last 24, 2 for each hour under 12 in the last 48, and
    1 for each hour awake beyond the sleep of those 48. It never changes the level.
12. **Protective gear** makes the work 2.7% heavier for each kilogram, and more for people under 70 kg, for whom the same gear
    is a bigger burden. That lowers the heat limit and shortens the work in each hour. A place shows the times for whoever there is
    burdened most. The risk does not count it again: heavier gear already shows in the heart rate.
    **Clothing** that sweat dries through less well counts as a hotter place: 0.5, 1, 3 or 11 °C, taken off the limit so that the place is
    still shown as measured. A fully closed suit has no limit: no working time is given and the level is at least Caution. Days of
    getting used to the heat are still counted by the temperature of the place alone.
13. **Age** sets the highest heart rate used for the risk and the rule "180 minus age". **Sex** by itself changes nothing: it only stands
    in for a body weight nobody gave (60 kg for a woman, 70 for a man, 60 if not known).
14. **Who may be given the work** comes from the SA guideline's own table of body dimensions, and changes no level: body mass under
    45 kg, or BMI over 35 or under 15, means not fit for work in heat; 45 to 55 kg means no strenuous work, which is work over 160 W
    for each square metre of skin (Du Bois from weight and height, or a standard 1.8 m² when they are not known); under 50 kg, BMI
    30 to 35, or under 20, needs a doctor; and from 50 years at strenuous work the guideline asks for a special medical assessment. A tick for
    "a doctor has limited their work in heat" raises the level to Caution and never records why.
    [Why](validation-results.md#women-and-men-age-and-body-size).

| Piece | Source | Checked? |
|---|---|---|
| Core temperature filter | US patent 10,702,165 (Buller et al.) | Matches the patent text |
| Starting temperature 37.1 °C | Falcone et al. 2024, describing Buller | Secondary source; the patent may use another value |
| Heat load (WBGT) limits by work rate and acclimatisation | NIOSH 2016-106 | Matches |
| WBGT without sun: 0.7 natural wet bulb + 0.3 globe | OSHA Technical Manual III.4 | Matches |
| WBGT from a whirling hygrometer: 0.67 wet + 0.33 dry bulb | Bernard's method, equation 8 in [Lemke & Kjellstrom 2012](https://www.jniosh.johas.go.jp/en/indu_hel/doc/IH_50_4_267.pdf) | Matches; assumes walking pace and no hot surfaces |
| A place is hot from wet bulb 27.5, dry bulb or globe 32, or WBGT 30 °C, and abnormally hot from wet bulb 32.5, dry bulb or globe 37, or WBGT 34 °C. The worst one counts | SA DMRE guideline, [notice 1754 of 2022](https://www.gov.za/sites/default/files/gcis_document/202202/45903gon1754.pdf), table 1. It replaced GN R146 of 2016 on 1 May 2022 | Matches. The table has a dry bulb or globe of 32 to 37 °C both under B (hot) and under C, the class below it: taken as hot. Its definition of a hot environment starts at 32.5 °C for these two, its table at 32. It means the WBGT of an hour; Heat Watch takes the last five minutes, to notice rising heat sooner |
| Heart rate above 180 minus age | NIOSH 2016-106 | Matches; the 5 minutes are ours |
| Time in the heat for new people: 20, 40, 60, 80%; after a week or more away 50, 60, 80% | [NIOSH](https://www.cdc.gov/niosh/heat-stress/recommendations/acclimatization.html) | Matches |
| A day counts after two hours in the heat | [US Army guide](https://webarchive.library.unt.edu/web/20130214204845/http:/www.usariem.army.mil/Pages/download/Heat_Acclimation_Guide_2011.pdf), 2011 | "About two hours"; other sources say 100 minutes |
| Reminder to drink every 30 minutes | SA DMRE guideline 2022, annexures 8 and 10: at least 2 x 250 to 300 ml an hour, and thirst is not enough | Matches |
| Physiological Strain Index, fed the *estimated* core temperature | Moran et al. 1998, quoted by Alele et al. 2021 | Secondary source |
| Classes of work in watts | NIOSH 2016-106, table 5-1 | Matches; one value was picked in each class |
| Most hard-rock mining is heavy work | [Kielblock 2012](https://www.occhealth.co.za/_assets/articles/220/1379.pdf): 340 to 400 W | Matches; newer, mechanised mines can be lighter |
| Protective gear: 2.7% more work per kg | [Dorman & Havenith 2009](https://repository.lboro.ac.uk/articles/journal_contribution/The_effects_of_protective_clothing_and_its_properties_on_energy_consumption_during_different_activities/9448049) | Taken from the abstract. Measured on protective clothing, not on belts, lamps or self-rescuers |
| Clothing: 0.5, 1, 3 and 11 °C WBGT | [ACGIH TLV](https://www.dir.ca.gov/dosh/doshreg/Heat-illness-prevention-indoors/heat-tlv.pdf), table 1 | Matches, and the same table appears in NIOSH 2016-106 citing ACGIH 2014. Confirm against the current booklet |
| Body mass, BMI and 160 W/m² decide who may be given the work | SA DMRE guideline 2022, annexure 6, table 1 and section 1.3.1 | Matches. The guideline gives this annexure "for information only" |
| Du Bois body surface area | Du Bois & Du Bois 1916, as used by ISO 7933 | Matches |
| From 50, strenuous work in heat needs a special medical assessment | SA DMRE guideline 2022, annexure 6, section 1.2.1 | Matches. Laboratory work puts the decline from about 40 ([Larose 2013](https://pmc.ncbi.nlm.nih.gov/articles/PMC3861480/), men only) |
| Watts in the tables are for 70 kg | [ACGIH TLV](https://www.dir.ca.gov/dosh/doshreg/Heat-illness-prevention-indoors/heat-tlv.pdf), table 3 | Matches. Its correction for body weight itself is not applied |
| Minutes of work and rest per hour | The limits of NIOSH 2016-106, turned round | Within about 0.5 °C of its figure 8-2 |
| Recovered: heart rate of 90 or less | NIOSH 2016-106, recovery heart rate | Matches; NIOSH counts the pulse sitting, one minute after stopping |
| Recovered: core temperature below 38 °C | WHO limit, quoted in NIOSH 2016-106 | Matches; ours is an estimate |
| Points for tiredness, and what 5 and 9 mean | [Transport Canada TP 14575E](https://publications.gc.ca/collections/collection_2013/tc/T52-4-87-4-2008-eng.pdf), 2007 | Matches. Made for aviation, not mining. May be copied for non-commercial use only |

**Chosen by the developer, not published:** where Caution, High and Critical start; the 38.5 °C action level; what
each band does to the level; the adjustment for resting heart rate; the 0.5 m/s² and all the minutes in the rule for no
answer; how many people make a whole area; "10 above resting" after a break; the watts within each class of work; how much more gear counts for someone under 70 kg, and the assumed body weights; that a doctor's limit means Caution. Unknown
acclimatisation counts as not acclimatised, unknown age as 35, unknown resting heart rate as 70. The values are at the top
of `src/model.js`, `src/still.js`, `src/phone.js` and `lib/shift.js`.

**Approved thresholds.** `--thresholds approved.json` applies a practitioner's values (see
[the example](../examples/thresholds.example.json)). They can only be stricter than the built-in ones. Change them
between shifts, or add `--new-shift`. The name in the file is shown, not verified.

## CSV files

For replay in the dashboard (open `index.html` as a file, then **About**) and for validation. **Download every reading** in a
shift's report makes one. One row per worker per whole minute. Commas, semicolons and tabs are read, and decimal commas
too, because a South African Excel saves them that way.

| Column | Notes |
|---|---|
| `worker_id`, `minute`, `hr_bpm` | Required. `hr_bpm` may be blank |
| `rr_ms` or `rmssd_ms` | `rr_ms` is separated by semicolons, at least 21 values |
| `skin_temp_c`, `core_sensor_c`, `metabolic_w` | Work rate defaults to 300 W |
| `wbgt_c`, `tnwb_c`, `tg_c`, `wb_c`, `db_c` | Any of the combinations above |
| `core_temp_c` | Measured in a study: charted and used by validation, never seen by the model |
| `time` | Not read. The download has it, to match the minutes with another instrument |
| `person`, `outcome` | Groups trials of one person; an outcome starting with `stopped` counts as trouble |
| `zone`, `age`, `acclimatized`, `rest_hr`, `base_rmssd`, `hours_slept`, `slept_before`, `hours_awake`, `hr_unreliable`, `sex`, `body_kg`, `height_m`, `kit_kg`, `clothing`, `restricted` | Read from the worker's first row. `hours_awake` is at minute 0. With `kit_kg`, leave the gear out of `metabolic_w`, or it counts twice |
| `vo2peak` | Aerobic fitness in ml/kg/min, for a study only. The model never sees it; validation reports by fitness band. `npm run datasets` fills it in from PROSPIE |

`npm run datasets` downloads two studies. Then `npm run tune` refits the formula and reports on people left out, and
`npm run validate:real` scores the current model. `node scripts/validate.js your-data.csv` does the same for your data.
`npm run validate:still` measures how long people go without moving in two open recordings of phones (150 MB). Give it a
folder that already has them after `--`.

## Tests

| Command | What it covers |
|---|---|
| `npm test` | The model, shifts, questions and answers, roles, trends, records, storage, sensors, messages, languages, certificates, codes, the guides, the launcher and the installer |
| `npm run test:browser` | Every control on the dashboard, the phone page and the check page, in headless Edge or Chrome, with simulated sensors. 23 parts, about 80 seconds. `node --experimental-websocket scripts/e2e.js crew papers` runs only those parts, and `--shots FOLDER` keeps pictures |

Not covered: real Bluetooth sensors, real phones and their movement sensors, the certificate on a real phone, whether a phone finds
the practice strap, ntfy itself (a stand-in receives the messages), and the installation with an administrator's permission. The
tests of the installer record what it would tell Windows, and carry out only what stays in a temporary folder.

## Files

| Path | Contents |
|---|---|
| `scripts/install.js`, `scripts/open.js`, `scripts/pack.js` | Installs and removes it; opens the dashboard from the icon; makes the zip file for a mine |
| `scripts/run.js` | Launcher: keeps the server running, in a window or as the installed copy |
| `server.js`, `lib/` | Server: shifts, site, access (`lib/accounts.js`), network and certificates, reports, trends and records (`lib/past.js`), encryption, backup, alerts on locked phones (`lib/push.js`), these guides as web pages (`lib/guide.js`) |
| `src/model.js`, `src/alerts.js` | The model; the alert log and alarm rules |
| `index.html`, `src/app.js`, `src/views.js`, `src/manage.js` | Dashboard: control room, charts, crew and settings |
| `src/trends.js`, `src/records.js`, `src/papers.js` | Trends for the manager, health records for the nurse or doctor, papers and codes to print |
| `phone.html`, `src/phone.js`, `src/ble.js`, `src/still.js`, `sw.js` | The worker's phone page, Bluetooth sensors, whether someone moves, and the page kept on the phone |
| `check.html`, `problem.html` | Is this phone good enough? What the icon shows when Heat Watch does not run |
| `src/words.js` | Everything the phone says, for translation |
| `src/qr.js`, `src/data.js` | QR codes; simulated crew and CSV import |
| `scripts/` | Practice strap, datasets, fitting, validation, load tests, users, audit check |
