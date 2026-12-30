// What outlives one shift: the site's name, zones and crew, paired phones, people and closed shifts.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Shift, BadRequest, need, text, CONTROL } = require('./shift.js');
const { buildReport, readings } = require('./report.js');
const { Past } = require('./past.js');
const { INVITED, hashToken, newToken } = require('./accounts.js');
const { Push } = require('./push.js');
const heat = require('./heat.js');
const { RANK } = require('../src/alerts.js');
const { WORDS, problem } = require('../src/words.js');
const secure = require('./secure.js');

const EMPTY = { version: 1, id: null, name: '', emergency: '', privacy: '', zones: [], retainDays: null, phones: false, workmates: true, shiftHours: 8, waterMin: 30, stillMin: 5, workers: {}, accounts: [], history: [], notice: '',
  work: {}, // zone -> how hard the work is there
  host: '', // what this computer is called on the network, if it has a name there that phones can find
  mirror: '', // a folder on another disk for a second copy of everything
  push: '', // where alerts for locked phones go; '' for nowhere
  languages: {}, // name -> { phrase: its translation }, for the phones
  results: { since: null, right: 0, wrong: 0, unwell: 0, warned: 0, // added up over all closed shifts, without names
    rightCritical: 0, wrongCritical: 0, rightHigh: 0, wrongHigh: 0 } };
const WORKER_KEYS = ['worker_id', 'name', 'zone', 'age', 'acclimatized', 'rest_hr', 'base_rmssd', 'hr_unreliable', 'sex', 'body_kg', 'height_m', 'kit_kg', 'clothing', 'restricted'];
const ARCHIVED = /^(shift|report)-(\d{13})\.jsonl?$/;
const CODE_DAYS = 30; // a code for a phone that nobody has used by then stops working
const LITTLE = 500e6; // bytes left on the disk: weeks of shifts, and time to do something about it

class Site {
  // options go to each Shift: speed, now, limits. keep: false forgets everything on exit (the demo).
  constructor({ dir, name = 'shift', keep = true, mirrorDir = null, passphrase = null, closeNow = false, ...options }) {
    Object.assign(this, { dir, keep, mirrorDir, passphrase, options, clock: options.now ?? Date.now, network: null, push: null });
    this.journal = path.join(dir, `${name}.jsonl`);
    this.file = path.join(dir, 'site.json');
    this.data = { ...structuredClone(EMPTY), ...(keep && fs.existsSync(this.file) ? secure.loadFile(this.file, passphrase) : {}) };
    this.data.id ??= crypto.randomUUID();
    this.about = {}; // the program's version, for Set up
    this.chosen = !mirrorDir; // the folder for the second copy is chosen in Set up, not on the command line
    this.mirrorDir ??= (keep && this.data.mirror) || null;
    this.mirror = this.mirrorDir && path.join(this.mirrorDir, `${name}.jsonl`);
    this.past = new Past(this);
    if (this.data.push && keep) this.push = new Push(this.data.push, this.clock);
    this.openShift(closeNow);
  }

  // Many changes at once (a pasted crew list) are written together.
  save() {
    this.shift.version++;
    this.saving ??= setImmediate(() => this.flush());
  }

  flush() {
    clearImmediate(this.saving);
    this.saving = null;
    if (!this.keep) return;
    const save = (dir, problem, text) => {
      try {
        secure.saveFile(path.join(dir, 'site.json'), this.data, this.passphrase);
        if (problem === 'site') this.shift.problems.delete('site');
      } catch (e) {
        this.shift.problems.set(problem, `${text} (${e.code || e.message}).`);
      }
    };
    save(this.dir, 'site', 'The crew list and settings are NOT being saved');
    if (this.mirrorDir) save(this.mirrorDir, 'mirror', 'The second copy is not being written');
  }

  newShift(key = this.passphrase) {
    return new Shift({ ...this.options, journal: this.journal, mirror: this.mirror, key });
  }

  openShift(closeNow) {
    // Encryption switched on since this shift began: it can be closed, but not carried on.
    const first = this.passphrase && fs.existsSync(this.journal) ? fs.readFileSync(this.journal, 'utf8').split('\n')[0] : '';
    const plain = first !== '' && !secure.headerOf(first);
    let shift = this.newShift(plain ? null : this.passphrase);
    if (plain && shift.worked() && !shift.over() && !closeNow) {
      throw new Error('The shift in progress is not encrypted. Close it first, or add --new-shift to close it now.');
    }
    if (shift.worked() && (closeNow || shift.over())) {
      const left = [...shift.workers.values()].filter(w => shift.active(w)).map(w => w.id);
      this.archive(shift, { why: shift.ended ? null : closeNow ? 'Closed when the server was started with --new-shift.'
        : 'Closed automatically: nothing had happened for four hours.', endMinute: shift.lastEvent });
      if (!shift.ended && !closeNow) {
        this.data.notice = 'The last shift was never closed, so it was closed automatically.'
          + (left.length ? ` These people were never signed off: ${left.join(', ')}. Make sure they are safe.` : '');
      }
      shift = this.newShift();
    } else if (!shift.worked() && (shift.over() || shift.otherLimits || plain)) {
      fs.rmSync(this.journal); // nobody worked: only the start line and the crew list are in it
      shift = this.newShift();
    }
    this.startWith(shift);
  }

  startWith(shift) {
    this.shift = shift;
    Object.assign(shift, { workmates: this.data.workmates, waterMin: this.data.waterMin, stillMin: this.data.stillMin });
    for (const [zone, kind] of Object.entries(this.data.work)) shift.setWork(zone, kind);
    for (const w of Object.values(this.data.workers)) shift.addWorker(this.forShift(w));
    this.freshSpells(); // the journal may have brought somebody back on duty by their strap alone
    this.newDay(id => shift.workers.get(id).duty !== 'on');
    this.push?.begin(shift);
    this.flush();
  }

  // How much heat is advised depends on the date and on when someone last worked, so it is looked at again each day.
  newDay(which) {
    this.today = heat.dayOf(this.clock());
    for (const [id, w] of Object.entries(this.data.workers)) {
      if (!which(id)) continue;
      const before = heat.usedTo(w);
      heat.checkAway(w, this.today);
      if (heat.usedTo(w) !== before) this.shift.addWorker(this.forShift(w));
      this.shift.setPlan(id, heat.plan(w, this.data.shiftHours));
    }
  }

  // Someone back from leave is judged like someone who is not used to the heat.
  forShift(w) { return { ...w, acclimatized: w.heat?.back ? false : w.acclimatized }; }

  // A worker's day in the heat ends when they sign off, not when somebody gets round to closing the shift. Where
  // crews overlap, a shift can stay open for days: counting only at the close would leave the days at a standstill
  // and everybody stuck on "Enough heat for today". A spell of work is also the right unit for a night shift,
  // which a change of date would cut in two.
  setDuty(body) {
    const id = String(body?.worker_id ?? '');
    const stood = this.shift.workers.get(id)?.duty;
    const out = this.shift.setDuty(body);
    const w = this.shift.workers.get(id), kept = this.data.workers[id];
    if (w && kept && !w.practice && stood === 'on' && w.duty === 'done') {
      heat.count(kept, w.heat, w.plan, heat.dayOf(this.clock()));
      this.save(); // the debounced one (setImmediate): no synchronous whole-file write in a request
    }
    this.freshSpells(); // coming back on may have started their heat again, and that decides what is advised
    return out;
  }

  // A fresh spell of work is a fresh day in the heat, and how much of it is advised follows the days counted so
  // far. Shift decides when a spell is fresh, not this: a strap that starts sending brings somebody back on duty
  // by itself, with nobody in the control room pressing anything, and that worker would otherwise spend the whole
  // day on yesterday's smaller allowance. A week away still starts the days again, which newDay cannot do for
  // anyone who is not waiting (a shift that runs for days never has everybody waiting).
  freshSpells() {
    for (const [id, w] of this.shift.workers) {
      if (!w.fresh) continue;
      w.fresh = false;
      const kept = this.data.workers[id];
      if (!kept || w.practice) continue;
      const used = heat.usedTo(kept);
      heat.checkAway(kept, heat.dayOf(this.clock()));
      if (heat.usedTo(kept) !== used) this.shift.addWorker(this.forShift(kept));
      this.shift.setPlan(id, heat.plan(kept, this.data.shiftHours));
      this.save();
    }
  }

  // Moves the finished journal aside and writes its report next to it.
  archive(shift, { why = null, closedBy = null, endMinute }) {
    const id = String(Math.round(this.clock())).padStart(13, '0');
    const report = buildReport(shift, { id, site: this.data.name, closedBy, why, endMinute });
    const at = m => shift.startMs + (m * 60000) / shift.speed;
    for (const row of report.workers) {
      const w = this.data.workers[row.id];
      // For whoever is still on duty. Anyone who signed off was counted then, for the day they stopped, and
      // lib/heat.js counts a day once: naming the same day here is what keeps it from counting twice.
      if (w && row.from != null) heat.count(w, row.heat, row.plan, heat.dayOf(at(row.signedOff?.m ?? row.from)));
    }
    this.remember(report, this.keep ? null : { rows: readings(shift), frames: Object.fromEntries([...shift.workers].map(([who, w]) => [who, w.frames])) });
    if (this.keep) {
      secure.saveFile(path.join(this.dir, `report-${id}.json`), report, this.passphrase);
      try {
        if (this.mirrorDir) {
          secure.saveFile(path.join(this.mirrorDir, `report-${id}.json`), report, this.passphrase);
          fs.copyFileSync(this.journal, path.join(this.mirrorDir, `shift-${id}.jsonl`));
        }
      } catch { /* a missing second disk must not keep a shift from being closed: the next one says so, and lookAfter mends it */ }
      fs.renameSync(this.journal, path.join(this.dir, `shift-${id}.jsonl`));
    } else {
      fs.rmSync(this.journal);
    }
    return id;
  }

  // Adds a closed shift to the list and to all that is added up. minutes: its readings, where nothing is kept on disk.
  remember(report, minutes = null) {
    const real = report.workers.filter(w => !w.practice), at = m => report.startMs + (m * 60000) / report.speed;
    this.data.history.unshift({
      id: report.id, began: at(report.began), ended: at(report.ended), closedBy: report.closedBy, workers: real.length, alerts: report.alerts.length,
      worst: real.map(w => w.worst?.level).filter(Boolean).sort((a, b) => RANK[b] - RANK[a])[0] ?? null,
    });
    const sum = this.data.results;
    for (const [k, n] of Object.entries(report.results)) sum[k] = (sum[k] ?? 0) + n; // a site set up by an older version has fewer
    sum.since ??= at(report.began);
    this.past.add(report);
    if (minutes) (this.reports ??= new Map()).set(report.id, { report, ...minutes });
  }

  // Closed shifts older than the site's chosen limit are deleted, here and in the backup folder.
  prune() {
    if (!(this.data.retainDays > 0) || !this.keep) return [];
    const old = id => this.clock() - Number(id) > this.data.retainDays * 86400000;
    const gone = [];
    for (const dir of [this.dir, this.mirrorDir].filter(d => d && fs.existsSync(d))) {
      for (const file of fs.readdirSync(dir)) {
        const id = ARCHIVED.exec(file)?.[2];
        if (!id || !old(id)) continue;
        fs.rmSync(path.join(dir, file));
        gone.push(file);
      }
    }
    if (gone.length) {
      this.data.history = this.data.history.filter(h => !old(h.id));
      this.past.forget();
      this.save();
    }
    return gone;
  }

  // Called every few seconds: a shift everyone has left is closed once it has been quiet for long enough.
  tick() {
    this.shift.advance();
    this.freshSpells(); // a strap may have brought somebody back on duty with nobody pressing anything
    this.push?.watch(this.shift);
    const s = this.shift;
    if (heat.dayOf(this.clock()) !== this.today) {
      // Anyone who has signed off is between spells of work, like someone who has not started, so their advice is
      // looked at again; only somebody at work is left alone, because their day is still running. startWith agrees.
      this.newDay(id => s.workers.get(id)?.duty !== 'on');
      this.save();
    }
    if (!s.worked() || !s.over() || [...s.workers.values()].some(w => s.active(w))) return;
    this.archive(s, { why: 'Closed automatically: everyone had signed off and nothing had happened for four hours.', endMinute: s.lastEvent });
    this.startWith(this.newShift());
    this.prune();
  }

  // ---- crew ----

  addWorker(body) {
    const id = body?.worker_id;
    const full = { ...this.data.workers[id] };
    for (const k of WORKER_KEYS) if (body && body[k] !== undefined) full[k] = body[k];
    // Said again without a change, it keeps the days already done; a person's word overrules what was worked out.
    const back = body?.back === undefined ? Boolean(full.heat?.back) : body.back === true;
    const used = full.acclimatized === true ? (back ? 'back' : 'yes') : heat.usedTo(full);
    if (!this.data.workers[id] || used !== heat.usedTo(this.data.workers[id])) full.heat = heat.fresh(used, heat.dayOf(this.clock()));
    this.shift.addWorker({ ...this.forShift(full), hours_slept: body?.hours_slept, note: body?.note });
    for (const k of Object.keys(full)) if (full[k] == null || full[k] === '') delete full[k];
    this.data.workers[id] = full;
    this.shift.setPlan(id, heat.plan(full, this.data.shiftHours));
    if (full.zone && !this.data.zones.includes(full.zone)) this.data.zones.push(full.zone);
    this.save();
  }

  removeWorker(body) {
    const id = body?.worker_id;
    need(this.data.workers[id] || this.shift.workers.has(id), 'unknown worker_id');
    if (this.shift.workers.has(id)) this.shift.removeWorker(body);
    delete this.data.workers[id];
    this.data.accounts = this.data.accounts.filter(a => a.role !== 'device' || !a.workers.includes(id));
    this.save();
  }

  setBaseline(body) {
    this.shift.setBaseline(body);
    const w = this.data.workers[body.worker_id];
    if (!w || body.rest_hr == null) return;
    Object.assign(w, { rest_hr: Math.round(body.rest_hr), rest_at: new Date(this.clock()).toISOString() });
    this.save();
  }

  // How hard the work is in a zone: kept for the next shifts too.
  setWork(body) {
    const zone = text(body?.zone, null);
    need(zone, 'zone is required');
    this.shift.setWork(zone, body.kind);
    this.data.work[zone] = body.kind;
    this.save();
  }

  // ---- phones and people ----

  account(entry) {
    const token = newToken();
    this.data.accounts.push({ id: crypto.randomUUID().slice(0, 8), ...entry, tokenHash: hashToken(token), created: new Date(this.clock()).toISOString() });
    this.save();
    return token;
  }

  // A new code for a worker replaces the old one, so a lost phone is cut off by pairing another. A code works once: it is
  // printed on paper, and whoever finds it later must not be able to send readings as that worker.
  pair(body) {
    const id = body?.worker_id;
    need(this.keep, 'the demo runs sixty times too fast for real phones: start Heat Watch normally to pair one');
    need(this.data.workers[id], 'unknown worker_id');
    this.data.accounts = this.data.accounts.filter(a => a.role !== 'device' || !a.workers.includes(id));
    const token = this.account({ name: `Phone of ${id}`, role: 'device', workers: [id], once: true, expires: new Date(this.clock() + CODE_DAYS * 86400000).toISOString() });
    return { worker_id: id, links: this.links(`phone.html#pair=${token}`) };
  }

  setConsent(body, user) {
    const a = this.data.accounts.find(x => x.id === user.id);
    need(a, 'this phone was paired another way');
    a.consentAt = new Date(this.clock()).toISOString();
    // From here on the phone uses a token of its own. The code stays good until that has arrived, in case this answer is lost.
    const token = a.once ? newToken() : null;
    if (token) a.nextHash = hashToken(token);
    this.save();
    return token ? { token } : undefined;
  }

  // The phone has shown its own token: the code on the paper is used up.
  settle(account) {
    account.tokenHash = account.nextHash;
    for (const k of ['nextHash', 'once', 'expires']) delete account[k];
    this.save();
  }

  invite(body) {
    const name = text(body?.name, null);
    const days = body.days ?? 365;
    need(name, 'name is required');
    need(INVITED.includes(body.role), `role must be one of ${INVITED.join(', ')}`);
    need(Number.isInteger(days) && days >= 1 && days <= 730, 'days must be 1-730');
    need(!this.data.accounts.some(a => a.role !== 'device' && a.name.toLowerCase() === name.toLowerCase()), `${name} already has access: remove it first`);
    const token = this.account({ name, role: body.role, expires: new Date(this.clock() + days * 86400000).toISOString() });
    return { links: this.links(`#token=${token}`) };
  }

  revoke(body) {
    const before = this.data.accounts.length;
    this.data.accounts = this.data.accounts.filter(a => a.id !== body?.id);
    need(this.data.accounts.length < before, 'no such person');
    this.save();
  }

  links(rest) {
    return (this.bases?.() ?? []).map(b => ({ label: b.label, url: `${b.url}/${rest}` }));
  }

  // ---- settings and shifts ----

  async update(body) {
    need(body && typeof body === 'object', 'nothing to change');
    const d = this.data;
    if (body.name !== undefined) d.name = text(body.name, '');
    if (body.emergency !== undefined) d.emergency = text(body.emergency, '', 80);
    if (body.host !== undefined) {
      const host = text(body.host, '', 253).toLowerCase();
      need(!host || (/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(host) && /[a-z]/.test(host.split('.').at(-1))), 'that is not a name on a network, such as heatwatch.mine.example');
      d.host = host;
      this.network?.refresh();
    }
    if (body.mirror !== undefined) this.copyTo(text(body.mirror, '', 240));
    if (body.privacy !== undefined) d.privacy = text(body.privacy, '', 80); // who answers questions about personal information
    if (body.zones !== undefined) {
      need(Array.isArray(body.zones) && body.zones.length <= 200, 'zones must be a list of names');
      d.zones = [...new Set(body.zones.map(z => text(z, null)).filter(Boolean))];
    }
    if (body.retain_days !== undefined) {
      need(body.retain_days === null || (Number.isInteger(body.retain_days) && body.retain_days >= 1), 'retain_days must be a whole number, or null to keep');
      d.retainDays = body.retain_days;
    }
    if (body.shift_hours !== undefined) {
      need(Number.isFinite(body.shift_hours) && body.shift_hours >= 1 && body.shift_hours <= 12, 'shift_hours must be 1-12');
      d.shiftHours = body.shift_hours;
      this.newDay(() => true);
    }
    if (body.water_min !== undefined) {
      need(body.water_min === 0 || (Number.isInteger(body.water_min) && body.water_min >= 10 && body.water_min <= 60), 'water_min must be 10-60 minutes, or 0 for no reminders');
      this.shift.waterMin = d.waterMin = body.water_min;
    }
    if (body.still_min !== undefined) {
      need(body.still_min === 0 || (Number.isInteger(body.still_min) && body.still_min >= 2 && body.still_min <= 30), 'still_min must be 2-30 minutes, or 0 for never');
      this.shift.stillMin = d.stillMin = body.still_min;
    }
    if (body.push !== undefined) {
      const address = text(body.push, '', 200), push = address && new Push(address, this.clock);
      need(!address || this.keep, 'the demo sends nothing to phones');
      need(!push?.wrong, push?.wrong);
      d.push = address;
      this.push = push || null;
      this.push?.begin(this.shift);
      this.shift.problems.delete('push');
    }
    if (body.workmates !== undefined) {
      need(typeof body.workmates === 'boolean', 'workmates must be true or false');
      this.shift.workmates = d.workmates = body.workmates;
    }
    if (body.notice === '') d.notice = '';
    if (body.phones !== undefined) {
      need(typeof body.phones === 'boolean', 'phones must be true or false');
      need(this.network, 'phones cannot be connected on this server');
      try {
        await this.network.set(body.phones);
      } catch (e) {
        need(false, `phones cannot connect: ${e.code === 'EADDRINUSE' ? `port ${this.network.port} is used by another program` : e.message}`);
      }
      d.phones = body.phones;
    }
    this.save();
    this.prune();
  }

  // A second copy on another disk. What there is now goes there first; the older shifts follow while the work goes on.
  copyTo(dir) {
    need(this.keep, 'the demo keeps nothing');
    need(this.chosen, 'the folder for the second copy is fixed by whoever installed Heat Watch');
    if (dir) {
      need(path.isAbsolute(dir), 'give the whole path, such as D:\\Heat Watch copy');
      const inside = path.relative(this.dir, dir);
      need(inside.startsWith('..') || path.isAbsolute(inside), 'choose a folder outside the one Heat Watch already uses');
      try {
        fs.mkdirSync(dir, { recursive: true });
        const there = fs.readdirSync(dir), file = path.join(dir, 'site.json');
        const ours = there.includes('site.json') && secure.loadFile(file, this.passphrase).id === this.data.id;
        need(ours || !there.length, 'that folder is not empty. Choose a new one, so that nothing is overwritten');
        secure.saveFile(file, this.data, this.passphrase);
      } catch (e) {
        need(false, e instanceof BadRequest ? e.message : `that folder cannot be used (${e.code || e.message})`);
      }
    }
    this.data.mirror = dir;
    this.mirrorDir = dir || null;
    this.mirror = dir ? path.join(dir, path.basename(this.journal)) : null;
    this.shift.mirrorTo(this.mirror);
    if (dir) this.network?.keep();
    if (dir) this.copying = this.copyOld(dir).catch(e => this.shift.problems.set('mirror', `The older shifts are not all in the second copy (${e.code || e.message}).`));
  }

  async copyOld(dir) {
    for (const file of fs.readdirSync(this.dir).filter(f => ARCHIVED.test(f))) {
      if (this.mirrorDir !== dir) return; // changed again
      if (!fs.existsSync(path.join(dir, file))) await fs.promises.copyFile(path.join(this.dir, file), path.join(dir, file));
    }
  }

  free() {
    try {
      const { bavail, bsize } = fs.statfsSync(this.dir);
      return bavail * bsize;
    } catch { return null; }
  }

  // Every ten minutes: what goes wrong slowly.
  lookAfter() {
    const { problems } = this.shift, free = this.free();
    if (free != null && free < LITTLE) problems.set('disk', `The disk of this computer is almost full: ${Math.round(free / 1e6)} MB left. Make room, or shifts will no longer be saved.`);
    else problems.delete('disk');
    if (problems.has('mirror') && this.mirrorDir && fs.existsSync(this.mirrorDir)) { // the other disk is back
      this.shift.mirrorTo(this.mirror);
      this.copying = this.copyOld(this.mirrorDir).catch(() => {});
      this.save();
    }
    this.network?.refresh();
  }

  async tryPush() {
    need(this.push, 'give an address and save it first');
    try {
      await this.push.send({ title: 'Heat Watch test', message: 'If this shows while your phone is locked, alerts will reach you.', priority: 5 });
    } catch (e) {
      need(false, e.message);
    }
    this.shift.problems.delete('push');
  }

  // One phrase the phones say, in another language; an empty text takes it back to English.
  setPhrase(body) {
    const all = this.data.languages, given = text(body?.language, '', 40);
    need(/^\p{L}[\p{L}\p{M} ()'’-]*$/u.test(given), 'the name of a language is written in letters');
    need(given.toLowerCase() !== 'english', 'English is already there');
    const name = Object.keys(all).find(n => n.toLowerCase() === given.toLowerCase()) ?? given;
    if (body.remove === true) {
      need(Object.hasOwn(all, name), 'no such language');
      delete all[name];
      return this.save();
    }
    const phrase = typeof body.text === 'string' ? body.text.trim() : body.text;
    const wrong = problem(body.key, phrase);
    need(!wrong, wrong);
    need(Object.hasOwn(all, name) || Object.keys(all).length < 12, 'at most 12 languages');
    const words = { ...(Object.hasOwn(all, name) ? all[name] : {}), [body.key]: phrase };
    if (!phrase) delete words[body.key];
    all[name] = words;
    this.save();
  }

  words(name) {
    need(name && Object.hasOwn(this.data.languages, name), 'no such language');
    return this.data.languages[name];
  }

  async endShift(body) {
    const s = this.shift;
    const on = [...s.workers.values()].filter(w => s.active(w)).map(w => w.id);
    need(!on.length, `still on duty: ${on.join(', ')}. Sign everyone off first.`);
    need(s.worked(), 'nobody has worked this shift yet');
    s.end(text(body?.by, CONTROL));
    // Let the backup catch up, but not for ever on a dead disk.
    const settled = async () => { let q; do { q = s.mirrorQueue; await q; } while (q !== s.mirrorQueue); };
    await Promise.race([settled(), new Promise(resolve => setTimeout(resolve, 3000).unref())]);
    if (this.shift !== s) return { id: this.data.history[0]?.id }; // someone else closed it meanwhile
    const id = this.archive(s, { closedBy: text(body?.by, CONTROL), endMinute: s.minute() });
    this.startWith(this.newShift());
    this.prune();
    return { id };
  }

  shifts() { return { shifts: this.data.history, results: this.data.results }; }

  report(id) {
    if (id === 'now') return buildReport(this.shift, { id: 'now', site: this.data.name });
    need(/^\d{13}$/.test(id) && this.data.history.some(h => h.id === id), 'no such shift');
    if (!this.keep) return this.reports.get(id).report;
    try {
      return secure.loadFile(path.join(this.dir, `report-${id}.json`), this.passphrase);
    } catch (e) {
      return need(false, `it cannot be read: ${e.message}`);
    }
  }

  // Every minute of a shift. For a closed one its journal is read again, with the clock set to well after its end.
  readings(id) {
    if (id === 'now') return readings(this.shift);
    this.report(id); // or it says why not
    return this.keep ? readings(this.reopen(id)) : this.reports.get(id).rows;
  }

  reopen(id, only = null) {
    const journal = path.join(this.dir, `shift-${id}.jsonl`);
    need(fs.existsSync(journal), 'the readings of that shift are no longer there');
    const sealed = secure.headerOf(fs.readFileSync(journal, 'utf8').split('\n', 1)[0]);
    const shift = new Shift({ journal, key: sealed ? this.passphrase : null, now: () => Number(id) + 86400000, only });
    shift.advance(shift.lastEvent + 1);
    return shift;
  }

  // Every minute of one person's shift, judged as it was then, for the charts a nurse or doctor sees.
  minutes(id, person) {
    if (id === 'now') return this.shift.history(person);
    this.report(id);
    return { frames: (this.keep ? this.reopen(id, person).workers.get(person)?.frames : this.reports.get(id).frames[person]) ?? [] };
  }

  // Sent with every dashboard refresh.
  public() {
    const { name, emergency, zones, notice, workmates, work, stillMin } = this.data;
    return { name, emergency, zones, notice, workmates, work, stillMin, crew: Object.keys(this.data.workers).length, demo: !this.keep, version: this.about.version,
      // So that any screen, not only Set up, can offer the languages this site has added.
      languages: Object.keys(this.data.languages) };
  }

  setup(user) {
    const d = this.data;
    const phones = new Map(d.accounts.filter(a => a.role === 'device').map(a => [a.workers[0], { pairedAt: a.created, consentAt: a.consentAt ?? null, until: a.once ? a.expires : null }]));
    return {
      ...this.public(), admin: user.role === 'admin', retainDays: d.retainDays, privacy: d.privacy, shiftHours: d.shiftHours, waterMin: d.waterMin,
      push: user.role === 'admin' ? d.push : Boolean(d.push), usedDays: heat.USED_DAYS, network: this.network?.status() ?? null,
      languages: Object.entries(d.languages).map(([name, words]) => ({ name, done: Object.keys(words).filter(k => Object.hasOwn(WORDS, k)).length })),
      workers: Object.values(d.workers).map(w => ({ ...w, used: heat.usedTo(w), phone: phones.get(w.worker_id) ?? null })),
      host: d.host, computer: user.role === 'admin' && this.keep ? { ...this.about, dir: this.dir, free: this.free(), mirror: this.mirrorDir ?? '', fixed: !this.chosen } : null,
      people: user.role === 'admin' ? d.accounts.filter(a => a.role !== 'device').map(({ id, name, role, expires }) => ({ id, name, role, expires })) : [],
    };
  }
}

module.exports = { Site };
