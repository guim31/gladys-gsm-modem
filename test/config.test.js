// -----------------------------------------------------------------------------
// Configuration: the address of the serial bridge, the PIN, the bounds.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, normalizeConfig, parseAddress, parsePin } from '../src/config.js';

test('the bridge address: host:port, with or without tcp://, IPv6 in brackets', () => {
  assert.deepEqual(parseAddress('192.168.1.20:2000'), { host: '192.168.1.20', port: 2000 });
  assert.deepEqual(parseAddress(' tcp://modem.lan:3333/ '), { host: 'modem.lan', port: 3333 });
  assert.deepEqual(parseAddress('[2001:db8::5]:2000'), { host: '2001:db8::5', port: 2000 });
  for (const raw of [
    '192.168.1.20',
    'modem.lan:',
    ':2000',
    'host:70000',
    'http://x:1/y',
    'a b:1',
    3,
  ]) {
    assert.equal(parseAddress(raw), null, String(raw));
  }
});

test('the PIN: 4 to 8 digits, spaces ignored', () => {
  assert.equal(parsePin('1234'), '1234');
  assert.equal(parsePin(' 12 34 '), '1234');
  assert.equal(parsePin(1234), '1234');
  for (const raw of ['123', '123456789', '12a4', '"1234"', '', null]) {
    assert.equal(parsePin(raw), null, String(raw));
  }
});

test('normalized configuration: problems named, bounds applied, French by default', () => {
  assert.deepEqual(normalizeConfig({}), {
    address: null,
    addressProblem: 'missing',
    pin: null,
    pinProblem: null,
    maxSmsPerHour: 20,
    rejectCalls: false,
    pollIntervalMs: 60_000,
    language: 'fr',
  });
  const config = normalizeConfig({
    address: 'nowhere',
    pin: '12',
    max_sms_per_hour: '500',
    reject_calls: true,
    poll_interval: '300',
    language: 'de',
  });
  assert.equal(config.addressProblem, 'invalid');
  assert.equal(config.pinProblem, 'invalid');
  assert.equal(config.maxSmsPerHour, 200);
  assert.equal(config.rejectCalls, true);
  assert.equal(config.pollIntervalMs, 300_000);
  assert.equal(config.language, 'de');
  assert.equal(normalizeConfig({ poll_interval: '7', language: 'it' }).pollIntervalMs, 60_000);
  assert.equal(DEFAULT_CONFIG.language, 'fr');
});
