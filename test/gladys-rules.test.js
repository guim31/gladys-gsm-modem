// -----------------------------------------------------------------------------
// Conformity with the Gladys core, on every device discovered from realistic
// modem states (fake modem of test/helpers): registered at home, roaming with
// a weak signal, without network, in every feature-name language, after SMS
// sent and received and a call.
//
// The table (test/fixtures/gladys-feature-table.json) is extracted from the
// core code: a category/type couple missing there shows as "undefined" or
// without icon in Gladys, a poll frequency outside its list is a 400 on
// discovery, a feature without min/max is a 422 on "Add to Gladys".
// Do not loosen this test to make it pass: fix the integration.
// (Adapted from guim31/gladys-wled.)
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { NUMBER_1, NUMBER_2, baseConfig, createAll, createWorld, settle } from './helpers/world.js';

const table = JSON.parse(
  await readFile(new URL('./fixtures/gladys-feature-table.json', import.meta.url), 'utf8'),
);

const scenarios = [
  { label: 'home network, English names', modem: {}, language: 'en', registered: true },
  {
    label: 'roaming, weak signal, French names',
    modem: { network: 'roaming', rssi: 3 },
    language: 'fr',
    registered: true,
  },
  {
    label: 'searching, German names',
    modem: { network: 'searching', rssi: 99 },
    language: 'de',
    registered: false,
  },
  {
    label: 'LTE only, strong signal, Spanish names',
    modem: { lteOnly: true, rssi: 31 },
    language: 'es',
    registered: true,
  },
];

for (const scenario of scenarios) {
  test(`every discovered device follows the Gladys rules (${scenario.label})`, async () => {
    const w = await createWorld({
      modem: scenario.modem,
      config: baseConfig({ language: scenario.language }),
    });
    try {
      await createAll(w);
      if (scenario.registered) {
        const ack = await w.fake.sceneAction('send_sms', {
          phone_numbers: NUMBER_1,
          message: 'ok',
        });
        assert.equal(ack.success, true);
      }
      await w.receiveSms({ sender: NUMBER_2, text: 'hello' });
      w.modem.ring(NUMBER_2);
      for (let i = 0; i < 20 && w.fake.sceneEvents.length < 2; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await settle();
      await w.hub.refresh({ force: true });

      const devices = w.fake.discoveredDevices;
      assert.equal(devices.length, 1);
      for (const device of devices) {
        const where = device.name;

        // should_poll: true if and only if poll_frequency is provided, in ms.
        if (device.poll_frequency === undefined) {
          assert.notEqual(device.should_poll, true, `${where}: should_poll without poll_frequency`);
        } else {
          assert.equal(device.should_poll, true, `${where}: poll_frequency without should_poll`);
          assert.ok(
            table.poll_frequencies_ms.includes(device.poll_frequency),
            `${where}: poll_frequency ${device.poll_frequency} is not one of ${table.poll_frequencies_ms}`,
          );
        }

        assert.ok(device.features.length > 0, `${where}: no feature`);
        const externalIds = new Set();
        const names = new Set();
        for (const feature of device.features) {
          const at = `${where} / ${feature.name}`;
          const pair = table.pairs[`${feature.category}/${feature.type}`];
          assert.ok(
            pair,
            `${at}: ${feature.category}/${feature.type} is not a couple Gladys knows`,
          );
          assert.ok(
            pair.label_en && pair.label_fr && pair.icon,
            `${at}: couple without label or icon`,
          );

          assert.equal(typeof feature.min, 'number', `${at}: min must be a number`);
          assert.equal(typeof feature.max, 'number', `${at}: max must be a number`);
          assert.ok(
            Number.isFinite(feature.min) && Number.isFinite(feature.max),
            `${at}: finite min/max`,
          );
          assert.ok(feature.min <= feature.max, `${at}: min > max`);
          assert.equal(typeof feature.read_only, 'boolean', `${at}: read_only must be a boolean`);
          assert.equal(
            typeof feature.has_feedback,
            'boolean',
            `${at}: has_feedback must be a boolean`,
          );
          if (feature.unit !== undefined) {
            assert.ok(table.units.includes(feature.unit), `${at}: unknown unit ${feature.unit}`);
          }

          assert.ok(!externalIds.has(feature.external_id), `${at}: duplicate external_id`);
          externalIds.add(feature.external_id);
          assert.ok(!names.has(feature.name), `${at}: duplicate feature name on the device`);
          names.add(feature.name);

          // The value read fits the declared bounds; a text is never empty.
          const value = w.fake.lastState(feature.external_id);
          if (feature.category === 'text') {
            if (scenario.registered) {
              assert.equal(typeof value, 'string', `${at}: no text published`);
              assert.ok(value.length > 0, `${at}: empty text`);
            } else {
              assert.equal(value, undefined, `${at}: a text while not registered`);
            }
            continue;
          }
          if (
            value === undefined &&
            feature.external_id.endsWith(':signal_dbm') &&
            scenario.modem.rssi === 99
          ) {
            continue; // unknown signal: nothing published
          }
          assert.equal(typeof value, 'number', `${at}: no state published`);
          assert.ok(value >= feature.min && value <= feature.max, `${at}: ${value} out of bounds`);
          if (feature.type === 'integer' || feature.type === 'binary') {
            assert.ok(Number.isInteger(value), `${at}: ${value} is not an integer`);
          }
        }
        const counter = (suffix) =>
          w.fake.lastState(device.features.find((f) => f.external_id.endsWith(suffix)).external_id);
        assert.equal(counter(':sms_sent'), scenario.registered ? 1 : 0, `${where}: SMS sent`);
        assert.equal(counter(':sms_received'), 1, `${where}: SMS received`);
        assert.equal(counter(':calls_received'), 1, `${where}: calls`);
      }
    } finally {
      await w.app.stop();
    }
  });
}
