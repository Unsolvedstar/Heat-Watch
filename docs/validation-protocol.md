# Heat Watch: draft validation protocol and medical sign-off

**Status: draft, not approved.** It has not been reviewed by a clinician, statistician or ethics
committee. Blank fields are decisions for the people named, to be made before any data is
collected.

## The question

Can Heat Watch, using a heart rate strap and zone temperatures, warn early enough that an
underground worker is heading towards a dangerous core temperature, without raising so many
false alarms that warnings are ignored?

## What is known today

- Several formulas have been checked against published text (see the README). That shows they
  were typed in correctly, not that the system works.
- The system has only run on simulated data. Its error, missed-event rate and false-alarm rate
  are **unknown**.
- The score weights, alert cut-offs, forecast and fatigue index were chosen by the developer.
- The core temperature method is covered by US patent 10,702,165. Resolve licensing first.

## Study design

1. **Shadow mode.** Heat Watch records but nobody sees or acts on its alerts. Workers stay under
   the mine's existing heat stress management programme, which alone decides when to stop work.
2. **Reference measure.** Core temperature from a validated method (for example an ingestible
   sensor), time-synchronised with the strap to the minute. Screen participants for the
   device's contraindications.
3. **Participants.** Volunteers from the target jobs, covering a range of age, fitness and
   acclimatisation. Taking part or declining must not affect employment.
4. **Conditions.** The range of wet bulb temperatures and work rates met on site.
5. **Sample size.** Number of workers: ______ . Number of shifts: ______ . A statistician should
   set these from the number of high-temperature events expected, not the number of minutes.
6. **Freeze the system.** Record the software version and thresholds file before starting. If
   anything is tuned on study data, test it again on workers who were not used for tuning.

## Stopping and safety rules

- Reference core temperature at or above ______ °C: remove from heat under the site procedure.
- Any symptom of heat illness: treat immediately, whatever any device shows.
- Who watches the reference readings during the shift: ______ .

## Analysis

Prepare a CSV in the format in the README, with measured values in `core_temp_c`, then run:

```bash
node scripts/validate.js study.csv thresholds.json
```

It reports the following. Set the pass marks **before** seeing results.

| Measure | Pass mark |
|---|---|
| Bias of estimated core temperature | within ______ °C |
| 95% limits of agreement | within ______ °C |
| Over-threshold minutes flagged High or Critical | at least ______ % |
| Workers who crossed the threshold with no alert | no more than ______ |
| Warning time before crossing | at least ______ minutes |
| Cool minutes flagged High or Critical (false alarms) | no more than ______ % |

The script treats minutes as if independent. A statistician should add confidence intervals
that allow for repeated measures per worker. Report every participant, including dropouts and
lost signal, and report results separately for new starters and for anyone whose heart rate was
flagged as unreliable.

## Approvals needed before data collection

| Approval | Name | Date |
|---|---|---|
| Occupational medical practitioner | | |
| Research ethics committee | | |
| Information officer (biometric data under POPIA: consent, access, retention, deletion) | | |
| Mine manager and health and safety representatives | | |
| Underground equipment approval (intrinsic safety) for every device carried | | |

## Medical sign-off of thresholds

The practitioner records approved values in a thresholds file (see
`examples/thresholds.example.json`) and starts the server with `--thresholds`. The file can only
make the built-in values stricter. The software records the name typed into it; it does not
verify identity, so keep the signed paper record.

| Setting | Built in | Allowed range | Approved |
|---|---|---|---|
| Core temperature action level (°C) | 38.5 | 37.8 to 38.5 | |
| Core temperature caution level (°C) | 38.0 | 37.5 to 38.0 | |
| Physiological strain critical | 7.5 | 6.0 to 7.5 | |
| Minutes of improvement before an alert steps down | 5 | 5 to 60 | |
| Minutes without heart rate before "No data" | 3 | 1 to 3 | |
| Minutes a temperature reading stays current | 15 | 5 to 15 | |

Also to be decided by the practitioner: the suggested actions shown for each level, which
workers need the "heart rate may mislead" flag, and fitness-for-work rules. The software does
not determine fitness for work.
