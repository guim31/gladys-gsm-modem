// -----------------------------------------------------------------------------
// What the integration writes at the default level (info): the lifecycle and
// one line per send. A normal cycle, an SMS or a call received write nothing;
// a failure that repeats is logged once, and its end once. Never the PIN,
// never a whole number, never the text of an SMS.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FakeModem,
  NUMBER_1,
  NUMBER_2,
  PIN,
  baseConfig,
  createWorld,
  settle,
} from './helpers/world.js';

/** Capture the lines of the SDK logger at a level. */
function captureLogs(t, level = 'info') {
  const previous = process.env.LOG_LEVEL;
  process.env.LOG_LEVEL = level;
  t.after(() => {
    process.env.LOG_LEVEL = previous;
  });
  const lines = [];
  const record =
    (stream) =>
    (...args) =>
      lines.push({
        stream,
        text: args.map((arg) => (arg instanceof Error ? arg.stack : String(arg))).join(' '),
      });
  t.mock.method(console, 'log', record('out'));
  t.mock.method(console, 'error', record('err'));
  return { lines, clear: () => lines.splice(0), texts: () => lines.map((line) => line.text) };
}

async function world(t, options = {}) {
  const w = await createWorld(options);
  t.after(() => w.app.stop());
  return w;
}

function assertNoSecret(text) {
  assert.ok(!text.includes(PIN), 'never the PIN');
  assert.ok(!text.includes('1111'), 'never a wrong PIN');
  for (const number of [NUMBER_1, NUMBER_2, '639980012', '639980034']) {
    assert.ok(!text.includes(number), `never a whole number (${number})`);
  }
  assert.ok(!text.includes('Secret code'), 'never a text');
}

test('a normal cycle, SMS and calls received write nothing at info', async (t) => {
  const logs = captureLogs(t);
  const w = await world(t);
  assert.ok(
    logs
      .texts()
      .some((text) => /Connected to the modem huawei E3372 at 192\.0\.2\.20:2000/.test(text)),
    'the start is logged',
  );
  logs.clear();
  for (let i = 0; i < 3; i += 1) {
    w.modem.rssi = 10 + i;
    await w.receiveSms({ sender: NUMBER_2, text: `Secret code ${i}` });
    w.clock.advance(60_000);
    w.modem.ring(NUMBER_1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await settle();
    await w.hub.refresh({ force: true });
  }
  assert.deepEqual(logs.texts(), []);
  assert.equal(w.fake.sceneEvents.length, 6);
});

test('one line per send, numbers masked, never the text', async (t) => {
  const logs = captureLogs(t);
  const w = await world(t);
  logs.clear();
  await w.fake.sceneAction('send_sms', {
    phone_numbers: `${NUMBER_1}, ${NUMBER_2}`,
    message: 'Secret code 1234',
  });
  assert.equal(logs.lines.length, 1, logs.texts().join('\n'));
  assert.match(
    logs.lines[0].text,
    /\[INFO\].*SMS sent \(scene\) to 2 recipient\(s\) \(••12, ••34\), 1 part\(s\) each/,
  );
  assertNoSecret(logs.texts().join('\n'));
});

test('a bridge that stays down is logged once, and once when it is back', async (t) => {
  const logs = captureLogs(t);
  const w = await world(t);
  logs.clear();
  w.bridge.reachable = false;
  w.bridge.drop();
  await settle();
  for (let i = 0; i < 5; i += 1) {
    await w.hub.refresh({ force: true });
  }
  assert.equal(logs.lines.length, 1, logs.texts().join('\n'));
  assert.equal(logs.lines[0].stream, 'err');
  logs.clear();
  w.bridge.reachable = true;
  await w.hub.refresh({ force: true });
  await w.hub.refresh({ force: true });
  assert.equal(logs.lines.length, 1, logs.texts().join('\n'));
  assert.match(logs.lines[0].text, /The modem answers again/);
});

test('a scene in a loop hits the limit: one warning, the repeats at debug only', async (t) => {
  const logs = captureLogs(t);
  const w = await world(t, { config: baseConfig({ max_sms_per_hour: 1 }) });
  await w.fake.sceneAction('send_sms', { phone_numbers: NUMBER_1, message: 'x' });
  logs.clear();
  for (let i = 0; i < 10; i += 1) {
    await w.fake.sceneAction('send_sms', { phone_numbers: NUMBER_1, message: 'loop' });
  }
  assert.equal(logs.lines.length, 1, logs.texts().join('\n'));
  assert.match(logs.lines[0].text, /\[WARN\].*limit of 1 SMS per hour reached/);
});

test('a refused PIN is logged once; nothing secret even at debug', async (t) => {
  const logs = captureLogs(t, 'debug');
  const w = await world(t, { modem: { pin: PIN }, config: baseConfig({ pin: '1111' }) });
  for (let i = 0; i < 3; i += 1) {
    await w.hub.refresh({ force: true });
  }
  const errors = logs.texts().filter((text) => /PIN refused/.test(text));
  assert.equal(errors.length, 1, logs.texts().join('\n'));
  await w.fake.configUpdated(baseConfig({ pin: PIN }));
  await w.fake.sceneAction('send_sms', { phone_numbers: NUMBER_1, message: 'Secret code 1' });
  await w.receiveSms({ sender: NUMBER_2, text: 'Secret code 2' });
  w.modem.ring(NUMBER_2);
  await new Promise((resolve) => setTimeout(resolve, 10));
  await settle();
  assertNoSecret(logs.texts().join('\n'));
});

test('Gladys refusing the states is logged once', async (t) => {
  const logs = captureLogs(t);
  const w = await world(t);
  logs.clear();
  w.gladys.publishChangedStates = async () => {
    throw new Error('HTTP 500');
  };
  for (let i = 0; i < 4; i += 1) {
    w.modem.rssi = 10 + i;
    await w.hub.refresh({ force: true });
  }
  assert.equal(logs.lines.length, 1, logs.texts().join('\n'));
  assert.match(logs.lines[0].text, /States refused by Gladys/);
});

test('the PIN never appears, even when its command times out', async (t) => {
  const logs = captureLogs(t, 'debug');
  const modem = new FakeModem({ pin: PIN });
  modem.silentPin = true;
  const w = await world(t, { modemInstance: modem, config: baseConfig({ pin: '1111' }) });
  await w.hub.refresh({ force: true });
  const all = logs.texts().join('\n');
  assert.match(all, /AT\+CPIN=\*\*\*/);
  assertNoSecret(all);
});
