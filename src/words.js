// What the phone says to a worker, the most important first. A site can add languages: someone who speaks one well fills
// in the phrases on the dashboard (Set up). What nobody has filled in stays English, and so do faults while
// pairing or connecting, which a supervisor has to solve.
(function (root) {
  'use strict';
  const LIST = {
    'The warnings': {
      'critical.title': 'STOP. Get help now',
      'critical.text': 'Stop work. Get out of the heat. Stay with someone.',
      'call': 'Call {who}.',
      'high.title': 'Stop and cool down',
      'high.text': 'Leave the heat now and tell your supervisor.',
      'place.title': 'Too hot here',
      'place.text': 'This place is above the limit. Leave it, or follow the site procedure.',
      'time.title': 'Enough heat for today',
      'time.text': 'Go to a cooler place and tell your supervisor.',
      'caution.title': 'Slow down',
      'caution.text': 'Drink water and take your next break early.',
      'nodata.title': 'No heart rate',
      'nodata.text': 'Wet the strap and pull it tight. Nobody can watch over you without it.',
      'normal.title': 'No warning',
      'normal.text': 'Keep to your normal breaks and drink water. If you feel unwell, stop.',
      'starting.title': 'Getting ready',
      'starting.text': 'The first result takes about a minute.',
      'quiet.stopped': 'I have stopped. Silence for 2 minutes',
      'quiet.place': 'Silence for 30 minutes',
      'quiet.nodata': 'Silence for 2 minutes',
    },
    'Feeling unwell': {
      'unwell': 'I feel unwell',
      'unwell.title': 'Telling your supervisor in',
      'unwell.text': 'Stop work now and sit somewhere cool. Stay with someone.',
      'unwell.send': 'Send now',
      'unwell.cancel': 'Cancel, I am fine',
      'unwell.waiting': 'YOUR REPORT IS NOT SENT: there is no signal. Tell the person next to you or use the radio.',
      'unwell.told': 'Your supervisor has been told. Stay with someone.',
      'unwell.seen': '{who} has seen your report.',
    },
    'Are you all right? Asked when someone stops moving, or by the control room': {
      'check.title': 'Are you all right?',
      'check.still': 'This phone has not felt you move for a while.',
      'check.asked': 'The control room wants to know.',
      'check.left': 'Without an answer, help is called in {n} seconds.',
      'check.fine': 'I am fine',
      'check.again': 'Press once more, so that we know it was not a pocket.',
      'check.near': 'They do not answer. Make sure the air is safe before you go in.',
      'check.me': 'It is me, I am fine',
      'check.with': 'I am with them. Stop the noise',
      'check.unsent': 'The control room does NOT know yet: there is no signal. Use the radio.',
      'check.helped': 'The control room knows that someone is with you.',
    },
    'Helping each other': {
      'mate.title': '{who} needs help',
      'mate.place': 'Place: {place}.',
      'mate.safe': 'Go only if you can get there safely.',
      'mate.care': 'Get them out of the heat, cool them with water, and stay until someone takes over.',
      'mate.go': 'I am going',
      'mate.cannot': 'I cannot go',
      'mate.goTitle': 'Go to {who} now',
      'mate.there': 'I am with them now',
      'mate.thereTitle': 'You are with {who}',
      'mate.otherGoing': 'On the way: {who}.',
      'mate.otherThere': 'With them: {who}.',
      'mate.done': 'You are no longer asked to help {who}.',
      'help.asked': 'Your workmates nearby are being asked to help you.',
      'help.going': 'Coming to you: {who}.',
      'help.there': 'With you: {who}.',
    },
    'While working': {
      'drink': 'Time to drink a cup of water, even if you are not thirsty.',
      'drink.next': 'Next cup of water in {min} min.',
      'pace': 'In this heat: work {work} min, then sit and rest {rest} min, every hour.',
      'pace.none': 'It is very hot here. Your supervisor decides how long you work and rest.',
      'cooling': 'Cooling break, {min} min. Wait until your supervisor says you may go back.',
      'cooling.not': 'You have not recovered yet. Keep resting.',
      'days': 'Day {day} in the heat: at most {most} today, {done} so far.',
      'days.start': 'Day {day} in the heat: at most {most} today.',
      'strap': 'No heart rate: check the strap.',
      'alone': 'No signal. This phone is checking you by itself.',
      'alone.later': '{min} min will be sent later.',
      'online': 'Connected',
      'offline': 'NO SIGNAL',
      'battery': '{what}, battery {n}%',
      'battery.phone': 'This phone',
      'battery.low': 'BATTERY LOW: charge it or tell your supervisor',
      'reconnecting': '{sensor} (reconnecting)',
      'beats': 'beats per minute',
      'sensor': 'Add a sensor',
      'open': 'Keep this page open and the phone with you. The screen dims by itself; tap to wake it.',
      'wake': 'Tap to wake',
      'keep': 'Keep this page open: it watches over you. To stop, choose End my shift.',
      'practice': 'PRACTICE: pretend readings, not a real person',
    },
    'Ending the shift': {
      'finish': 'End my shift',
      'finish.title': 'End your shift?',
      'finish.text': 'Do this only when you have left the heat. Nobody is watching over you after that.',
      'finish.no': 'Keep going',
      'finish.unwell': 'Your supervisor has to sign you off, because you feel unwell.',
      'finish.danger': 'Your supervisor has to sign you off, because of your last readings.',
      'finish.offline': 'There is no signal, so your supervisor does not know yet. Keep this page open until it is sent.',
      'off.title': 'Not on duty',
      'off.text': 'Nothing is being sent.',
      'off.done': 'Signed off.',
      'off.by': 'Signed off by {who}.',
      'off.again': 'Go back on duty',
    },
    'Before the first shift: what they agree to': {
      'hello': 'Hello {who}',
      'sends': 'What this phone sends',
      'sends.heart': 'Your heart rate, and skin or core temperature if you wear that sensor.',
      'sends.rest': 'Your resting heart rate, hours of sleep if you give them, and symptoms you report.',
      'sends.moves': 'Whether you are moving, so that it can ask if you are all right and call for help if you do not answer. Nobody '
        + 'sees how much you move.',
      'sends.not': 'Not your location, calls, messages or photos.',
      'sees': 'Who sees it',
      'sees.text': 'Your supervisor and the control room of {site}, during your shift and in the shift report.',
      'sees.site': 'this site',
      'sees.days': 'Reports are deleted after {days} days.',
      'sees.kept': 'Reports are kept until someone deletes them.',
      'sees.medical': 'A nurse or doctor of this site can also look at your earlier shifts.',
      'sees.mates': 'If you may be in danger, the phones of people working in the same place show your name and the place, so that they '
        + 'can help you. They do not see your readings.',
      'sees.push': 'Alerts about you also go to your supervisors through a message service outside this site: your worker number, your '
        + 'place and the level. Never your name or your readings.',
      'can': 'What it can and cannot do',
      'can.warn': 'It warns you and them when you may be overheating.',
      'can.miss': 'It can miss danger.',
      'can.stop': 'If you feel unwell, stop and get help, whatever this phone says.',
      'rights': 'Your rights',
      'rights.choice': 'It is your choice. If you say no, you work under the site\'s usual heat rules. You can stop at any time with End my shift.',
      'rights.ask': 'Ask {who} to see or correct what is kept about you. You can also complain to the Information Regulator (inforegulator.org.za).',
      'rights.who': 'your supervisor',
      'agree': 'I agree',
      'agree.no': 'No, I do not want this',
      'no.title': 'You said no',
      'no.text': 'This phone sends nothing. Tell your supervisor, and work under the site\'s usual heat rules.',
      'no.again': 'Read it again',
    },
    'The strap': {
      'step.agree': 'Agree',
      'step.strap': 'Strap',
      'step.rest': 'Sit still',
      'step.work': 'Work',
      'strap.title': 'Put on your strap',
      'strap.wet': 'Wet the pads on the back of the strap.',
      'strap.tight': 'Wear it tight, on bare skin, just below the chest muscles.',
      'strap.bluetooth': 'Check that Bluetooth is on, then connect.',
      'strap.connect': 'Connect the strap',
      'strap.more': 'Connect another sensor',
      'strap.waiting': '{sensor} is connected. Waiting for a heartbeat: check the fit.',
      'strap.beats': '{sensor}: {beats} beats per minute.',
      'strap.none': 'No sensor was chosen. If yours is not in the list, wear it for a few seconds and try again.',
      'strap.added': '{sensor} is connected.',
      'strap.again': 'You are still on duty. Connect your strap again',
      'strap.practise': 'Practise without a strap',
      'next': 'Next',
    },
    'Sitting still before work': {
      'rest.title': 'Sit still for 3 minutes',
      'rest.text': 'This finds your resting heart rate, which makes the warnings fit you. Do it before you start work.',
      'rest.sleep': 'Hours of sleep in the last 24 hours',
      'rest.before': 'Hours of sleep in the 24 hours before that',
      'rest.awake': 'Hours since you woke up',
      'rest.start': 'Start',
      'rest.now': 'Sit still…',
      'rest.good': 'Your resting heart rate is {beats}',
      'rest.saved': 'Saved. When you start, you hear the alarm once: turn the volume up if it is too quiet.',
      'rest.lost': 'The strap lost your heartbeat',
      'rest.lostText': 'Wet the pads, pull the strap tight and try again.',
      'rest.high': '{beats} is high for someone sitting still',
      'rest.highText': 'Rest a few minutes more and try again. If it stays high, tell your supervisor before you start.',
      'rest.again': 'Try again',
      'rest.done': 'Start my shift',
      'rest.skip': 'Skip this today',
      'tired.title': 'You may be too tired to start',
      'tired.text': 'You have slept too little, or been awake too long. Talk to your supervisor before you start.',
      'tired.start': 'We have talked: start',
      'tired.no': 'Not yet',
      'tired.watch': 'You have slept little. Tell your supervisor, and take extra care today.',
    },
  };
  // What the control room says to a supervisor: the level of each person and what to do about it. The
  // reasons under them are put together from readings and numbers, and stay English, as faults do on a
  // phone. Keys begin with s. so that they cannot clash with a phrase for a worker.
  const SCREEN = {
    'The levels': {
      's.critical': 'Critical',
      's.high': 'High',
      's.nodata': 'No data',
      's.caution': 'Caution',
      's.normal': 'No alert',
      's.off': 'Off duty',
    },
    'What to do: Critical': {
      's.do.critical.1': 'Stop work now and call {who}.',
      's.do.critical.2': 'Move to a cool area and start active cooling. Do not leave the worker alone.',
      's.do.critical.3': 'Confusion, collapse or hot skin means suspected heat stroke: cool immediately.',
    },
    'What to do: nobody answered': {
      's.do.silent.1': 'Send someone to them now. What stopped them may be there still: check the air before anyone goes in.',
      's.do.silent.2': 'Call {who}.',
      's.do.silent.3': 'Keep trying the radio. When someone is with them, answer the alert.',
      's.do.found.1': 'Someone is with them: find out by radio how they are.',
      's.do.found.2': 'Call {who} unless they are clearly well.',
      's.do.found.3': 'Answer the alert when you know.',
    },
    'What to do: the other levels': {
      's.do.high.1': 'Withdraw from the heat for a cooling break now.',
      's.do.high.2': 'Supervisor checks symptoms face to face; offer fluids.',
      's.do.high.3': 'Do not return until reassessed.',
      's.do.nodata.1': 'Contact the worker now by radio or buddy.',
      's.do.nodata.2': 'Check the strap, the phone and the signal.',
      's.do.caution.1': 'Increase rest frequency and prompt hydration.',
      's.do.caution.2': 'Check the ventilation and cooling there.',
      's.do.hotPlace.1': 'This place is abnormally hot: withdraw, or follow the site procedure for working here.',
      's.do.hotPlace.2': 'This worker\'s own readings do not show dangerous strain yet. Keep checking face to face.',
      's.do.normal.1': 'Continue the normal work-rest schedule. This is not a fitness-for-work clearance.',
      's.do.off.1': 'Nothing is being measured. They appear as on duty as soon as their strap sends a heart rate.',
    },
    'On the screen': {
      's.answer': 'Answer',
      's.open': 'Open',
      's.nobody': 'Nobody is on duty',
      's.appear': 'People appear as soon as their strap sends a heart rate.',
      's.noalarm': 'No alarm',
      's.openalerts': 'No one is High or Critical now, but alerts are still open.',
    },
  };

  const WORDS = Object.assign({}, ...Object.values(LIST), ...Object.values(SCREEN));

  // Gaps like {who} are filled in by the phone.
  const say = (words, key, gaps) => (words?.[key] || WORDS[key]).replace(/\{(\w+)\}/g, (gap, name) => gaps?.[name] ?? gap);

  // Why this text cannot be used, or null. Without its {who}, a phrase would not say who needs help.
  function problem(key, text) {
    if (!Object.hasOwn(WORDS, key)) return 'that phrase is not in the list';
    if (typeof text !== 'string' || text.length > 300) return 'a phrase may have at most 300 characters';
    const gaps = s => (s.match(/\{[^}]*\}?/g) ?? []).sort().join(' '), wanted = gaps(WORDS[key]);
    if (!text || gaps(text) === wanted) return null;
    return wanted ? `it must contain ${wanted}, exactly like that` : 'nothing in { } belongs in this phrase';
  }

  // The control room has one language at a time, chosen on this computer, so it keeps it here rather
  // than passing it through every piece of the screen. A phone still says say(theirWords, ...).
  let chosen = null;
  const use = words => { chosen = words || null; };
  const t = (key, gaps) => say(chosen, key, gaps);

  const api = { LIST, SCREEN, WORDS, say, problem, use, t };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HeatWords = api;
})(this);
