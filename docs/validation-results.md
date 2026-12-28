# How good are the warnings?

Heat Watch compared with core temperature measured by a rectal probe, in two published laboratory
studies. Run on 24 December 2026 with the built-in thresholds. To repeat it: `npm run datasets`, then
`npm run tune`.

## In short

- In 103 of 155 trials the person reached 38.5 °C or had to stop. Heat Watch had warned beforehand in
  **98 of the 103**, typically 20 minutes ahead. Five trials got no warning.
- **False alarms** took up 15% of the safe minutes in one study and 7% in the other.
- Everyone was judged by a version of the model that had never seen them. They were volunteers in a
  laboratory, **not miners on a shift**. This does not show that Heat Watch is safe to rely on.

## Data

| Study | People and trials | What was measured | Terms |
|---|---|---|---|
| [PROSPIE](https://doi.org/10.17028/rd.lboro.26076577), Loughborough University | 40 people, 155 trials, 9 climates (25 to 40 °C), protective clothing, treadmill walking | Rectal temperature, heart rate, beat intervals, skin temperature, work rate, climate | CC BY-NC 4.0: **non-commercial use only** |
| [Notley, Meade & Kenny 2020](https://osf.io/c3r4x/) | 9 men, 18 trials, cycling at 40 °C | Rectal temperature, heart rate, skin temperature, metabolic rate | Public, no licence stated: ask before redistributing |

The data is downloaded when needed and never committed.

## How it was judged

- **Fair scoring.** The risk formula was fitted to PROSPIE. For these results its people were split into
  ten groups, and each group was scored by a formula fitted to the other nine. Notley was never used for
  fitting.
- **Trouble** means the measured core temperature reached 38.5 °C (91 trials) or the person had to stop
  before that (12 trials).
- **Warned** means High or Critical, from the worker's own readings, at some time in the 30 minutes before.
  An alert that only says the place is hot does not count.
- **False alarm** means High or Critical while the measured core temperature was below 38 °C and no trouble
  came in the next 30 minutes.
- Ranges in brackets are 95% intervals from resampling whole people.

## Results

| Measure | PROSPIE | Notley |
|---|---|---|
| Trouble with a warning | 98 of 103, 95% (90 to 99) | nobody got into trouble |
| Typical warning (median) | 20 min | |
| Minutes at 38.5 °C or more that were flagged | 97% of 2,348 (94 to 99) | never reached |
| False alarms, share of safe minutes | 15% of 8,514 (11 to 18) | 7% of 2,456 (2 to 12) |
| Trouble-free trials with an alert at some point | 90% of 52 | 39% of 18 |
| Estimated minus measured core temperature, average | -0.07 °C (-0.11 to -0.03) | +0.04 °C (-0.08 to 0.14) |
| Typical error (RMSE) | 0.30 °C (0.28 to 0.32) | 0.29 °C (0.25 to 0.34) |
| 95% limits of agreement | -0.64 to +0.50 °C | -0.53 to +0.61 °C |
| Average error while truly at 38.5 °C or more | **-0.31 °C** (-0.39 to -0.23) | never reached |

**Does the percentage mean what it says?** The risk is the chance of trouble within 20 minutes.

| Heat Watch said | 3% | 14% | 24% | 34% | 44% | 54% | 65% | 74% | 85% | 94% |
|---|---|---|---|---|---|---|---|---|---|---|
| It happened | 2% | 14% | 27% | 35% | 40% | 54% | 61% | 73% | 85% | 93% |

## What this means

1. **No warning is not proof of safety.** In the five missed trials the app showed Caution (18 to 29% risk)
   and never High. Four of them ended because the person could not go on, at heart rates of only 122 to 143.
   How someone feels matters more than the screen: that is what "I feel unwell" is for.
2. **The core temperature estimate reads low when it matters most**, by about 0.3 °C, and now it is known for whom:
   a heavier worker, and anyone whose heart rate stays modest under a heavy load. Both are much worse than the average
   suggests — see [where the estimate reads low](#the-five-trials-that-got-no-warning-and-what-they-have-in-common).
   Never use it to clear someone.
3. **Expect alerts that come to nothing.** Under PROSPIE's hard conditions, nine in ten trouble-free trials
   raised one at some point.
4. **In very hot places nearly everyone is High.** The South African guideline of 2022 calls a place abnormally hot
   from a wet bulb of 32.5 °C, a dry bulb or globe of 37 °C, or a WBGT of 34 °C. Counting those alerts, 62% of
   PROSPIE's safe minutes and all of Notley's were High. The app labels them as the place, not the person, and ranks a strained
   worker above them.

## Why High starts at 30%

| High starts at | Warned | Typical warning | False alarms, PROSPIE and Notley |
|---|---|---|---|
| **30%** (used) | 98 of 103 | 20 min | 15% and 7% |
| 35% | 97 of 103 | 16 min | 11% and 5% |

This was the developer's choice, not a medical one. An approved thresholds file can set it lower.

## Compared with the first version

Scored the same way:

| | First version | Now |
|---|---|---|
| Trouble with a warning | 97 of 103 | 98 of 103 |
| Typical warning | 25 min | 20 min |
| False alarms, PROSPIE and Notley | 22% and 18% | 15% and 7% |
| Typical core temperature error, PROSPIE | 0.32 °C | 0.30 °C |

So it warns about as often, somewhat later, with clearly fewer false alarms. What changed:

- A risk formula fitted to data replaced hand-picked score weights.
- The estimate uses each person's own resting heart rate.
- It recovers when a strap goes on mid-work. With the first 45 minutes of each trial hidden, the first version
  then read 0.95 °C too low over the next ten minutes; now it is 0.17 °C. After a hidden hour: 1.21 and 0.46 °C.

**Tried and dropped:** a countdown to 38.5 °C (right 58% of the time, so it was removed from the dashboard),
heart rate variability and a thermometer reading before the shift (neither improved the warnings).

**Correction.** An earlier version of this page said lost heart rate caused most late warnings. That was wrong.
Most of those gaps exist because the study took the pulse only every five minutes in many trials. This data
cannot show how often a strap drops out at work, or what that costs.

## Women and men, age and body size

Prof. Lindiwe Zungu (University of Venda) asks mines to measure their leading indicators, such as exposure and incidents,
separately for women and men, and says that digital tools help only if they are designed "ethically and gender-responsively"
([Women in Mining Indaba, 20 August 2026](https://mhsc.org.za/wp-content/uploads/2026/08/3.Engineering-mining-environments-for-WIM.-Prof-L-Zungu.pdf)).
This section says what the evidence supports, what Heat Watch does, and what is still untested.

**In short: Heat Watch asks for body weight, height and gear, not for sex.** Sex is kept only to stand in for a body weight
nobody gave, and to report results separately, as here.

### What the research says

| Question | What was found | Where |
|---|---|---|
| Do women fail South African heat tolerance screening more often? | About 4% of women, against 0.5 to 4% of men. The early reports of women struggling were not borne out | [MHSC/SIMRAC Health 817](https://mhsc.org.za/sites/default/files/public/research_documents/Health%20817_%20A%20pilot%20study%20to%20assess%20the%20heat%20tolerance%20of%20female%20miners%20(1%20volume,%2040%20pages)%20Report.pdf), 27 women and 17 men, SA mines |
| What separated the women who failed from those who passed? | **Not sex.** Higher body mass (79 vs 70 kg), higher BMI (30 vs 28), bigger body surface area, lower surface-area-to-mass ratio, and lower fitness | The same study |
| Is sex itself a useful predictor? | Little, once fitness and body size are known. Havenith's regression lost sex as a predictor once VO₂max and body build were added | [Foster et al. 2020 review](https://www.frontiersin.org/articles/10.3389/fphys.2020.541483/full) |
| Are there real differences? | Yes. Women sweat less at the maximum, which costs them in dry heat and helps them in humid heat. On average they have less body mass and lower aerobic capacity, and both raise the risk | Foster et al. 2020; Shapiro et al. 1980 |
| The menstrual cycle? | Core temperature is about 0.4 °C higher in the luteal phase. In the SA study it did not explain the failures | MHSC Health 817 |

The MHSC study's own conclusion is blunt: *"Within the context of recruiting a labour force to undertake physically demanding
work in hot environments, gender matching is irrelevant. The reason is that health risk is defined irrespective of gender."*
It then says the thing that matters: women in that study had lower aerobic capacity, so more of them fall in the group that
should not be given strenuous work. **The risk is real, and body size and fitness are how to see it.**

### What Heat Watch does

| | What it does |
|---|---|
| **Body weight and height** | Give the BMI and the skin area. Both decide who may be given which work, by the SA guideline's own table |
| **Gear** | Counts towards how hard the work is, and towards the limit for the place |
| **Sex** | Nothing, unless no body weight was given; then it assumes 60 kg for a woman and 70 kg for a man, and says it is assuming |
| **Pregnancy, past heat illness, failed screening** | A single tick, "a doctor has limited their work in heat". The reason is never recorded |

Sex is **not** in the risk formula. Adding it to the fit on PROSPIE barely changed the warnings for people left out of the
fit, and it would have *lowered* the risk shown for women. That would have been the wrong way round.

### Did the warnings work as well for everyone?

On people left out of the fit in PROSPIE:

| | People | Trouble with a warning | False alarms, share of safe minutes |
|---|---|---|---|
| Women | 17 | 40 of 43 (93%) | 19% |
| Men | 21 | 53 of 55 (96%) | 11% |
| Under 60 kg | 9 | 22 of 23 (96%) | 15% |
| 60 to 75 kg | 19 | 46 of 48 (96%) | 19% |
| 75 kg or more | 12 | 30 of 32 (94%) | 8% |
| BMI under 25 | 30 | 72 of 74 (97%) | 16% |
| BMI 25 or more | 10 | 26 of 29 (90%) | 12% |
| Least fit third, VO₂peak under 45 | 14 | 37 of 40 (93%) | 19% |
| Middle third, 45 to 55 | 15 | 35 of 37 (95%) | 15% |
| Fittest third, 55 or more | 11 | 26 of 26 (100%) | 10% |
| Under 50 years | 40 | 98 of 103 (95%) | 15% |
| 50 or older | none | | |

Two people are recorded as both sexes in the data and are left out of the first two rows.

- **Women got more false alarms** and slightly fewer warnings before trouble. The groups are too small to say whether the
  second is more than chance.
- **Body size did not bias the warnings**, which is the useful finding for a crew of mixed build.
- PROSPIE set the treadmill for each person, so heavier people worked harder in watts. It therefore **cannot** test the
  guideline's rules about who may be given a fixed job, only whether the warnings work across builds.

### Why do women get more false alarms? Three answers that turned out to be wrong

PROSPIE records each person's height, body fat and VO₂peak, so these can be tested rather than guessed at.

1. **Aerobic fitness, as something the model should know.** Adding VO₂peak to the risk formula made it *worse* on people
   left out of the fit: log-loss 0.3762 to 0.3805, AUC 0.889 to 0.886. Heat production per kilogram of body mass did no
   better (0.3762 to 0.3755, AUC unchanged). Neither moved the women's share of safe minutes over the High threshold.
2. **A core temperature estimate biased against women.** There is none, and it runs the other way. Averaged within each
   person, the estimate reads 0.06 °C low for women and 0.09 °C low for men; while the measured temperature is 38 °C or
   more, 0.13 °C low for women against 0.23 °C for men.
3. **Fitness as the real cause, with sex along for the ride.** The pooled gradient above looks convincing: 19% of safe
   minutes for the least fit third, 10% for the fittest. It does not survive being split by sex. Within the women it is
   flat or slightly reversed (17%, 20%, 21%); the whole gradient belongs to the men (25%, 10%, 8%). Four to nine people
   in a cell is not enough to carry it.

**So the difference is not explained.** Read the fitness rows in the table above with that in mind: they are reported
because the question matters, not because this data settles it.

### The estimate reads low for heavier workers

This one is real. Averaged within each person, the core temperature estimate is 0.04 °C low under 60 kg and 0.16 °C low
at 75 kg or more; while the measured temperature is 38 °C or more, 0.10 °C against 0.30 °C. Heart rate alone understates
how hot a heavy person is, and heavier people are the ones the warnings reach latest.

A correction was tried: a few beats taken off the heart rate the filter sees, per kilogram above 70 kg, one-sided so that
lighter people are left exactly as the published filter has them. Tuned and scored on everyone it looked worthwhile, 100
of 103 troubles warned instead of 98. Held out — the strength chosen on nine tenths of the people and scored on the tenth —
it warned 98 of 103, exactly as the uncorrected model does, and raised false alarms from 14.9% to 15.3%. Nine of the ten
folds chose the same strength; the tenth did not, and it happened to hold both trials the correction would have saved.
That is noise, so **the correction is not in the app**. The bias is, and a practitioner reading an estimate for a heavy
worker should know about it.

### The five trials that got no warning, and what they have in common

All five were missed for the same reason, and it is not the risk formula. In every one the estimate was far below the
measured temperature at the moment of trouble: P2-C2 read 37.69 °C against a measured 38.45, P3-C2 37.79 against 38.52,
P7-C2 37.79 against 38.50. The core term carries a weight of about 3.2, so being 0.7 °C low costs roughly 2.2 in the
exponent — more than any other reading can make up.

They were all working hard at a modest heart rate. P3-C2 was making 549 W at 130 beats; P3-C3 was making over 1,000 W at
126. A trial that *was* warned, P37-C6, was making 789 W at 145. When the pulse does not keep up with the work, an
estimate built from the pulse cannot see the heat.

`npm run validate` now reports this directly:

| Heart effort per W/kg | Estimate error while measured ≥ 38 °C |
|---|---|
| under 0.06 | **−0.29 °C** |
| 0.06 to 0.09 | −0.15 °C |
| 0.09 or more | −0.07 °C |

| Body weight | Estimate error while measured ≥ 38 °C |
|---|---|
| under 60 kg | −0.11 °C |
| 60 to 75 kg | −0.16 °C |
| 75 kg or more | **−0.28 °C** |

**Two things were tried and neither worked.**

- **Telling the risk how hard the work is**, as watts per kilogram above the 4.3 W/kg it already assumes, one-sided so
  that hard work could raise the risk but never lower it. Held out it warned the same 98 of 103 and missed the same five,
  because the term adds about 0.16 to the exponent where 2.2 is needed. It did cut false alarms from 14.9% to 14.2%, but
  the Notley set could not corroborate that (its body weights are blank and its work rates sit below the reference, so
  the term never fires there), and it would make the risk depend on a work class typed in by a supervisor. Not kept.
- **Flagging "heart rate is low for this work"** so a supervisor could distrust the number. At a threshold low enough to
  catch all five it fires in 155 of 155 trials and 63% of all working minutes. The missed trials are not outliers on this
  measure — two of them sit near the median. Useless as a flag.

**What this means.** The remaining error is in the core temperature estimate, not in the formula built on top of it, and
it cannot be fixed from a heart rate. Breaking this ceiling needs a different measurement: a real core sensor for the
people in the bad region above, or a heat-balance model of the ISO 7933 kind that predicts heat storage from the work
rate and the climate instead of inferring it from the pulse. Both are larger pieces of work than anything tried here.

### Age

Nobody in either study was over 40, so Heat Watch's warnings are **untested in older workers**. Two sources disagree about
what to do, and Heat Watch follows the South African one:

- The SA guideline of 2022 says *"A person's age does not have a direct bearing on heat tolerance and should not serve as a
  contra-indication to work in hot environments"* (annexure 6), and names **50** as the age from which strenuous work in
  heat needs a special medical assessment. Heat Watch shows that note, and only when the work really is strenuous.
- Laboratory work says the decline starts earlier: whole-body heat loss falls measurably from about **40**
  ([Larose et al. 2013](https://pmc.ncbi.nlm.nih.gov/articles/PMC3861480/), men), and in nine older men working at the ACGIH
  limits, rectal temperature passed 38 °C in every one of them in the two hardest conditions
  ([Lamarche et al. 2017](https://www.tandfonline.com/doi/full/10.1080/15459624.2017.1321844)).

So the heat limits Heat Watch shows may be too generous for older workers, and no published number says by how much. It
invents none.

### Why body weight does not change the heat limit itself

ACGIH says the watts in its work table may be multiplied by body weight over 70 kg. That would **raise** the limit for a
lighter worker. For work whose effort is set by the job rather than by the body, that is the wrong direction: at the same
absolute work rate a lighter person stores heat faster, which is why the SA guideline keeps people under 55 kg off strenuous
work. The two cannot both be right, so Heat Watch applies neither correction to the limit, and uses the guideline's own
rules about who may be given the work instead. Those rules do use body size, through BMI and through watts per square metre
of skin.

## Suits that keep sweat in

The same 40 °C climate, the same treadmill walk, 20 trials each:

| | Got into trouble | Half of those by | Core temperature rose |
|---|---|---|---|
| Cloth overalls | 5 of 20 | minute 70 | 0.9 °C an hour |
| Suit that sweat cannot get through | **20 of 20** | minute 50 | 1.3 °C an hour |

The warnings from the heart came in time in all 24 troubles in such suits, so the risk formula is unchanged. What was wrong was the advice
before anybody is in trouble: the heat limit and the times to work and rest took a sealed suit for ordinary clothes. They now
add what ACGIH gives for each kind of clothing, 11 °C for a sealed suit. For a fully closed suit ACGIH gives no number and forbids
these ones, so Heat Watch gives no working time and shows at least Caution.

- **The effect of the weight of gear is not tested here.** It follows a published average for protective clothing.

## Can a phone tell that someone has stopped moving?

A phone asks "Are you all right?" when it has not felt a movement for five minutes. To repeat this:
`npm run validate:still`. People who are awake should seldom go long without a movement:

| Phone in a trouser pocket | Recordings | Each lasts | Longest time without a movement: half stay under | 90% stay under | Worst |
|---|---|---|---|---|---|
| Walking | 72 | 27 to 168 s | under 1 s | 1 s | 1 s |
| Standing | 48 | 42 to 328 s | 37 s | 76 s | 117 s |
| Sitting | 48 | 38 to 255 s | 68 s | 153 s | 205 s |

And someone lying quietly must not be taken for awake because they breathe. With the phone on the waist there was no
movement in 107 of 120 recordings (89%), each 5 to 23 seconds long.

So five minutes leaves room above the worst case, but the recordings are hardly longer than that. Someone who sits very
still for a long time will be asked now and then. Nothing here shows how often a phone at work asks without need, or
whether it notices a collapse in or near a machine that shakes it.

Data: [MotionSense](https://github.com/mmalekzadeh/motion-sense) (Malekzadeh et al. 2019, 24 people, MIT licence) and
[Smartphone-Based Recognition of Human Activities and Postural Transitions](https://doi.org/10.24432/C54G7M) (Reyes-Ortiz
et al. 2015, 30 people, CC BY 4.0). Healthy volunteers, no miners.

## Limits

- Volunteers walking or cycling for about one to three hours. The dry heat in most trials differs from humid
  stopes.
- Fitted and mostly tested on one laboratory's data. The Notley study has nine people and no trouble, so it
  tests false alarms only.
- Judge the evidence by the number of people and events, not minutes.
- Resting heart rate comes from the seated rest before each trial, as the phone's rest check does.
- Where PROSPIE took the pulse every five minutes, each reading stands until the next was due.
- PROSPIE: WBGT is the published value per climate, and estimated from air temperature and humidity in the
  cooling area. Work rate is measured oxygen use where available, otherwise the ACSM walking equation. Chest
  skin temperature is used.
- Notley: work rate assumes the study's average body surface area (1.9 m²). WBGT is taken from the matching
  PROSPIE climate. Age is the group average.
- Not tested by this data: real Bluetooth sensors, phones, the points for tiredness, the times to work and rest,
  "Not recovered yet", the warning for a whole area, and catching up after lost signal.
