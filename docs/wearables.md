# What to buy

Each worker needs **a heart rate strap and a phone**. Checked in December 2026 from makers' documents.
**None of this has been tested with Heat Watch on real hardware.** Try one set before buying more.

**To try a phone before buying a strap**, double-click `Practice strap` on a Windows computer with Bluetooth. The computer
then pretends to be a strap, and shows whether the phone, its browser and the connection work.

## The phone

It runs a web page, so there is no app to install. It needs Bluetooth, a movement sensor (accelerometer) and one of the
browsers below. **Prepare a phone**, under **Set up**, checks whether a phone is good enough.

| Phone | Browser |
|---|---|
| Android | Chrome |
| iPhone | [Bluefy](https://apps.apple.com/app/id1492822055), because Safari cannot use Bluetooth sensors. Whether it can feel movement there is not known |

Without movement a phone cannot notice that its owner has stopped moving. The dashboard then says so next to their name.

**Heat is a problem for ordinary phones.** Apple says iPhones are
[designed for places up to 35 °C](https://support.apple.com/118431), and above that the screen may dim or go
black. Samsung gives [the same range](https://www.samsung.com/africa_en/support/galaxy-battery/care-and-maintenance/)
and warns of unexpected shutdowns. A place in a mine counts as abnormally hot from 37 °C, so an ordinary phone may fail
exactly where it is needed.

**For underground work, look at the i.safe IS540.M1.** It is an Android phone made for mines.
[Its data sheet](https://r-stahl.com/fileadmin/tx_aimeos/Files/n_/gb/SDS_PV_2761968_en_GB/single-data-sheet-smartphone-is540-m1-smartphone-mining-set-319872-en-gb-rstahl.pdf)
lists approval for firedamp (ATEX and IECEx group I, M1), a South African certificate (SABS MS/23-0835X), use from
-20 to 60 °C, Bluetooth 5.2 and a replaceable battery. The sheet dates from September 2024, so ask the seller for
the current certificate.

The page keeps the screen on, so plan for charging or a spare battery on a full shift.

**Supervisors** can open the dashboard on any phone. For alerts while it is locked they need the free app ntfy, for Android or
iPhone, and internet where they are.

## The strap

| Device | Sends | Notes |
|---|---|---|
| **Polar H10** chest strap | Heart rate, beat intervals | First choice. The maker states [400 hours of battery and use up to 50 °C](https://support.polar.com/e_manuals/h10-heart-rate-sensor/polar-h10-user-manual-english/technical-specifications.htm) |
| Other straps and armbands with standard Bluetooth heart rate, such as Polar Verity Sense | Heart rate, sometimes beat intervals | A mines rescue trial in Queensland used a Verity Sense with a similar method |
| Garmin watches in Broadcast Heart Rate mode | Heart rate | Drains the watch faster |
| CORE body temperature sensor (greenTEG) | Core and skin temperature | Optional, and worn as well as a strap. Uses the maker's [open Bluetooth specification](https://github.com/CoreBodyTemp/CoreBodyTemp) |

**Heart rate is what matters.** Beat intervals are only shown in a chart; in our data they did not improve the heat
warnings. So a cheaper strap without them is good enough.

CORE's reading is an estimate too. In [one study](https://doi.org/10.6084/m9.figshare.22299121) of 12 runners it read
0.3 to 0.5 °C below an ingested pill before exercise. So it can raise an alert here but never lower one.

## Will not work with the phone page

These send their data to the maker's own system. Each needs an agreement with the maker and a small program that
passes readings to Heat Watch ([how](technical.md#sending-readings-from-other-devices)).

| Device | Why consider it | What to ask |
|---|---|---|
| Bodytrak 1 IS (in-ear) | The only wearable found that is [advertised with ATEX and IECEx approval](https://newequipment.com/product-news/software-computers/product/21281265/bodytrak-bodytrak-1-is-safety-wearable-for-atex-and-iecex-environments) for explosive atmospheres | The certificate itself, live data, validation studies |
| SlateSafety BAND V2 (armband) | Built for industrial heat stress | Live data, approval for hazardous areas |
| Garmin through the [Health Companion SDK](https://developer.garmin.com/health-sdk/overview/) | Streams heart rate from Garmin watches | Licence terms; needs a phone app |

## Before going underground

- **No strap above is approved for gassy areas**, as far as we could find. Do not take one in without the mine's
  approval.
- The phone needs the mine's Wi-Fi. Without it the phone still warns the worker, but the control room sees No data.
  It opens again without signal only on a phone that was prepared (**Set up**, **Prepare a phone**).
- Test fit first. A loose or dry strap loses the heartbeat, and then nobody can be watched.
