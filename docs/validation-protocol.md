# Heat Watch: draft validation protocol and medical sign-off

**Status: draft, not approved.** It has not been reviewed by a clinician, statistician or ethics
committee. Blank fields are decisions for the people named, to be made before any data is
collected.

## The question

Can Heat Watch, using a heart rate strap, a phone and the temperature of each place, warn early enough that an
underground worker is heading towards a dangerous core temperature, without raising so many
false alarms that warnings are ignored?

## What is known today

- Several formulas have been checked against published text (see `technical.md`). That shows they
  were typed in correctly, not that the system works.
- It has been compared with two open laboratory studies (see `validation-results.md`). Its error,
  missed-event rate and false-alarm rate **underground are unknown**.
- The risk formula was fitted to one of those studies. The alert cut-offs were chosen by the
  developer. The points for tiredness follow a guide for Canadian aviation and never change the level.
- Phones ask "Are you all right?" after five minutes without movement. The 0.5 m/s² that counts as not
  moving was chosen on recordings of volunteers sitting, standing and lying down, none longer than five
  and a half minutes and none near machines. **The five minutes themselves have nothing behind them.**
  A site can now see how its own setting is working out: **Trends** counts every alarm a phone raised by
  itself and how many of those people were all right, and says so when none of them has been real. That
  is a record of false alarms, not of missed ones, so it can lower the number but never justify raising it.
- It has never been tried with real straps and phones on a working crew.
- A supervisor can say of each alert whether the person was really too hot, and **Shifts** adds this up. It is an opinion
  formed after the alert, and says little about people who overheated without one. It cannot replace this study.
- The core temperature method is covered by US patent 10,702,165. Resolve licensing first.

## Study design

1. **Shadow mode.** Heat Watch records but nobody acts on its heat warnings. Workers stay under
   the mine's existing heat stress management programme, which alone decides when to stop work.
   The phone still warns the person who wears the strap, and that cannot be switched off. Note each time
   someone rested because of it, or a danger it prevented will look like a false alarm.
2. **Reference measure.** Core temperature from a validated method (for example an ingestible
   sensor), time-synchronised with the strap to the minute. Screen participants for the
   device's contraindications.
3. **Participants.** Volunteers from the target jobs, covering women and men (report them separately), people over 40, a range of fitness and
   acclimatisation. Taking part or declining must not affect employment.
4. **Conditions.** The range of wet bulb temperatures and work rates met on site.
5. **Sample size.** Number of workers: ______ . Number of shifts: ______ . A statistician should
   set these from the number of high-temperature events expected, not the number of minutes.
6. **Freeze the system.** Record the software version and thresholds file before starting. If
   anything is tuned on study data, test it again on workers who were not used for tuning.
7. **When someone stops moving.** At agreed moments a volunteer lies still, with the phone where it is
   normally carried: on rock, on a mat, in and next to each kind of running machine. Note whether the phone
   asked, when the alarm went, and when somebody reached them. The control room knows of the test.
   Also ask workers to count how often their phone asked while they were fine. Heat Watch does not
   record that when they answer in time.

## Stopping and safety rules

- Reference core temperature at or above ______ °C: remove from heat under the site procedure.
- Any symptom of heat illness: treat immediately, whatever any device shows.
- Someone does not answer "Are you all right?": somebody goes to them at once. This alert is always acted on.
- Who watches the reference readings during the shift: ______ .

## Analysis

In the report of each shift choose **Download every reading**. Fill in the measured values in its empty `core_temp_c`
column, matching them by the time of day, then run:

```bash
node scripts/validate.js study.csv thresholds.json
```

It reports the following. Set the pass marks **before** seeing results.

| Measure | Pass mark |
|---|---|
| Bias of estimated core temperature | within ______ °C |
| 95% limits of agreement | within ______ °C |
| Trouble (action level reached, or had to stop) with an alert in the 30 minutes before | at least ______ % |
| Typical warning time | at least ______ minutes |
| Minutes above the action level flagged High or Critical | at least ______ % |
| Safe minutes flagged High or Critical (false alarms) | no more than ______ % |

These have to be counted by hand:

| Measure | Pass mark |
|---|---|
| Planned tests of lying still in which the alarm went | at least ______ % |
| Time until somebody reached them | no more than ______ minutes |
| Times a phone asked someone who was fine, per person and shift | no more than ______ |

With five or more people the script adds 95% intervals that allow for repeated trials per person. A
statistician should confirm the method. Report every participant, including dropouts, and report results
separately for new starters and for anyone whose heart rate was flagged as unreliable. Also report how
often a strap or phone stopped working, and for how long: laboratory data says nothing about that.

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
| Risk for Caution (%) | 15 | 5 to 15 | |
| Risk for High (%) | 30 | 10 to 30 | |
| Risk for Critical (%) | 75 | 40 to 75 | |
| Minutes of improvement before an alert steps down | 5 | 5 to 60 | |
| Minutes without heart rate before "No data" | 3 | 1 to 3 | |
| Minutes a temperature reading stays current | 15 | 5 to 15 | |

Also to be decided by the practitioner:

- the suggested actions shown for each level, and which workers need the "heart rate may mislead" flag;
- how hard the work is in each place, which sets the times to work and rest;
- when someone may go back after a cooling break;
- how long someone may lie still before their phone asks (built in: 5 minutes);
- what happens at 5 and at 9 points for tiredness, and fitness-for-work rules in general. The software
  does not determine fitness for work.
