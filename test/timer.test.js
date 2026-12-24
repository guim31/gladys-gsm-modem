// -----------------------------------------------------------------------------
// The reading timer of the container. Gladys never polls a device published
// with should_poll: false (and never polls the devices created without
// should_poll, GladysAssistant/Gladys#3198): the modem must be read by the
// hub's own timer, with no onPoll at all. A lost connection is retried soon.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  baseConfig,
  createAll,
  createClock,
  createWorld,
  featureId,
  settle,
} from './helpers/world.js';

test('the internal timer reads the modem without any onPoll', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = createClock();
  const w = await createWorld({ clock, timers: true, config: baseConfig({ poll_interval: '30' }) });
  t.after(() => w.app.stop());
  const polled = t.mock.method(w.hub, 'pollDevice');
  await createAll(w);
  assert.equal(w.fake.discoveredDevices[0].should_poll, false, 'Gladys is not asked to poll');
  const reads = () => w.modem.commands.filter((command) => command === 'AT+CSQ').length;
  const before = reads();
  for (const rssi of [20, 10, 4]) {
    w.modem.rssi = rssi;
    clock.advance(30_000);
    t.mock.timers.tick(30_000);
    await settle();
    assert.equal(w.fake.lastState(featureId(w.gladys, 'signal_dbm')), -113 + 2 * rssi);
  }
  assert.equal(reads() - before, 3, 'one reading per interval');
  assert.equal(polled.mock.callCount(), 0, 'no onPoll involved');
});

test('a dropped connection is retried a few seconds later, not at the next cycle', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = await createWorld({ timers: true, config: baseConfig({ poll_interval: '300' }) });
  t.after(() => w.app.stop());
  w.bridge.drop();
  await settle();
  assert.equal(w.fake.connectionStatus.connected, false);
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(w.bridge.connections, 2);
  assert.deepEqual(w.fake.connectionStatus, { connected: true });
});

test('the timer stops with the integration', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = await createWorld({ timers: true });
  await w.app.stop();
  const before = w.modem.commands.length;
  t.mock.timers.tick(10 * 60_000);
  await settle();
  assert.equal(w.modem.commands.length, before);
});
