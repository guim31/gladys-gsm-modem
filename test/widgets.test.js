// -----------------------------------------------------------------------------
// The dashboard widget: valid content within the core budget, numbers masked,
// settings that hide the events and the button, the Refresh button.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';
import { WIDGET_KEY } from '../src/hub.js';
import { NUMBER_1, NUMBER_2, createWorld, settle } from './helpers/world.js';

async function world(t, options) {
  const w = await createWorld(options);
  t.after(() => w.app.stop());
  return w;
}

const content = async (w, settings = {}, language = 'en') => {
  const ack = await w.fake.widgetGet(WIDGET_KEY, { settings, language });
  assert.equal(ack.success, true, JSON.stringify(ack.error));
  assert.deepEqual(validateWidgetContent(ack.data.content), []);
  return ack.data.content.components;
};

function budget(components) {
  assert.ok(components.length <= 8);
  assert.ok(components.filter((c) => c.type === 'text').length <= 2);
  assert.ok(components.filter((c) => c.type === 'status').length <= 1);
}

test('a ready modem: signal, SMS this hour, modem and SIM rows, button', async (t) => {
  const w = await world(t);
  await w.fake.sceneAction('send_sms', { phone_numbers: `${NUMBER_1},${NUMBER_2}`, message: 'x' });
  await w.receiveSms({ sender: NUMBER_2, text: 'secret' });
  w.modem.ring(null);
  await new Promise((resolve) => setTimeout(resolve, 10));
  await settle();
  const components = await content(w, {}, 'fr');
  budget(components);
  const [signal, hour, status, button] = components;
  assert.deepEqual([signal.value, signal.unit, signal.label], [-77, 'dBm', 'Signal · 4/5']);
  assert.equal(hour.value, '2/20');
  assert.deepEqual(
    status.items.map((item) => [item.label.replace(/^\d\d:\d\d · /, ''), item.value]),
    [
      ['Modem GSM', 'Example Mobile · Réseau national'],
      ['Carte SIM', 'Prête'],
      ['Appel', 'Numéro masqué'],
      ['SMS reçu', '••34'],
      ['SMS envoyé', '••12 +1'],
    ],
  );
  assert.equal(button.action.key, 'refresh');
  const all = JSON.stringify(components);
  assert.ok(!all.includes('639980') && !all.includes('secret'), 'no number, no text');
});

test('the name given in Gladys is shown', async (t) => {
  const w = await world(t);
  const device = { ...w.fake.discoveredDevices[0], name: 'Modem du garage' };
  await w.fake.deviceCreated(device);
  const [, , status] = await content(w);
  assert.equal(status.items[0].label, 'Modem du garage');
});

test('settings hide the events and the button', async (t) => {
  const w = await world(t);
  const components = await content(w, { show_events: false, show_refresh: false });
  assert.equal(
    components.find((c) => c.type === 'button'),
    undefined,
  );
  assert.equal(components.find((c) => c.type === 'status').items.length, 2);
});

test('a modem down: a caption says why, the signal is unknown', async (t) => {
  const w = await world(t);
  w.bridge.reachable = false;
  w.bridge.drop();
  await settle();
  const components = await content(w);
  budget(components);
  assert.equal(components[0].type, 'text');
  assert.match(components[0].text, /No connection to the serial bridge/);
  assert.equal(components[1].value, '—');
  assert.equal(components.find((c) => c.type === 'status').items[0].value, 'Unreachable');
});

test('the Refresh button reads the modem now', async (t) => {
  const w = await world(t);
  w.modem.rssi = 5;
  const ack = await w.fake.widgetAction(WIDGET_KEY, 'refresh', {});
  assert.equal(ack.success, true, JSON.stringify(ack.error));
  assert.equal(w.hub.status.signal.dbm, -103);
});
