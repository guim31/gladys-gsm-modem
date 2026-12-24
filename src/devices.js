// -----------------------------------------------------------------------------
// The Gladys device of the integration: the modem, with the category/type
// couples of the core table (see test/gladys-rules.test.js):
//
//   - signal: bars (0-5, as a phone shows them) and RSSI in dBm
//     (signal/integer: the front knows no dBm unit, so it is in the name);
//   - SIM ready and registered on the mobile network (input/binary, 1 = yes);
//   - operator (text/text), only while registered;
//   - SMS sent, SMS received, calls received (counter-sensor/integer),
//     counted by the integration since it was installed. A long SMS sent in
//     three parts counts three, as the operator bills it.
//
// Identity (external id, permanent): the IMEI of the modem (AT+CGSN), else
// the address of the serial bridge for a modem that does not give it.
//
// The device is published with should_poll: false: the integration reads the
// modem on its own timer (src/hub.js), and receives SMS and calls as they
// come.
// -----------------------------------------------------------------------------

import { DEVICE_FEATURE_CATEGORIES, DEVICE_FEATURE_TYPES } from '@gladysassistant/integration-sdk';

export const DEVICE_TYPE = 'modem';

// Suffixes of the feature external ids: permanent once published.
export const FEATURE_KEYS = Object.freeze({
  BARS: 'signal_bars',
  DBM: 'signal_dbm',
  SIM: 'sim_ready',
  REGISTERED: 'registered',
  OPERATOR: 'operator',
  SENT: 'sms_sent',
  RECEIVED: 'sms_received',
  CALLS: 'calls_received',
});

// Device and feature names, in the language chosen in the configuration
// (Gladys does not tell a device integration the user's language). Frozen at
// creation in Gladys.
export const NAMES = {
  en: {
    device: 'GSM modem',
    [FEATURE_KEYS.BARS]: 'Signal (bars)',
    [FEATURE_KEYS.DBM]: 'Signal (dBm)',
    [FEATURE_KEYS.SIM]: 'SIM ready',
    [FEATURE_KEYS.REGISTERED]: 'On the mobile network',
    [FEATURE_KEYS.OPERATOR]: 'Operator',
    [FEATURE_KEYS.SENT]: 'SMS sent',
    [FEATURE_KEYS.RECEIVED]: 'SMS received',
    [FEATURE_KEYS.CALLS]: 'Calls received',
  },
  fr: {
    device: 'Modem GSM',
    [FEATURE_KEYS.BARS]: 'Signal (barres)',
    [FEATURE_KEYS.DBM]: 'Signal (dBm)',
    [FEATURE_KEYS.SIM]: 'SIM prête',
    [FEATURE_KEYS.REGISTERED]: 'Sur le réseau mobile',
    [FEATURE_KEYS.OPERATOR]: 'Opérateur',
    [FEATURE_KEYS.SENT]: 'SMS envoyés',
    [FEATURE_KEYS.RECEIVED]: 'SMS reçus',
    [FEATURE_KEYS.CALLS]: 'Appels reçus',
  },
  de: {
    device: 'GSM-Modem',
    [FEATURE_KEYS.BARS]: 'Signal (Balken)',
    [FEATURE_KEYS.DBM]: 'Signal (dBm)',
    [FEATURE_KEYS.SIM]: 'SIM bereit',
    [FEATURE_KEYS.REGISTERED]: 'Im Mobilfunknetz',
    [FEATURE_KEYS.OPERATOR]: 'Netzbetreiber',
    [FEATURE_KEYS.SENT]: 'Gesendete SMS',
    [FEATURE_KEYS.RECEIVED]: 'Empfangene SMS',
    [FEATURE_KEYS.CALLS]: 'Empfangene Anrufe',
  },
  es: {
    device: 'Módem GSM',
    [FEATURE_KEYS.BARS]: 'Señal (barras)',
    [FEATURE_KEYS.DBM]: 'Señal (dBm)',
    [FEATURE_KEYS.SIM]: 'SIM lista',
    [FEATURE_KEYS.REGISTERED]: 'En la red móvil',
    [FEATURE_KEYS.OPERATOR]: 'Operador',
    [FEATURE_KEYS.SENT]: 'SMS enviados',
    [FEATURE_KEYS.RECEIVED]: 'SMS recibidos',
    [FEATURE_KEYS.CALLS]: 'Llamadas recibidas',
  },
};

export const names = (language) => NAMES[language] ?? NAMES.en;

// Display bounds (the core never applies them on write).
const COUNTER_MAX = 1_000_000_000;

const sensor = (definition) => ({
  read_only: true,
  has_feedback: false,
  keep_history: true,
  ...definition,
});

const binary = () =>
  sensor({
    category: DEVICE_FEATURE_CATEGORIES.INPUT,
    type: DEVICE_FEATURE_TYPES.INPUT.BINARY,
    min: 0,
    max: 1,
  });

const counter = () =>
  sensor({
    category: DEVICE_FEATURE_CATEGORIES.COUNTER_SENSOR,
    type: DEVICE_FEATURE_TYPES.SENSOR.INTEGER,
    min: 0,
    max: COUNTER_MAX,
  });

// Order = display order in Gladys. `value(snapshot)`: a number, `{ text }`,
// or null (nothing to publish).
const FEATURES = [
  {
    key: FEATURE_KEYS.BARS,
    definition: sensor({
      category: DEVICE_FEATURE_CATEGORIES.SIGNAL,
      type: DEVICE_FEATURE_TYPES.SENSOR.INTEGER,
      min: 0,
      max: 5,
    }),
    value: (s) => (s.sim === 'ready' && s.signal ? s.signal.bars : null),
  },
  {
    key: FEATURE_KEYS.DBM,
    definition: sensor({
      category: DEVICE_FEATURE_CATEGORIES.SIGNAL,
      type: DEVICE_FEATURE_TYPES.SENSOR.INTEGER,
      min: -113,
      max: -51,
    }),
    value: (s) => s.signal?.dbm ?? null,
  },
  { key: FEATURE_KEYS.SIM, definition: binary(), value: (s) => (s.sim === 'ready' ? 1 : 0) },
  {
    key: FEATURE_KEYS.REGISTERED,
    definition: binary(),
    value: (s) => (s.sim === 'ready' && ['home', 'roaming'].includes(s.network) ? 1 : 0),
  },
  {
    key: FEATURE_KEYS.OPERATOR,
    definition: sensor({
      category: DEVICE_FEATURE_CATEGORIES.TEXT,
      type: DEVICE_FEATURE_TYPES.TEXT.TEXT,
      keep_history: false,
      min: 0,
      max: 0,
    }),
    // A text state is never empty: nothing while not registered.
    value: (s) => (s.operator ? { text: s.operator } : null),
  },
  { key: FEATURE_KEYS.SENT, definition: counter(), value: (s) => s.counters.sent },
  { key: FEATURE_KEYS.RECEIVED, definition: counter(), value: (s) => s.counters.received },
  { key: FEATURE_KEYS.CALLS, definition: counter(), value: (s) => s.counters.calls },
];

/** External ids of the modem device and its features. */
export const deviceIds = (gladys, modemId) => gladys.externalIds(DEVICE_TYPE, modemId);

/** Whether an external id is the device of this integration. */
export const isModemDevice = (gladys, externalId) =>
  typeof externalId === 'string' && externalId.startsWith(deviceIds(gladys, '').device);

/** The platform id of a modem: its IMEI, else the bridge address. */
export function modemIdOf(identity, address) {
  if (identity?.imei) {
    return identity.imei;
  }
  return `${address.host}-${address.port}`.replace(/[^A-Za-z0-9.-]/g, '-');
}

/** "Huawei E3372", "SIMCOM SIM800L": manufacturer and model, without repetition. */
export function modelName(identity) {
  const manufacturer = (identity?.manufacturer ?? '').trim();
  const model = (identity?.model ?? '').trim();
  if (!model) {
    return manufacturer;
  }
  return model.toLowerCase().startsWith(manufacturer.toLowerCase())
    ? model
    : `${manufacturer} ${model}`.trim();
}

/**
 * The discovery payload of the modem.
 * @param {object} gladys SDK client
 * @param {{ id: string, identity: object }} modem
 * @param {string} language names language
 */
export function buildDevice(gladys, modem, language = 'fr') {
  const ids = deviceIds(gladys, modem.id);
  const text = names(language);
  const model = modelName(modem.identity);
  return {
    name: (model ? `${text.device} ${model}` : text.device).slice(0, 80),
    external_id: ids.device,
    should_poll: false,
    features: FEATURES.map(({ key, definition }) => ({
      ...definition,
      name: text[key],
      external_id: ids.feature(key),
    })),
  };
}

/**
 * The states of every feature.
 * @param {object} snapshot `{ sim, network, operator, signal: { bars, dbm }, counters }`
 * @returns {Array<{ key: string, externalId: string, value: number|{ text: string }|null }>}
 */
export function featureValues(gladys, modemId, snapshot) {
  const ids = deviceIds(gladys, modemId);
  return FEATURES.map(({ key, value }) => ({
    key,
    externalId: ids.feature(key),
    value: value(snapshot),
  }));
}
