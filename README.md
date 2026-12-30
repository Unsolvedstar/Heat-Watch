# Heat Watch

Heat Watch warns when someone working in heat may be about to overheat. It also asks people who stop moving whether they are all
right, and raises the alarm when they do not answer. Each worker wears a heart rate strap linked to a phone. One Windows
computer in the control room shows the whole crew.

**It is a prototype, not a medical or safety device.** It has been tested on recorded laboratory data, never on
miners and never with a real strap or phone. It can miss danger. Never use it to clear anyone to keep working.

## Try it first

Double-click **Try the demo**. It opens 100 minutes into the four-hour shift of a made-up crew and shows the rest in less than
two and a half minutes. After about a minute one of them has stopped moving and does not answer. It keeps nothing.

**Look at it as**, at the top, shows the same shift the way a worker, a supervisor on the move, a manager, or a nurse or doctor sees
it. At the end those who are well go home. Sign off the others and close the shift under **Shifts** to see its report.

The zip file for a mine has all it needs. In the project folder itself, install [Node.js](https://nodejs.org) first, the
version marked LTS.

## Who sees what

| | What they see | How they get in |
|---|---|---|
| **Worker** | On their own phone: how they are doing and what to do. Never anybody else's readings | A code, scanned once with that phone |
| **Supervisor on the move** | On their own phone: does anybody need me now? The people, the places and the alerts | An invitation as **Supervisor** |
| **Control room** | The whole crew, the places and the alerts, with an alarm sound | The icon on the computer |
| **Manager** | **Trends**: how the shifts went and which places cause trouble. Never who it was about | An invitation as **Manager** |
| **Nurse or doctor** | **Health records**: one person's shifts. Every record they open is written down | An invitation as **Nurse or doctor** |
| **Someone who only looks** | The same as the control room, but they can change nothing | An invitation as **Looks only** |

Print a page for each of them under **Set up**, **Paper to hand out**. It says what they see and what to do.

## Set up your site, once

**Installing it** takes one double-click and an administrator: [docs/install.md](docs/install.md). Nothing may be installed? Then
double-click **Start Heat Watch** and leave its black window open.

**Set up** lists the first steps:

1. **Name the site**, say who to call in an emergency and who answers questions about personal information, and list the
   places people work in.
2. **Add the crew** under **Crew**, one by one or by pasting rows from a spreadsheet. Give each person's age and whether they are
   used to working in heat, new to it, or back from leave. Weigh their protective gear once and enter that too: heavier gear means
   shorter work in the heat, most of all for a lighter person. Say what they wear, too, and change it when they put on a suit that keeps
   sweat in: that is far more dangerous than its weight. Body weight and height are optional, but with them Heat Watch says who the South
   African guideline would keep off strenuous work in heat. Sex is optional and changes nothing.
3. **Let phones connect.** Then choose **Prepare a phone** and do this with every phone. It makes the phone trust this
   computer, and checks whether the phone is good enough.
4. **Invite the others**: supervisors, manager, nurse or doctor. Each gets a link of their own.
5. **Keep a second copy** on another disk, in case this computer breaks.
6. **Add a language**, if your crew reads another one better than English. Someone who speaks it well fills in the
   phrases, and a second person reads them. Each worker then chooses it on their phone.

What to buy, including a phone made for mines: [docs/wearables.md](docs/wearables.md).

**No strap yet?** Double-click **Practice strap**, and this computer pretends to be one. Scan a worker's code with a phone, choose
this computer in the phone's list, then press 1 to 4 in the window to rest, work, overheat or let the strap come loose. If the
computer has no Bluetooth, choose *Practise without a strap* on the phone. Practice is marked everywhere and kept apart
from real readings.

## Every shift

**Before it starts**, open **Crew**. **Getting ready for the shift** says what is still missing: codes for the phones, the alarm
sound, the temperature of each place. **Print codes for phones** makes a card for each worker. A code works for one phone, once, within
30 days.

**The worker**

1. Opens the page on the phone and connects the strap.
2. Sits still for three minutes before work, so the warnings fit them, and says how long they have slept.
3. Keeps the phone on their body, charged, with the page open. The lamp on it says what to do, and it sounds an alarm.
   In the heat it also says when to drink, every half hour.
4. Answers when the phone asks **Are you all right?**
5. Presses **I feel unwell** if something is wrong. The supervisor is told at once.
6. Goes to help when the phone says that a workmate in the same place is in danger, if they can get there safely.

**The supervisor**

1. Measures the wet and dry bulb temperature in each place, and again every two hours: **Enter reading** in **Control
   room**. Say there too how hard the work is. The place then shows how long to work and rest.
2. Keeps the dashboard in front, with the sound on. Grey means that nothing is wrong. Colour, a shape and a word appear
   only when somebody has to act.
3. Answers every alert with what was done, and says whether the person really was too hot. **Shifts** adds up how
   often Heat Watch was right at your site.
4. Records cooling breaks. Heat Watch says when someone has not recovered yet.
5. Signs people off once they have left the heat. Workers can do it on their phone, but not while they are High or
   Critical or have reported feeling unwell.
6. Closes the shift under **Shifts**. That saves a report to print or download.

## If someone does not answer

A phone asks **Are you all right?** when it has not felt its owner move for five minutes. Moving is answer enough. You
can ask too, with **Ask if they are all right** in **Control room**. Then they have to press **I am fine**, twice,
because a wet pocket can press a button too.

Without an answer in one minute, or two when you asked, they are Critical whatever their heart rate. Their phone makes
as much noise as it can, so that they can be found. The control room sounds the alarm, and workmates in the same place
are asked to go.

1. Send someone. **Check the air before anyone goes in:** what stopped them may still be there.
2. Whoever reaches them presses **I am with them** on their phone, also twice.
3. Once you know how they are, answer the alert or choose **They have been reached**.

If their phone has no signal, your question cannot reach it, and the alarm goes after three minutes. Change the five
minutes, or switch that question off, under **This site** in **Set up**.

**If several people in one place are in trouble at once**, Heat Watch warns for the whole area. The ventilation may have
stopped or the air may be bad. Get everyone out, and check both before anyone goes back.

## Away from the control room

**At a glance** shows in large letters whether anyone needs somebody now. Put it on a screen on the wall, or open it on
your own phone, where it is called **Now** and opens by itself. It sounds the alarm there too, but only while the page is open.

**Alerts on a locked phone** reach a phone in your pocket. They need the internet and a free app, ntfy:

1. Tell your crew first, and fill in the part about it in the worker notice. Their phones ask them to agree again.
2. In **Set up**, under **Alerts on a locked phone**, choose **Make an address**, then **Switch on**.
3. Follow the steps shown there on the phone of each supervisor.
4. Lock the phone and choose **Send a test**.

The worker number, place and level of whoever is High or Critical then leave your site, but never a name or a reading. The
service keeps them for 12 hours, and in backups for up to 14 days. Whoever knows the address can read them, so give it only
to supervisors.

**Someone must still watch the dashboard.** Messages can come late or not at all. An alert that nobody answers is sent three
times at most, and a lost signal or a place that is only hot is not sent.

## What the levels mean

*Risk* is the estimated chance that someone reaches a core temperature of 38.5 °C, or has to stop, within 20 minutes.

| Level | Raised by | Do |
|---|---|---|
| **Critical** | Risk of 75%, an estimated core temperature of 38.5 °C, very high strain, a report of feeling unwell, or no answer to *Are you all right?* | Stop work, call for help, cool them, stay with them |
| **High** | Risk of 30%, a heart rate above 180 minus their age for 5 minutes, or an abnormally hot place | Out of the heat for a cooling break now |
| **Caution** | Risk of 15%, an estimated core temperature of 38 °C, or a hot place | Water and an earlier break |
| **No data** | No heart rate for 3 minutes | Contact them now. Then check strap, phone and signal |
| **No alert** | None of these | Normal breaks. It does not prove they are safe |

A place is *hot* from a wet bulb of 27.5 °C, a dry bulb or globe of 32 °C, or a WBGT of 30 °C, and *abnormally hot* from 32.5, 37
or 34 °C. The worst one counts. These are the classes of the
[South African guideline of 2022](https://www.gov.za/sites/default/files/gcis_document/202202/45903gon1754.pdf).

## How long to work and rest

Each place shows how many minutes of every hour to work there, for people who are used to the heat and for people who are
not. The times follow the [limits of NIOSH](https://www.cdc.gov/niosh/docs/2016-106/pdfs/2016-106.pdf), a US health
institute, and count on sitting still in the same place for the rest of the hour. They appear once you have measured the
temperature and said how hard the work is. In an abnormally hot place there are none: take people out, or follow the site
procedure. Your mine's code of practice comes first.

**Back from a cooling break:** Heat Watch says *Not recovered yet* while someone's heart rate is above 90 (or more than 10
above their own resting rate, if that is higher), their core temperature is 38 °C or more, or they feel unwell. When it no
longer says so, check them face to face before you send them back.

## People who are new to the heat

[Almost half of deaths from heat at work](https://www.osha.gov/heat-exposure/protecting-new-workers) happen on someone's
first day. So Heat Watch counts the time that people who are new, or back after a week or more away, spend in the heat. It
tells them and you when it is enough for the day. The shares of a normal shift are
[advice from NIOSH](https://www.cdc.gov/niosh/heat-stress/recommendations/acclimatization.html):

| Day in the heat | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|
| New | 20% | 40% | 60% | 80% | all |
| Back from leave | 50% | 60% | 80% | all | |

It can only count where the temperature has been measured. After a week, decide whether a new person is used to the heat
and change it under **Edit**. Heat Watch never decides that for you.

## People who are tired

Before work the phone asks how long someone slept in the last two days and how long they have been awake. Heat Watch turns
that into points, with
[a rule made for Canadian aviation](https://publications.gc.ca/collections/collection_2013/tc/T52-4-87-4-2008-eng.pdf).
From 5 points it tells you to keep an eye on them. From 9 the phone tells them to talk to you before they start: do not let
them, and if they are already working, let someone take over.

It rests on what people say, so nobody should be punished or lose pay for an honest answer. It never changes the heat level.

## Looking back

- **Shifts** has a report of every closed shift, with what happened to each person and how fast alerts were answered.
- **Trends** adds the shifts up for a week, a month, three months or a year. **What stands out** comes first, each with what to do
  about it.
- **Health records** shows a nurse or doctor one person's shifts minute by minute. It is closed to everybody else, also to
  the control room.

**To play a shift again**, open its report and choose **Download every reading**. The file has worker numbers but no
names. Then open `index.html` in the folder of the program, choose **About** and load the file.

## When something goes wrong

| You see | What it means | Do |
|---|---|---|
| **NO SIGNAL** on a phone | It warns the worker by itself and sends the missing minutes later. The control room shows No data | Check on the worker |
| **CONNECTION LOST** on the dashboard, with an alarm | This screen no longer hears from Heat Watch | Check on workers by radio. It carries on by itself when the connection is back |
| **Heat Watch is not running** after you press the icon | Nobody is being monitored | Check on workers by radio, and restart the computer. The shift is saved |
| **NOBODY IS BEING MONITORED** in the black window | It could not start again. The reason is above that line | Go back to your site's usual checks |
| **No workmate nearby can be asked** | Nobody else in that place has a phone in touch and is well enough to help | Send someone |
| **Measure the temperature again in ...** | The last reading there was above the guideline and is more than two hours old, so nobody is being warned about the place | Measure it again with **Enter reading** |
| **Sign off ... if they have finished** | They have been on duty longer than any shift. Until somebody signs them off, their day in the heat never ends and they stay on "Enough heat for today" | Check they are safe, then **Sign off** under **Crew** |
| **Their phone cannot tell when they stop moving** | It has no movement sensor, or the worker has not allowed it | Ask them now and then if they are all right |
| **Alerts are NOT reaching the phones of supervisors** | No internet, or the message service is down. The alarm on the dashboard still works | Stay at the dashboard. Check the internet connection |
| **The second copy is not being written** | The other disk is missing or full | Connect it again |
| A phone is lost or broken | | **New code** for that worker under **Crew**, on another phone. The old one stops working |

## How good are the warnings?

In two laboratory studies (49 people, 173 trials), judged by a version that had never seen them:

- It warned before **98 of the 103** times someone reached 38.5 °C or had to stop, typically 20 minutes ahead.
- **False alarms** took up 15% of the safe minutes in one study and 7% in the other.
- The estimated core temperature is typically 0.3 °C off, and reads about 0.3 °C low in the hottest people.

Can a phone tell that someone has stopped moving? In recordings of at most five and a half minutes, people who sat or stood
with a phone in their pocket never went longer than three and a half minutes without a movement it could feel. That is why it
waits for five. Longer recordings, and machines, have not been tested.

Details and limits: [docs/validation-results.md](docs/validation-results.md).

## What it cannot do

- **It does not measure gas or oxygen.**
- **It can fail to notice that someone has collapsed**, for example in a machine that runs or shakes, or when their phone
  is not on them. When it does notice, the alarm goes after six minutes.
- **The phone page must stay open with the screen on.** Without signal it opens only on a phone that was prepared.
- **Ordinary phones are made for places up to 35 °C** and may shut down in greater heat.
- **Ordinary phones and straps are not approved for gassy areas.**
- **Some people's heart rate misleads**, for example because of beta blockers, fever or some heart conditions. Tick
  *Heart rate may mislead* for them. They always show at least Caution.
- The dashboard is in English only. So are the phones, until someone fills in another language.
- Everything depends on one computer. If it stops, only the phones still warn.

## Before using it with real people

1. Try it yourself with a strap and a phone, first resting, then exercising somewhere cool. Then lie still and let the
   alarm go.
2. Have an occupational medical practitioner set the thresholds and actions, and fit them into the mine's code of
   practice on thermal stress.
3. Give every worker the notice in [docs/worker-notice.md](docs/worker-notice.md), once your information officer has
   approved it.
4. Get the mine's approval for every device taken underground.
5. Run it beside your existing checks without acting on it, and compare. There is a
   [draft study plan](docs/validation-protocol.md).

## Not for sale

Heat Watch is published under the [PolyForm Noncommercial License 1.0.0](LICENSE), which allows use for research,
teaching and evaluation, and by universities, public research and public health bodies and government, but not
commercial use.

It is licensed that way because of what it depends on. The risk formula was fitted to the PROSPIE data from
Loughborough University, which is licensed for **non-commercial use only**, and the core temperature method is
covered by US patent 10,702,165. Nobody can grant more than they hold, so those conditions travel with it.
**A mine running it for its own workers probably falls outside the licence**, even with nothing being sold; that is
the question to settle, with Loughborough, before a real trial. [NOTICE.md](NOTICE.md) sets all of this out, and
[CITATION.cff](CITATION.cff) says how to cite it. None of it is legal advice: get your own before relying on Heat
Watch in a real operation.

## More

| | |
|---|---|
| [docs/install.md](docs/install.md) | Installing it at a mine: the computer, the network, the phones, backup and updates |
| [docs/wearables.md](docs/wearables.md) | Which straps and phones work |
| [docs/worker-notice.md](docs/worker-notice.md) | Draft privacy notice |
| [docs/validation-results.md](docs/validation-results.md) | How the warnings were tested |
| [docs/validation-protocol.md](docs/validation-protocol.md) | Draft plan for a study with real workers |
| [docs/technical.md](docs/technical.md) | Options, access, security, data formats, how the model works, tests |

On a Mac or Linux, run `npm run demo` or `npm start` in a terminal instead of double-clicking.
