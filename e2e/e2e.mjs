// -----------------------------------------------------------------------------
// End-to-end test of the Docker image: run inside the integration image, with
// the sandbox constraints of Gladys (read-only rootfs, no capability, 256 MB),
// against the fake modem of bridge.sh reached over TCP through socat and a
// real pseudo-terminal. The integration code is the image's own (/app/src),
// wired to the SDK's fake Gladys. Usage: e2e/run.sh.
// -----------------------------------------------------------------------------

import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { registerHandlers } from '/app/src/app.js';
import { Store } from '/app/src/store.js';

const BRIDGE = process.env.BRIDGE_HOST || 'gladys-test-gsm-modem-bridge';
const PIN = process.env.FAKE_PIN || '';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One command on the control port of the fake modem. */
function control(command) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: BRIDGE, port: 2001 }, () => socket.write(`${command}\n`));
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (buffer.includes('\n')) {
        socket.end();
        resolve(JSON.parse(buffer));
      }
    });
    socket.on('error', reject);
  });
}

async function waitFor(check, what, ms = 5000) {
  for (let waited = 0; waited < ms; waited += 50) {
    if (check()) {
      return;
    }
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const step = (text) => console.log(`- ${text}`);

process.env.LOG_LEVEL ??= 'warn';
const config = { address: `${BRIDGE}:2000`, language: 'fr', pin: PIN || undefined };

// 1. A wrong PIN first when the SIM asks for one: typed once, then refused.
if (PIN) {
  const gladys = createFakeGladys({ config: { ...config, pin: '0000' } });
  const app = registerHandlers(gladys, { store: new Store(mkdtempSync('/data/e2e-')) });
  await gladys.connect();
  await app.ready;
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(gladys.fake.connectionStatus.message.en, /PIN refused/);
  await app.hub.refresh({ force: true });
  const pins = (await control('commands')).filter((c) => c.startsWith('AT+CPIN='));
  assert.equal(pins.length, 1, 'the wrong PIN was typed once');
  await app.stop();
  // socat (TCP-LISTEN,fork) keeps the old child on the pty for its 0.5 s
  // linger: two readers would share the answers.
  await sleep(1000);
  step('wrong PIN typed once, refused, not retried');
}

const gladys = createFakeGladys({ config });
const app = registerHandlers(gladys, { store: new Store(mkdtempSync('/data/e2e-')) });
await gladys.connect();
await app.ready;
assert.deepEqual(gladys.fake.connectionStatus, { connected: true });
const [device] = gladys.fake.discoveredDevices;
assert.equal(device.name, 'Modem GSM huawei E3372');
step(
  `connected over TCP through socat and a pty: ${device.name}, ${device.features.length} features`,
);
await gladys.fake.deviceCreated(device);

// 2. A long accented SMS to two numbers.
const text = 'Alerte : fuite détectée dans la buanderie, coupez l’eau ! Œuvre ê ç 🎉 '.repeat(3);
const ack = await gladys.fake.sceneAction('send_sms', {
  phone_numbers: '+33639980012, 0639980034',
  message: text,
});
assert.equal(ack.success, true, JSON.stringify(ack.error));
const sent = await control('sent');
assert.equal(sent.length, ack.data.outputs.parts * 2);
for (const number of ['+33639980012', '0639980034']) {
  const parts = sent.filter((part) => part.number === number);
  assert.equal(parts.map((part) => part.text).join(''), text);
}
step(
  `long UCS2 SMS sent: ${ack.data.outputs.parts} parts × 2 recipients, text rebuilt by the modem`,
);

// 3. SMS received, long one from a service.
const long = `Votre colis arrive demain. ${'Suivi example.com/x '.repeat(10)}Fin`;
await control(`sms COLIS ${long}`);
await control('sms +33639980034 Ouvre le portail');
await waitFor(() => gladys.fake.sceneEvents.length >= 2, 'two SMS events');
const messages = gladys.fake.sceneEvents.map((event) => event.data.message).sort();
assert.deepEqual(messages, [long, 'Ouvre le portail'].sort());
step('two SMS received (one in 2 parts, from an alphanumeric sender): events fired');

// 4. A call, then the hang-up action.
await control('call +33639980034');
await waitFor(() => gladys.fake.sceneEvents.some((e) => e.key === 'incoming_call'), 'call event');
const call = gladys.fake.sceneEvents.find((e) => e.key === 'incoming_call');
assert.equal(call.data.caller, '+33639980034');
const hang = await gladys.fake.sceneAction('hang_up', {});
assert.equal(hang.success, true, JSON.stringify(hang.error));
assert.equal((await control('calling')).calling, null);
step('incoming call: event with the number, hung up by the scene action');

// 5. The network goes away.
await control('network none');
await app.hub.refresh({ force: true });
assert.equal(gladys.fake.connectionStatus.connected, true);
assert.match(gladys.fake.connectionStatus.message.en, /not on the mobile network/);
const refused = await gladys.fake.sceneAction('send_sms', {
  phone_numbers: '+33639980012',
  message: 'x',
});
assert.equal(refused.success, false);
assert.match(refused.error.fr, /pas sur le réseau mobile/);
await control('network home');
step('network lost: status says it, sending refused in red');

const featureState = (key) =>
  gladys.fake.lastState(gladys.externalIds('modem', '860000000000001').feature(key));
await app.hub.refresh({ force: true });
assert.equal(featureState('sms_sent'), sent.length);
assert.equal(featureState('sms_received'), 2);
assert.equal(featureState('calls_received'), 1);
assert.equal(featureState('operator'), 'Example Mobile');
step(
  `states: sent ${featureState('sms_sent')}, received 2, calls 1, operator, signal ${featureState('signal_dbm')} dBm`,
);

await app.stop();
console.log(`E2E OK, heap ${Math.round(process.memoryUsage().heapUsed / 1e6)} MB`);
process.exit(0);
