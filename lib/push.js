// Alerts on a locked phone. A web page cannot wake one without a certificate the whole world trusts, so this goes
// through ntfy: an app that shows whatever is sent to an address, on ntfy.sh or on a server of the site's own
// (docs.ntfy.sh/publish). Off until an administrator gives an address. What leaves the site: worker number, zone and
// level, never a name or a reading. The end of the address works like a password.
'use strict';
const { isIPv4 } = require('node:net');
const { RANK, areas, areaText } = require('../src/alerts.js');

const REMIND_MIN = { critical: 2, high: 5 }; // still not answered after this long: said again
const TIMES = 3; // how often one alert is sent at most
const GAP_MS = 5000; // between messages, so that several alerts at once become one
const RETRY_MS = 15000;
// A server on the site's own network.
const isNear = host => host === 'localhost' || (isIPv4(host) && /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(host));

// Takes https://ntfy.sh/some-long-name apart, or tells what is wrong with it.
function parse(address) {
  let url;
  try { url = new URL(address); } catch { return { wrong: 'that is not a web address' }; }
  const near = isNear(url.hostname), topic = url.pathname.slice(1);
  if (url.protocol !== 'https:' && !(near && url.protocol === 'http:')) return { wrong: 'the address must begin with https://' };
  if (url.username || url.search || url.hash || !/^[\w-]{1,64}$/.test(topic)) return { wrong: 'the address must end in / and a name of letters and digits' };
  if (!near && topic.length < 16) return { wrong: 'whoever guesses the name at the end can read the alerts: make it 16 characters or longer' };
  return { server: url.origin, topic };
}

class Push {
  constructor(address, clock = Date.now) {
    Object.assign(this, parse(address), { clock, busy: false, waitUntil: 0 });
  }

  // For a shift that is starting or carried on. Alerts it already has count as sent, so only reminders follow.
  begin(shift) {
    const at = m => shift.startMs + (m * 60000) / shift.speed;
    this.sent = new Map(shift.alerts.items.map(a => [a.id, { at: at(a.minute), times: 1 }]));
    this.told = new Set(); // zones whose whole-area warning has been sent
  }

  // Called a few times a second. Everything that is due goes out in one message.
  async watch(shift) {
    const now = this.clock();
    if (this.busy || now < this.waitUntil) return;
    const zone = id => shift.workers.get(id)?.zone ?? '-';
    const due = shift.alerts.items.filter(a => {
      const before = this.sent.get(a.id);
      return a.ackBy == null && a.rank >= RANK.high && !a.practice
        && !(before && (before.times >= TIMES || now - before.at < REMIND_MIN[a.level] * 60000));
    }).sort((a, b) => b.rank - a.rank);
    const bad = areas(shift.people());
    for (const z of this.told) if (!bad.some(b => b.zone === z)) this.told.delete(z);
    const fresh = bad.filter(b => !this.told.has(b.zone));
    if (!due.length && !fresh.length) return;

    const label = a => (a.level === 'critical' ? 'CRITICAL' : 'High');
    const place = a => (zone(a.workerId) === '-' ? '' : `, ${zone(a.workerId)}`);
    const again = a => (this.sent.has(a.id) ? `, not answered for ${shift.minute() - a.minute} min` : '');
    const lines = [...fresh.map(areaText), ...due.map(a => `${a.workerId}${place(a)}: ${label(a)}${a.from == null ? '' : ' while out of contact'}${again(a)}`)];
    try {
      await this.send({
        title: fresh.length ? `WHOLE AREA: ${fresh.map(b => b.zone).join(', ')}` : `${label(due[0])}: ${due[0].workerId}${place(due[0])}${due.length > 1 ? ` and ${due.length - 1} more` : ''}`,
        message: `${lines.slice(0, 20).join('\n')}\nGo to them or answer in Heat Watch.`,
        priority: fresh.length || due[0].level === 'critical' ? 5 : 4, tags: ['rotating_light'],
      });
      for (const a of due) this.sent.set(a.id, { at: now, times: (this.sent.get(a.id)?.times ?? 0) + 1 });
      for (const b of fresh) this.told.add(b.zone);
      this.waitUntil = this.clock() + GAP_MS;
      shift.problems.delete('push');
    } catch (e) {
      this.waitUntil = this.clock() + RETRY_MS;
      shift.problems.set('push', `Alerts are NOT reaching the phones of supervisors (${e.message}). Trying again. The alarm on this screen still works.`);
    }
  }

  async send(message) {
    this.busy = true;
    try {
      const res = await fetch(this.server, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), body: JSON.stringify({ topic: this.topic, ...message }) })
        .catch(e => { throw new Error(e.name === 'TimeoutError' ? 'no reply' : `no connection: ${e.cause?.code ?? e.message}`); });
      if (!res.ok) throw new Error(`${new URL(this.server).host} replied ${res.status}`);
    } finally {
      this.busy = false;
    }
  }
}

module.exports = { Push, parse };
