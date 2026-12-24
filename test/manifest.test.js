// -----------------------------------------------------------------------------
// Consistency checks between `gladys-assistant-integration.json` and the code.
// The manifest is validated by the store indexer, but nothing there can know
// which handlers the code actually registers — these tests keep both in sync.
// (Adapted from guim31/gladys-sms-gateway.)
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ACTIONS } from '../src/actions.js';
import {
  DEFAULT_CONFIG,
  LANGUAGES,
  MAX_SMS_PER_HOUR,
  MIN_SMS_PER_HOUR,
  POLL_INTERVALS,
} from '../src/config.js';
import { TRIGGERS, WIDGET_KEY } from '../src/hub.js';
import { MAX_PARTS } from '../src/modem/pdu.js';
import { MAX_RECIPIENTS } from '../src/phone.js';
import { SCENE_ACTIONS } from '../src/scenes.js';
import { WIDGETS } from '../src/widgets.js';
import { NUMBER_1, NUMBER_2, baseConfig, createWorld, settle } from './helpers/world.js';

const manifest = JSON.parse(
  await readFile(new URL('../gladys-assistant-integration.json', import.meta.url), 'utf8'),
);
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

// Every list of form fields the manifest can declare (same field grammar).
const allFields = [
  ...(manifest.config_schema ?? []),
  ...[
    ...(manifest.actions ?? []),
    ...(manifest.scene_triggers ?? []),
    ...(manifest.scene_actions ?? []),
  ].flatMap((item) => item.fields ?? []),
  ...(manifest.widgets ?? []).flatMap((widget) => widget.settings ?? []),
];

const keysOf = (list) => (list ?? []).map((entry) => entry.key);
const field = (list, key) => list.find((entry) => entry.key === key);

function minGladysVersion() {
  const match = manifest.gladys_version.match(/>=\s*(\d+)\.(\d+)\.(\d+)/);
  assert.ok(match, 'gladys_version must declare a minimum version');
  return match.slice(1).map(Number);
}

function isAtLeast(version, required) {
  for (let i = 0; i < required.length; i += 1) {
    if (version[i] !== required[i]) {
      return version[i] > required[i];
    }
  }
  return true;
}

async function world(t, options) {
  const w = await createWorld(options);
  t.after(() => w.app.stop());
  return w;
}

test('identity: name, image, cover, local only, notifications category', () => {
  assert.equal(manifest.name, 'GSM Modem');
  assert.equal(manifest.type, 'device');
  assert.match(manifest.docker_image, /^ghcr\.io\/guim31\/gladys-gsm-modem:/);
  assert.equal(
    manifest.cover_image,
    'https://raw.githubusercontent.com/guim31/gladys-gsm-modem/main/cover.png',
  );
  assert.deepEqual(manifest.transports, ['local']);
  assert.deepEqual(manifest.categories, ['notifications']);
  // The main container gets neither ports nor devices (container-descriptor
  // contract): the modem is reached through a serial bridge on the network.
  assert.equal(manifest.containers, undefined);
  assert.equal(manifest.webhooks, undefined);
});

test('every manifest action has a handler, and answers in four languages', async (t) => {
  assert.deepEqual(keysOf(manifest.actions).sort(), Object.keys(ACTIONS).sort());
  const w = await world(t, { modem: { pin: '4321' }, config: baseConfig({ pin: '4321' }) });
  for (const action of manifest.actions) {
    const fields = action.key === 'send_test_sms' ? { phone_number: NUMBER_1 } : {};
    const ack = await w.fake.action(action.key, fields);
    assert.equal(ack.success, true, `${action.key}: ${JSON.stringify(ack.error)}`);
    assert.deepEqual(Object.keys(ack.data.message), LANGUAGES, `${action.key}: four languages`);
  }
});

test('a failing action is red: test without modem, test SMS without number', async (t) => {
  const w = await world(t, { modem: { sim: false } });
  const test1 = await w.fake.action('test_connection', {});
  assert.equal(test1.success, false);
  assert.match(test1.error.fr, /Pas de carte SIM/);
  const ok = await world(t);
  const test2 = await ok.fake.action('send_test_sms', {});
  assert.equal(test2.success, false);
  assert.match(test2.error.fr, /Aucun destinataire/);
  assert.equal(ok.modem.sent.length, 0);
});

test('declaring scene triggers, scene actions or widgets requires Gladys >= 5.1.0', () => {
  for (const key of ['scene_triggers', 'scene_actions', 'widgets']) {
    assert.ok(manifest[key], key);
  }
  assert.ok(isAtLeast(minGladysVersion(), [5, 1, 0]));
});

test('no widget button opens a form: Gladys 5.1.0 is enough', async (t) => {
  // Widget action `fields` need Gladys 5.2.0 (GladysAssistant/Gladys#3168).
  const w = await world(t);
  const ack = await w.fake.widgetGet(WIDGET_KEY, { settings: {}, language: 'en' });
  for (const component of ack.data.content.components) {
    assert.equal(component.action?.fields, undefined);
  }
});

test('every scene_actions key has a handler, and returns the declared outputs', async (t) => {
  assert.deepEqual(keysOf(manifest.scene_actions).sort(), Object.keys(SCENE_ACTIONS).sort());
  const w = await world(t);
  const ack = await w.fake.sceneAction('send_sms', {
    phone_numbers: `${NUMBER_1}, ${NUMBER_2}`,
    message: 'Manifest test',
  });
  assert.equal(ack.success, true, JSON.stringify(ack.error));
  const action = field(manifest.scene_actions, 'send_sms');
  assert.deepEqual(Object.keys(ack.data.outputs).sort(), keysOf(action.outputs).sort());
  for (const output of action.outputs) {
    assert.equal(typeof ack.data.outputs[output.key], output.type, output.key);
  }
  assert.equal(field(manifest.scene_actions, 'hang_up').fields, undefined);
});

test('the send action: required recipients and text, limits written as the code has them', () => {
  const action = field(manifest.scene_actions, 'send_sms');
  for (const key of ['phone_numbers', 'message']) {
    assert.equal(field(action.fields, key).required, true);
    assert.equal(field(action.fields, key).type, 'string', 'scene variables allowed');
  }
  assert.match(
    field(action.fields, 'phone_numbers').description.en,
    new RegExp(`${MAX_RECIPIENTS}`),
  );
  const text = field(action.fields, 'message').description.en;
  assert.match(
    text,
    new RegExp(`${MAX_PARTS} SMS: ${MAX_PARTS * 153} characters, ${MAX_PARTS * 67}`),
  );
});

test('the scene triggers are the ones the hub fires, with their filters and variables', async (t) => {
  assert.deepEqual(keysOf(manifest.scene_triggers).sort(), Object.values(TRIGGERS).sort());
  const w = await world(t, { config: baseConfig() });
  await w.receiveSms({ sender: NUMBER_2, text: 'hello' });
  w.modem.ring(NUMBER_1);
  for (let i = 0; i < 20 && w.fake.sceneEvents.length < 2; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await settle();
  const fired = new Map(w.fake.sceneEvents.map((event) => [event.key, event.data]));
  for (const trigger of manifest.scene_triggers) {
    const data = fired.get(trigger.key);
    assert.ok(data, `${trigger.key} was fired`);
    // Filters match keys of `data`, variables read keys of `data`.
    for (const key of [...keysOf(trigger.fields), ...keysOf(trigger.variables)]) {
      assert.ok(key in data, `${trigger.key}: "${key}" is in the event data`);
    }
    for (const key of Object.keys(data)) {
      assert.ok(keysOf(trigger.variables).includes(key), `${trigger.key}: "${key}" is declared`);
    }
    for (const variable of trigger.variables) {
      assert.equal(typeof data[variable.key], variable.type, `${trigger.key}.${variable.key}`);
    }
    // A boolean filter could never say "any" (the core refuses it).
    assert.ok(trigger.fields.every((f) => f.type !== 'boolean'));
  }
});

test('every widgets key has a handler, and its settings are read', async (t) => {
  assert.deepEqual(keysOf(manifest.widgets), [WIDGET_KEY]);
  assert.deepEqual(Object.keys(WIDGETS), [WIDGET_KEY]);
  const settings = manifest.widgets[0].settings;
  assert.deepEqual(keysOf(settings), ['show_events', 'show_refresh']);
  for (const setting of settings) {
    assert.equal(setting.type, 'boolean');
    assert.equal(setting.default, true);
  }
  const w = await world(t);
  const ack = await w.fake.widgetGet(WIDGET_KEY, { settings: {} });
  assert.equal(ack.success, true, ack.error);
});

test('config_schema defaults and options stay consistent with the code', () => {
  for (const entry of manifest.config_schema) {
    if (entry.default !== undefined) {
      assert.equal(DEFAULT_CONFIG[entry.key], entry.default, `DEFAULT_CONFIG.${entry.key}`);
    }
  }
  const options = (key) => field(manifest.config_schema, key).options.map((o) => o.value);
  assert.deepEqual(options('language'), LANGUAGES);
  assert.deepEqual(options('poll_interval'), POLL_INTERVALS);
  const limit = field(manifest.config_schema, 'max_sms_per_hour');
  assert.equal(limit.min, MIN_SMS_PER_HOUR);
  assert.equal(limit.max, MAX_SMS_PER_HOUR);
  assert.deepEqual(
    Object.keys(DEFAULT_CONFIG).sort(),
    manifest.config_schema
      .filter((f) => f.type !== 'section')
      .map((f) => f.key)
      .sort(),
  );
  assert.equal(field(manifest.config_schema, 'pin').type, 'secret');
  assert.equal(DEFAULT_CONFIG.language, 'fr', 'French by default');
});

test('section fields are purely presentational', () => {
  const sections = manifest.config_schema.filter((f) => f.type === 'section');
  assert.ok(sections.length > 0);
  for (const section of sections) {
    assert.equal(section.required, undefined);
    assert.equal(section.default, undefined);
    assert.ok(!(section.key in DEFAULT_CONFIG));
    for (const link of section.links ?? []) {
      assert.match(link.url, /^https:\/\//, 'section links must be https');
    }
  }
});

test('number fields have integer bounds and defaults (the form has no step)', () => {
  for (const entry of allFields.filter((f) => f.type === 'number')) {
    for (const key of ['min', 'max', 'default']) {
      if (entry[key] !== undefined) {
        assert.ok(Number.isInteger(entry[key]), `field "${entry.key}".${key} must be an integer`);
      }
    }
  }
});

test('actions declare no secret field, no required field (no default is applied)', () => {
  // Gladys#3154/#3155: a secret in an action form cannot be filled, and an
  // action applies no default while enforcing `required`.
  for (const action of manifest.actions ?? []) {
    for (const entry of action.fields ?? []) {
      assert.notEqual(entry.type, 'secret');
      assert.notEqual(entry.required, true);
      assert.equal(entry.default, undefined);
    }
  }
});

test('scene fields hold no secret (a scene is readable by every user)', () => {
  for (const item of [...manifest.scene_triggers, ...manifest.scene_actions]) {
    for (const entry of item.fields ?? []) {
      assert.ok(!['secret', 'oauth2', 'account_link'].includes(entry.type));
    }
  }
});

test('the manifest version is the package version, and the image is tagged with it', () => {
  assert.equal(manifest.version, pkg.version, 'manifest version must match package.json');
  assert.ok(manifest.docker_image.endsWith(`:${manifest.version}`));
});

test('the catalog description holds 10 to 100 characters per language', () => {
  for (const [lang, text] of Object.entries(manifest.description)) {
    assert.ok(text.length >= 10 && text.length <= 100, `description.${lang}: ${text.length}`);
  }
});
