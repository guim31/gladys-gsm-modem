// -----------------------------------------------------------------------------
// The integration against the fake modem: SIM and PIN, network, SMS sent and
// received (long, accented, from a service), calls, the hourly limit, lost
// connections, and what Gladys is told each time.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONNECTION_TEXT } from '../src/texts.js';
import {
  FAKE_IMEI,
  FakeModem,
  NUMBER_1,
  NUMBER_2,
  PIN,
  baseConfig,
  createAll,
  createWorld,
  featureId,
  settle,
} from './helpers/world.js';

async function world(t, options) {
  const w = await createWorld(options);
  t.after(() => w.app.stop());
  return w;
}

const sendSms = (w, fields) => w.fake.sceneAction('send_sms', fields);

/** Wait for the scene events a report started. */
async function events(w, count) {
  for (let i = 0; i < 50 && w.fake.sceneEvents.length < count; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await settle();
  return w.fake.sceneEvents;
}

test('a ready modem: device published once, states, connected', async (t) => {
  const w = await world(t);
  assert.deepEqual(w.fake.connectionStatus, { connected: true });
  assert.equal(w.fake.discoveredDevices.length, 1);
  const device = w.fake.discoveredDevices[0];
  assert.equal(device.external_id, w.gladys.externalIds('modem', FAKE_IMEI).device);
  assert.equal(device.name, 'GSM modem huawei E3372');
  await createAll(w);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'signal_bars')), 4);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'signal_dbm')), -77);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'sim_ready')), 1);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'registered')), 1);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'operator')), 'Example Mobile');
  // The modem was set up for PDU mode, stored SMS announced, caller id.
  for (const command of ['ATE0', 'AT+CMEE=1', 'AT+CMGF=0', 'AT+CNMI=2,1,0,0,0', 'AT+CLIP=1']) {
    assert.ok(w.modem.commands.includes(command), command);
  }
  assert.deepEqual(w.fake.transports.at(-1), {
    device_external_id: device.external_id,
    transport: 'local',
  });
});

test('no address, a bad address or a bad PIN: said, nothing tried', async (t) => {
  for (const [config, message] of [
    [{}, CONNECTION_TEXT.missingAddress],
    [{ address: '192.168.1.20' }, CONNECTION_TEXT.invalidAddress],
    [baseConfig({ pin: '12' }), CONNECTION_TEXT.invalidPin],
  ]) {
    const w = await world(t, { config });
    assert.deepEqual(w.fake.connectionStatus, { connected: false, message });
    assert.equal(w.bridge.connections, 0);
    const ack = await sendSms(w, { phone_numbers: NUMBER_1, message: 'x' });
    assert.equal(ack.success, false);
  }
});

test('a bridge that refuses the connection, a modem that never answers', async (t) => {
  const down = await createWorld({ connect: false });
  t.after(() => down.app.stop());
  down.bridge.reachable = false;
  await down.gladys.connect();
  await down.app.ready;
  assert.deepEqual(down.fake.connectionStatus, {
    connected: false,
    message: CONNECTION_TEXT.unreachable,
  });
  down.bridge.reachable = true;
  await down.hub.refresh({ force: true });
  assert.deepEqual(down.fake.connectionStatus, { connected: true });

  const mute = await world(t, { modem: { mute: true } });
  assert.deepEqual(mute.fake.connectionStatus, {
    connected: false,
    message: CONNECTION_TEXT.noAnswer,
  });
  assert.equal(mute.fake.discoveredDevices.length, 0, 'nothing to discover');
});

test('no SIM card: said, and the SMS commands are not sent', async (t) => {
  const w = await world(t, { modem: { sim: false } });
  assert.deepEqual(w.fake.connectionStatus, {
    connected: false,
    message: CONNECTION_TEXT.simMissing,
  });
  assert.ok(!w.modem.commands.includes('AT+CMGF=0'));
  await createAll(w);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'sim_ready')), 0);
  const ack = await sendSms(w, { phone_numbers: NUMBER_1, message: 'x' });
  assert.equal(ack.success, false);
  assert.equal(ack.error.fr, CONNECTION_TEXT.simMissing.fr);
});

test('a SIM asking its PIN without one configured: said, no PIN typed', async (t) => {
  const w = await world(t, { modem: { pin: PIN } });
  assert.deepEqual(w.fake.connectionStatus, {
    connected: false,
    message: CONNECTION_TEXT.pinRequired,
  });
  assert.ok(!w.modem.commands.some((command) => command.startsWith('AT+CPIN=')));
});

test('the right PIN unlocks the SIM, once', async (t) => {
  const w = await world(t, { modem: { pin: PIN }, config: baseConfig({ pin: PIN }) });
  assert.deepEqual(w.fake.connectionStatus, { connected: true });
  await w.hub.refresh({ force: true });
  assert.equal(w.modem.commands.filter((command) => command.startsWith('AT+CPIN=')).length, 1);
  const ack = await sendSms(w, { phone_numbers: NUMBER_1, message: 'ok' });
  assert.equal(ack.success, true);
});

test('a wrong PIN is typed once, never again, even after a restart', async (t) => {
  const modem = new FakeModem({ pin: PIN });
  const w = await createWorld({ modemInstance: modem, config: baseConfig({ pin: '1111' }) });
  assert.deepEqual(w.fake.connectionStatus, {
    connected: false,
    message: CONNECTION_TEXT.pinRefused,
  });
  for (let i = 0; i < 3; i += 1) {
    await w.hub.refresh({ force: true });
  }
  assert.equal(modem.pinAttempts, 2, 'one attempt used');
  await w.app.stop();

  // Restarted with the same wrong PIN: still not typed.
  const again = await createWorld({
    modemInstance: modem,
    config: baseConfig({ pin: '1111' }),
    dataDir: w.dataDir,
  });
  t.after(() => again.app.stop());
  assert.equal(modem.pinAttempts, 2);
  assert.deepEqual(again.fake.connectionStatus.message, CONNECTION_TEXT.pinRefused);

  // Corrected PIN: typed, accepted.
  await again.fake.configUpdated(baseConfig({ pin: PIN }));
  assert.deepEqual(again.fake.connectionStatus, { connected: true });
  assert.equal(modem.pinAttempts, 3);
});

test('a SIM locked behind its PUK: said, no PIN typed', async (t) => {
  const modem = new FakeModem({ pin: PIN });
  modem.pinAttempts = 0;
  const w = await world(t, { modemInstance: modem, config: baseConfig({ pin: PIN }) });
  assert.deepEqual(w.fake.connectionStatus, {
    connected: false,
    message: CONNECTION_TEXT.pukRequired,
  });
  assert.ok(!modem.commands.some((command) => command.startsWith('AT+CPIN=')));
});

test('no network: connected with a warning, sending refused before the modem tries', async (t) => {
  const w = await world(t, { modem: { network: 'searching', rssi: 99 } });
  assert.deepEqual(w.fake.connectionStatus, {
    connected: true,
    message: CONNECTION_TEXT.noNetwork,
  });
  await createAll(w);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'registered')), 0);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'signal_bars')), 0);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'signal_dbm')), undefined, 'unknown');
  assert.equal(w.fake.lastState(featureId(w.gladys, 'operator')), undefined, 'never empty');
  const ack = await sendSms(w, { phone_numbers: NUMBER_1, message: 'x' });
  assert.equal(ack.success, false);
  assert.equal(ack.error.fr, CONNECTION_TEXT.noNetwork.fr);
  assert.ok(!w.modem.commands.some((command) => command.startsWith('AT+CMGS')));

  // The network comes back.
  w.modem.network = 'roaming';
  w.modem.rssi = 10;
  await w.hub.refresh({ force: true });
  assert.deepEqual(w.fake.connectionStatus, { connected: true });
  assert.equal(w.fake.lastState(featureId(w.gladys, 'registered')), 1);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'signal_dbm')), -93);
});

test('a 4G modem registered on LTE only counts as registered', async (t) => {
  const w = await world(t, { modem: { lteOnly: true } });
  assert.deepEqual(w.fake.connectionStatus, { connected: true });
  assert.equal(w.hub.status.operator, 'Example Mobile');
});

test('a modem refusing CNMI mode 2 gets mode 1', async (t) => {
  const w = await world(t, { modem: { refuseCnmi2: true } });
  assert.ok(w.modem.commands.includes('AT+CNMI=1,1,0,0,0'));
  await w.receiveSms({ text: 'still announced' });
  assert.equal((await events(w, 1))[0].data.message, 'still announced');
});

test('a long accented SMS to two numbers: parts, counters, limit', async (t) => {
  const w = await world(t);
  await createAll(w);
  const text = 'Fuite détectée dans la buanderie, coupez l’eau ! '.repeat(3);
  const ack = await sendSms(w, { phone_numbers: `${NUMBER_1}, ${NUMBER_2}`, message: text });
  assert.equal(ack.success, true, JSON.stringify(ack.error));
  assert.deepEqual(ack.data.outputs, { recipients: 2, parts: 3 });
  const sent = w.modem.sentMessages();
  assert.equal(sent.length, 6);
  for (const number of [NUMBER_1, NUMBER_2]) {
    const parts = sent.filter((message) => message.number === number);
    assert.equal(parts.map((part) => part.text).join(''), text);
    assert.ok(parts.every((part) => part.encoding === 'ucs2'));
  }
  // Each recipient has its own concatenation reference.
  assert.notEqual(sent[0].concatenation.reference, sent[3].concatenation.reference);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'sms_sent')), 6);
  assert.deepEqual(w.hub.usage(), { used: 6, limit: 20 });
});

test('a national number and a short code go out as typed', async (t) => {
  const w = await world(t);
  const ack = await sendSms(w, { phone_numbers: '06 39 98 00 12; 36179', message: 'x' });
  assert.equal(ack.success, true);
  assert.deepEqual(
    w.modem.sentMessages().map((message) => message.number),
    ['0639980012', '36179'],
  );
});

test('refused sends: the reason in four languages, nothing sent', async (t) => {
  const w = await world(t, { config: baseConfig({ max_sms_per_hour: 3 }) });
  const cases = [
    [{ phone_numbers: '', message: 'x' }, /No recipient/],
    [{ phone_numbers: 'AMELI', message: 'x' }, /Not a phone number: AMELI/],
    [{ phone_numbers: NUMBER_1, message: '   ' }, /empty/],
    [{ phone_numbers: NUMBER_1, message: 'ê'.repeat(700) }, /10 SMS at most/],
    [
      {
        phone_numbers: Array.from({ length: 11 }, (_, i) => `+336399800${10 + i}`).join(','),
        message: 'x',
      },
      /Too many recipients/,
    ],
    [{ phone_numbers: NUMBER_1, message: 'a'.repeat(500) }, /Limit of 3 SMS per hour reached/],
  ];
  for (const [fields, pattern] of cases) {
    const ack = await sendSms(w, fields);
    assert.equal(ack.success, false, JSON.stringify(fields));
    assert.match(ack.error.en, pattern);
    assert.deepEqual(Object.keys(ack.error), ['en', 'fr', 'de', 'es']);
  }
  assert.equal(w.modem.sent.length, 0);
  // Three fit, the fourth waits for the window.
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await sendSms(w, { phone_numbers: NUMBER_1, message: `${i}` })).success, true);
  }
  const fourth = await sendSms(w, { phone_numbers: NUMBER_1, message: 'x' });
  assert.match(fourth.error.fr, /prochain envoi possible à 09:00/);
  w.clock.advance(60 * 60_000 + 1);
  assert.equal((await sendSms(w, { phone_numbers: NUMBER_1, message: 'x' })).success, true);
});

test('the network refuses an SMS: an error with its CMS code', async (t) => {
  const w = await world(t);
  w.modem.network = 'none'; // after the last reading: the hub still thinks it is registered
  const ack = await sendSms(w, { phone_numbers: NUMBER_1, message: 'x' });
  assert.equal(ack.success, false);
  assert.match(ack.error.en, /CMS 331/);
  assert.equal(w.hub.saved.counters.sent, 0);
});

test('a received SMS fires the trigger, is deleted from the SIM, counts', async (t) => {
  const w = await world(t);
  await createAll(w);
  await w.receiveSms({
    sender: NUMBER_2,
    text: 'Ouvre le portail',
    at: Date.UTC(2026, 9, 12, 7, 59),
  });
  const [event] = await events(w, 1);
  assert.deepEqual(event, {
    key: 'sms_received',
    data: {
      sender: NUMBER_2,
      message: 'Ouvre le portail',
      received_at: '2026-10-12T07:59:00.000Z',
    },
  });
  assert.equal(w.modem.storage.size, 0, 'deleted from the SIM');
  assert.equal(w.fake.lastState(featureId(w.gladys, 'sms_received')), 1);
});

test('a long received SMS is joined before its event; an alphanumeric sender', async (t) => {
  const w = await world(t);
  const text = `Votre colis arrive demain entre 8 h et 12 h. ${'Suivi : https://example.com/x '.repeat(8)}Ça marche ?`;
  await w.receiveSms({ sender: 'COLIS', text });
  const received = await events(w, 1);
  assert.equal(received.length, 1);
  assert.equal(received[0].data.sender, 'COLIS');
  assert.equal(received[0].data.message, text);
});

test('the parts of a long SMS arriving apart; a missing part after the wait', async (t) => {
  const w = await world(t);
  const { encodeSubmit } = await import('../src/modem/pdu.js');
  const { deliverPdus } = await import('./helpers/fakeModem.js');
  const parts = deliverPdus({
    submits: encodeSubmit({ number: '+1', text: 'x'.repeat(400), reference: 77 }),
    sender: NUMBER_2,
    at: w.clock.now(),
  });
  assert.equal(parts.length, 3);
  w.modem.storeDeliver([parts[0]]);
  w.modem.storeDeliver([parts[2]]);
  await settle();
  await w.hub.refresh({ force: true });
  assert.equal(w.fake.sceneEvents.length, 0, 'waiting for part 2');
  w.clock.advance(11 * 60_000);
  await w.hub.refresh({ force: true });
  assert.equal(w.fake.sceneEvents.length, 1);
  assert.equal(w.fake.sceneEvents[0].data.message, `${'x'.repeat(153)}…${'x'.repeat(94)}`);
});

test('SMS stored while nobody listened are caught up at the next cycle', async (t) => {
  const w = await world(t);
  w.modem.cnmi = null; // no announcement
  await w.receiveSms({ text: 'one' });
  await w.receiveSms({ text: 'two' });
  assert.equal(w.fake.sceneEvents.length, 0);
  await w.hub.refresh({ force: true });
  assert.deepEqual(
    w.fake.sceneEvents.map((event) => event.data.message),
    ['one', 'two'],
  );
});

test('an unreadable stored message is deleted, the others delivered', async (t) => {
  const w = await world(t);
  w.modem.storeDeliver(['0006']); // a status report
  await w.receiveSms({ text: 'readable' });
  const received = await events(w, 1);
  assert.deepEqual(
    received.map((event) => event.data.message),
    ['readable'],
  );
  assert.equal(w.modem.storage.size, 0);
});

test('an incoming call fires once with the number; the hang-up action', async (t) => {
  const w = await world(t);
  await createAll(w);
  w.modem.ring(NUMBER_2);
  await settle();
  w.modem.ring(NUMBER_2); // the second ring of the same call
  await settle();
  const received = await events(w, 1);
  assert.equal(received.length, 1);
  assert.equal(received[0].key, 'incoming_call');
  assert.equal(received[0].data.caller, NUMBER_2);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'calls_received')), 1);
  assert.ok(!w.modem.commands.includes('ATH'), 'not hung up by default');

  const ack = await w.fake.sceneAction('hang_up', {});
  assert.equal(ack.success, true, JSON.stringify(ack.error));
  assert.ok(w.modem.commands.includes('ATH'));
  const again = await w.fake.sceneAction('hang_up', {});
  assert.equal(again.success, false);
  assert.match(again.error.fr, /Aucun appel entrant/);

  // A new call after the gap is a second call.
  w.clock.advance(60_000);
  w.modem.ring(NUMBER_1);
  assert.equal((await events(w, 2)).length, 2);
});

test('a hidden number, a modem without caller id: the call still fires', async (t) => {
  const w = await world(t);
  w.modem.ring(null);
  await settle();
  const [hidden] = await events(w, 1);
  assert.equal(hidden.data.caller, '');

  w.modem.clip = false; // RING only
  w.clock.advance(60_000);
  w.modem.ring(NUMBER_1);
  const received = await events(w, 2);
  assert.equal(received[1].data.caller, '');
});

test('reject calls: hung up right after the trigger', async (t) => {
  const w = await world(t, { config: baseConfig({ reject_calls: true }) });
  w.modem.ring(NUMBER_2);
  await events(w, 1);
  await settle();
  assert.ok(w.modem.commands.includes('ATH'));
  assert.equal(w.modem.calling, null);
});

test('the bridge drops the connection: said, and reconnected at the next cycle', async (t) => {
  const w = await world(t);
  await createAll(w);
  w.bridge.drop();
  await settle();
  assert.deepEqual(w.fake.connectionStatus, {
    connected: false,
    message: CONNECTION_TEXT.unreachable,
  });
  assert.equal(w.fake.transports.at(-1).transport, 'unreachable');
  await w.hub.refresh({ force: true });
  assert.equal(w.bridge.connections, 2);
  assert.deepEqual(w.fake.connectionStatus, { connected: true });
  assert.equal(w.fake.transports.at(-1).transport, 'local');
  // A send while disconnected connects first.
  w.bridge.drop();
  await settle();
  const ack = await sendSms(w, { phone_numbers: NUMBER_1, message: 'after the drop' });
  assert.equal(ack.success, true, JSON.stringify(ack.error));
});

test('a device added in Gladys gets every state again', async (t) => {
  const w = await world(t);
  await sendSms(w, { phone_numbers: NUMBER_1, message: 'before' });
  const device = w.fake.discoveredDevices[0];
  await w.fake.deviceCreated(device);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'sms_sent')), 1);
  assert.equal(w.fake.lastState(featureId(w.gladys, 'operator')), 'Example Mobile');
});

test('the counters and the last events survive a restart', async (t) => {
  const w = await createWorld();
  await sendSms(w, { phone_numbers: NUMBER_1, message: 'x' });
  await w.receiveSms({ text: 'y' });
  await w.app.stop();
  const again = await world(t, { dataDir: w.dataDir });
  assert.deepEqual(again.hub.saved.counters, { sent: 1, received: 1, calls: 0 });
  assert.deepEqual(
    again.hub.saved.recent.map((event) => event.kind),
    ['received', 'sent'],
  );
  assert.deepEqual(again.hub.usage(), { used: 1, limit: 20 });
  // Never a number nor a text in /data.
  const { readFileSync } = await import('node:fs');
  const saved = readFileSync(`${w.dataDir}/gsm-modem-state.json`, 'utf8');
  assert.ok(!saved.includes('639980012') && !saved.includes('639980034'));
});

test('a new language renames the device; the address change reconnects', async (t) => {
  const w = await world(t);
  await w.fake.configUpdated(baseConfig({ language: 'fr' }));
  assert.equal(w.fake.discoveredDevices[0].name, 'Modem GSM huawei E3372');
  assert.equal(w.fake.discoveredDevices[0].features[0].name, 'Signal (barres)');
  assert.equal(w.bridge.connections, 1, 'same modem: same connection');
  await w.fake.configUpdated(baseConfig({ address: '192.0.2.21:2001' }));
  assert.equal(w.bridge.connections, 2);
  assert.deepEqual(w.bridge.address, { host: '192.0.2.21', port: 2001 });
});

// --- Faults found in review ------------------------------------------------------

test('a wrong PIN refused in words, or never answered: typed once only', async (t) => {
  for (const fault of ['verboseErrors', 'silentPin']) {
    const modem = new FakeModem({ pin: PIN });
    modem[fault] = true;
    const w = await world(t, { modemInstance: modem, config: baseConfig({ pin: '1111' }) });
    for (let i = 0; i < 4; i += 1) {
      await w.hub.refresh({ force: true });
    }
    assert.equal(modem.pinAttempts, 2, `${fault}: one attempt used`);
    assert.deepEqual(w.fake.connectionStatus.message, CONNECTION_TEXT.pinRefused, fault);
    assert.ok(!JSON.stringify(w.hub.saved).includes('1111'), 'never the PIN in /data');
  }
});

test('a right PIN whose answer was lost: the SIM is ready all the same', async (t) => {
  const modem = new FakeModem({ pin: PIN });
  modem.silentPin = true;
  const w = await world(t, { modemInstance: modem, config: baseConfig({ pin: PIN }) });
  await w.hub.refresh({ force: true });
  assert.deepEqual(w.fake.connectionStatus, { connected: true });
  assert.deepEqual(w.hub.saved.triedPins, [], 'confirmed by the SIM: forgotten');
});

test('the PIN removed then typed again may be tried again', async (t) => {
  const modem = new FakeModem({ pin: PIN });
  const w = await world(t, { modemInstance: modem, config: baseConfig({ pin: '1111' }) });
  await w.fake.configUpdated(baseConfig({ pin: '2222' }));
  await w.fake.configUpdated(baseConfig({ pin: '1111' }));
  assert.equal(modem.pinAttempts, 1, 'A, B, then A not typed again');
  await w.fake.configUpdated(baseConfig({}));
  await w.fake.configUpdated(baseConfig({ pin: PIN }));
  assert.deepEqual(w.fake.connectionStatus, { connected: true });
});

test('concurrent sends cannot pass the hourly limit together', async (t) => {
  const w = await world(t, { config: baseConfig({ max_sms_per_hour: 2 }) });
  const acks = await Promise.all(
    Array.from({ length: 6 }, (_, i) => sendSms(w, { phone_numbers: NUMBER_1, message: `${i}` })),
  );
  assert.equal(acks.filter((ack) => ack.success).length, 2);
  assert.equal(w.modem.sent.length, 2);
});

test('more than 20 SMS in one action is refused', async (t) => {
  const w = await world(t);
  const ack = await sendSms(w, {
    phone_numbers: `${NUMBER_1}, ${NUMBER_2}, +33639980056`,
    message: 'ê'.repeat(500),
  });
  assert.equal(ack.success, false);
  assert.match(ack.error.en, /20 at most/);
});

test('an AT+CMGS without answer: counted, and the link opened again in step', async (t) => {
  const w = await world(t);
  w.modem.silentSend = true;
  const ack = await sendSms(w, { phone_numbers: NUMBER_1, message: 'x' });
  assert.equal(ack.success, false);
  assert.deepEqual(w.hub.usage(), { used: 1, limit: 20 }, 'maybe sent: counted');
  w.modem.silentSend = false;
  w.modem.rssi = 5;
  await w.hub.refresh({ force: true });
  assert.equal(w.bridge.connections, 2);
  assert.equal(w.hub.status.signal.dbm, -103, 'answers in step again');
});

test('a refused delete neither drops the link nor fires the SMS twice', async (t) => {
  const w = await world(t);
  w.modem.refuseDelete = true;
  await w.receiveSms({ text: 'once' });
  for (let i = 0; i < 3; i += 1) {
    await w.hub.refresh({ force: true });
  }
  assert.equal(w.fake.sceneEvents.length, 1);
  assert.equal(w.hub.link, true);
  assert.equal(w.bridge.connections, 1);
});

test('SMS already read on the SIM are deleted without firing', async (t) => {
  const modem = new FakeModem();
  const { encodeSubmit } = await import('../src/modem/pdu.js');
  const { deliverPdus } = await import('./helpers/fakeModem.js');
  const old = deliverPdus({
    submits: encodeSubmit({ number: '+1', text: 'heating on' }),
    sender: NUMBER_2,
    at: 0,
  });
  modem.storeDeliver(old, 1);
  const w = await world(t, { modemInstance: modem });
  assert.equal(w.fake.sceneEvents.length, 0);
  assert.equal(modem.storage.size, 0);
});

test('concurrent forced refreshes share one cycle and one connection', async (t) => {
  const w = await world(t);
  w.bridge.drop();
  await settle();
  await Promise.all([1, 2, 3].map(() => w.hub.refresh({ force: true })));
  assert.equal(w.bridge.connections, 2);
  assert.equal(w.hub.link, true);
  assert.ok(w.hub.channel);
});

test('a modem that restarts is set up again', async (t) => {
  const w = await world(t, { timers: false });
  const cnmi = () => w.modem.commands.filter((c) => c.startsWith('AT+CNMI')).length;
  assert.equal(cnmi(), 1);
  w.modem.reboot();
  await settle();
  await w.hub.refresh({ force: true });
  assert.equal(cnmi(), 2);
  assert.equal(w.modem.clip, true);
  await w.receiveSms({ text: 'after the reboot' });
  assert.equal((await events(w, 1))[0].data.message, 'after the reboot');
});

test('the IMEI first read stays the identity when AT+CGSN fails later', async (t) => {
  const w = await world(t);
  const id = w.fake.discoveredDevices[0].external_id;
  w.modem.failImei = true;
  w.bridge.drop();
  await settle();
  await w.hub.refresh({ force: true });
  assert.equal(w.hub.modemId, FAKE_IMEI);
  assert.equal(w.fake.discoveredDevices[0].external_id, id);
});

// --- Second review ----------------------------------------------------------------

test('a link lost during the deletes never loses the SMS listed with it', async (t) => {
  const w = await world(t);
  w.modem.cnmi = null;
  await w.receiveSms({ text: 'one' });
  await w.receiveSms({ text: 'two' });
  await w.receiveSms({ text: 'three' });
  const handle = w.modem.handle.bind(w.modem);
  let deletes = 0;
  w.modem.handle = (command) => {
    if (command.startsWith('AT+CMGD') && deletes++ === 0) {
      return w.bridge.drop();
    }
    return handle(command);
  };
  await w.hub.refresh({ force: true });
  await w.hub.refresh({ force: true });
  assert.deepEqual(
    w.fake.sceneEvents.map((event) => event.data.message),
    ['one', 'two', 'three'],
  );
  assert.equal(w.modem.storage.size, 0, 'deleted at the next read, without firing again');
});

test('SIMCom "SMS Ready" after the PIN is not taken for a restart', async (t) => {
  const modem = new FakeModem({ pin: PIN });
  const handle = modem.handle.bind(modem);
  modem.handle = (command) => {
    const result = handle(command);
    if (command.startsWith('AT+CPIN=')) {
      modem.line('Call Ready');
      modem.line('SMS Ready');
      modem.line('PB DONE');
    }
    return result;
  };
  const w = await world(t, { modemInstance: modem, config: baseConfig({ pin: PIN }) });
  assert.deepEqual(w.fake.connectionStatus, { connected: true });
  assert.equal(w.bridge.connections, 1);
});

test('"Try the PIN again" allows one more attempt', async (t) => {
  const modem = new FakeModem({ pin: PIN });
  modem.silentPin = true;
  modem.pin = '9999'; // the right PIN is not the one configured: refused, silently
  const w = await world(t, { modemInstance: modem, config: baseConfig({ pin: PIN }) });
  await w.hub.refresh({ force: true }); // the lost answer dropped the link once
  assert.deepEqual(w.fake.connectionStatus.message, CONNECTION_TEXT.pinRefused);
  assert.equal(modem.pinAttempts, 2);
  modem.silentPin = false;
  modem.pin = PIN; // say the SIM was unlocked and its PIN set back in a phone
  const ack = await w.fake.action('retry_pin', {});
  assert.equal(ack.success, true, JSON.stringify(ack.error));
  assert.deepEqual(w.fake.connectionStatus, { connected: true });
});

test('a wrong PIN stays untyped across modem restarts that answer a bare ERROR', async (t) => {
  // After a restart, AT+CMEE is lost and AT+CPIN? may answer ERROR while the
  // SIM starts: read as "no SIM", it must not make the PIN typed again.
  const modem = new FakeModem({ pin: PIN });
  const w = await world(t, { modemInstance: modem, config: baseConfig({ pin: '1111' }) });
  assert.equal(modem.pinAttempts, 2);
  for (let i = 0; i < 3; i += 1) {
    modem.sim = false; // AT+CPIN? → ERROR (CMEE 0 after the restart)
    modem.reboot();
    await settle();
    await w.hub.refresh({ force: true });
    modem.sim = true;
    await w.hub.refresh({ force: true });
  }
  assert.equal(modem.pinAttempts, 2, 'never typed again');
  assert.deepEqual(w.fake.connectionStatus.message, CONNECTION_TEXT.pinRefused);
});

test('a PIN is not typed when /data cannot be written', async (t) => {
  const modem = new FakeModem({ pin: PIN });
  const { Store } = await import('../src/store.js');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const file = `${mkdtempSync(`${tmpdir()}/gsm-ro-`)}/not-a-directory`;
  writeFileSync(file, '');
  const store = new Store(`${file}/data`); // ENOTDIR: never writable
  const w = await world(t, { modemInstance: modem, config: baseConfig({ pin: PIN }), store });
  assert.ok(!modem.commands.some((command) => command.startsWith('AT+CPIN=')));
  assert.equal(w.fake.connectionStatus.connected, false);
});

test('the device id first computed at an address stays, IMEI or not', async (t) => {
  const modem = new FakeModem();
  modem.failImei = true;
  const w = await world(t, { modemInstance: modem });
  const id = w.hub.modemId;
  assert.equal(id, '192.0.2.20-2000');
  modem.failImei = false;
  w.bridge.drop();
  await settle();
  await w.hub.refresh({ force: true });
  assert.equal(w.hub.modemId, id);
});
