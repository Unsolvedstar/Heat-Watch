# Notices

Required Notice: Copyright 2026 Tshedza Tshikovhi (https://github.com/Unsolvedstar/Heat-Watch)

Heat Watch is published under the [PolyForm Noncommercial License 1.0.0](LICENSE). That licence, and not a
permissive one, because two things it depends on are not free for commercial use, and nobody can grant more
than they hold.

## Why non-commercial

**The risk formula was fitted to PROSPIE**, the Loughborough University heat-strain dataset
([doi:10.17028/rd.lboro.26076577](https://doi.org/10.17028/rd.lboro.26076577)), which is published under
**CC BY-NC 4.0: non-commercial use only**. The dataset itself is never committed to this repository — it is
downloaded when needed and `datasets/` is ignored by git — but the coefficients fitted to it are in
[`src/model.js`](src/model.js) (`risk.withSkin` and `risk.hrOnly`, produced by `scripts/tune.js`). Those numbers
are what turn a heart rate into a warning, so the non-commercial condition travels with them.

**The core temperature filter is covered by US patent 10,702,165** (Buller et al.). A copyright licence cannot
grant patent rights, and the PolyForm licence's patent grant covers only the licensor's own patents. Anyone
practising the method may need a licence from the patent holder, whatever this repository says.

The second validation dataset, [Notley, Meade & Kenny 2020](https://osf.io/c3r4x/), is publicly posted with no
licence stated. Ask the authors before redistributing it. It is not committed here either.

## What is not settled

PolyForm Noncommercial permits use by "charitable organizations, educational institutions, public research
organizations, public safety or health organizations, environmental protection organizations, or government
institutions". A university, a research group and a government department are therefore clearly inside it.

**A private mining company running it for its own workers is probably not**, even though nothing is being sold.
That is the one question to resolve before a real trial, and resolving it means asking Loughborough University
about the PROSPIE terms, not changing this file. The alternative is to refit the risk formula on data that
carries no such condition, which would make new coefficients and need validating again.

Nothing here is legal advice. See [the README](README.md#not-for-sale) and
[docs/validation-protocol.md](docs/validation-protocol.md).

## Standards and published methods

Heat Watch implements limits and methods from NIOSH 2016-106, the ACGIH TLV for heat stress, the South African
DMRE thermal stress guideline (notice 1754 of 2022), ISO 7933, Moran's Physiological Strain Index, Du Bois body
surface area and others. Each is cited, with what was checked against the source, in the table under
[docs/technical.md](docs/technical.md). Those documents are the property of their publishers and are referenced,
not reproduced.

## Not a medical or safety device

Heat Watch has been tested against two laboratory studies, never on a shift. It is not certified, not a medical
device, and not a substitute for a mine's own thermal stress controls. See
[docs/validation-results.md](docs/validation-results.md) for what the warnings were actually measured to do,
including what they missed.
