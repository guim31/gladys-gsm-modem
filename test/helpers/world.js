// -----------------------------------------------------------------------------
// A complete test world: the SDK's fake Gladys, a fake AT modem behind an
// in-memory "serial bridge", a temporary /data and a manual clock, with the
// integration wired on top through registerHandlers. No periodic timer runs
// unless `timers: true` (with node:test mock timers): the tests read the
// modem with `world.hub.refresh({ force: true })`.
// -----------------------------------------------------------------------------

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { duplexPair } from 'node:stream';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { registerHandlers } from '../../src/app.js';
import { encodeSubmit } from '../../src/modem/pdu.js';
import { Store } from '../../src/store.js';
import { FAKE_IMEI, FakeModem, deliverPdus } from './fakeModem.js';

// The integration logs every change; keep the test output readable. Times are
// shown in the time zone of Gladys (TZ): pin it.
process.env.LOG_LEVEL ??= 'silent';
process.env.TZ = 'UTC';

export const ADDRESS = '192.0.2.20:2000';
export const NUMBER_1 = '+33639980012';
export const NUMBER_2 = '+33639980034';
export const PIN = '4321';

/** A manual clock. */
export function createClock(start = Date.UTC(2026, 9, 12, 8, 0, 0)) {
  const clock = {
    time: start,
    now: () => clock.time,
    advance(ms) {
      clock.time += ms;
    },
  };
  return clock;
}

export const baseConfig = (extra = {}) => ({ address: ADDRESS, language: 'en', ...extra });

/** Let the in-memory streams and the handlers settle. */
export async function settle(rounds = 30) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** The bridge: one in-memory connection to the modem per connect(). */
export function createBridge(modem) {
  const bridge = {
    modem,
    reachable: true,
    connections: 0,
    current: null,
    async connect(address) {
      bridge.address = address;
      if (!bridge.reachable) {
        throw new Error('connect ECONNREFUSED');
      }
      const [ours, theirs] = duplexPair();
      bridge.connections += 1;
      bridge.current = theirs;
      modem.attach(theirs);
      return ours;
    },
    /** The bridge drops the connection (ser2net restarted, cable pulled). */
    drop() {
      // The far end closes, as a TCP peer does (end, then the other side sees 'end').
      bridge.current?.end();
      bridge.current = null;
    },
  };
  return bridge;
}

/**
 * @param {object} [options]
 * @param {object} [options.modem] FakeModem options, or `modemInstance`
 * @param {object} [options.config] raw integration config
 */
export async function createWorld({
  modem: modemOptions = {},
  modemInstance,
  clock = createClock(),
  config = baseConfig(),
  devices = [],
  connect = true,
  dataDir = mkdtempSync(join(tmpdir(), 'gladys-gsm-')),
  timings = {},
  timers = false,
  store,
} = {}) {
  const modem = modemInstance ?? new FakeModem(modemOptions);
  const bridge = createBridge(modem);
  const gladys = createFakeGladys({ config, devices });
  const app = registerHandlers(gladys, {
    store: store ?? new Store(dataDir),
    connect: bridge.connect,
    timers,
    timings: {
      unlockDelayMs: 0,
      clipWaitMs: 5,
      commandTimeoutMs: 200,
      pinTimeoutMs: 300,
      escapeWaitMs: 0,
      sendTimeoutMs: 300,
      ...timings,
    },
    now: clock.now,
  });
  if (connect) {
    await gladys.connect();
    await app.ready;
  }
  let reference = 0;
  const world = {
    gladys,
    fake: gladys.fake,
    modem,
    bridge,
    app,
    hub: app.hub,
    clock,
    dataDir,
    /** An SMS arrives on the modem (and is announced by +CMTI). */
    async receiveSms({ sender = NUMBER_2, text = 'Hello', at = clock.now() } = {}) {
      reference = (reference + 1) % 256;
      const submits = encodeSubmit({ number: '+33600000000', text, reference });
      modem.storeDeliver(deliverPdus({ submits, sender, at }));
      await settle();
      await app.hub.inboxRun?.catch(() => {});
      await settle();
    },
  };
  return world;
}

/** External id of the modem device, and of one of its features. */
export const deviceId = (gladys, modemId = FAKE_IMEI) =>
  gladys.externalIds('modem', modemId).device;
export const featureId = (gladys, key, modemId = FAKE_IMEI) =>
  gladys.externalIds('modem', modemId).feature(key);

/** Add every discovered device in Gladys, as the user would. */
export async function createAll(world) {
  for (const device of world.fake.discoveredDevices) {
    await world.fake.deviceCreated(device);
  }
}

export { FAKE_IMEI, FakeModem };
