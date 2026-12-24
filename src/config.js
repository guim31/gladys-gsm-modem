// -----------------------------------------------------------------------------
// Integration configuration: defaults (they mirror the `default` values of the
// manifest `config_schema`, see test/manifest.test.js) and normalization, so
// the rest of the code never deals with strings, blanks or `undefined`.
//
// The modem is plugged into a machine that shares its serial port on the
// network (ser2net, socat, a serial server): the integration container has
// no access to the USB ports of the host, so it reaches the modem through
// that TCP port, in raw mode.
// -----------------------------------------------------------------------------

export const LANGUAGES = ['en', 'fr', 'de', 'es'];

// Reading intervals offered in the configuration, in seconds.
export const POLL_INTERVALS = ['30', '60', '120', '300'];

// Bounds of the hourly sending limit (the manifest field declares the same).
export const MIN_SMS_PER_HOUR = 1;
export const MAX_SMS_PER_HOUR = 200;

export const DEFAULT_CONFIG = {
  address: '',
  pin: '',
  max_sms_per_hour: 20,
  reject_calls: false,
  poll_interval: '60',
  language: 'fr',
};

/**
 * The address of the serial bridge: `192.168.1.20:2000`, `modem.lan:3333`,
 * `[2001:db8::5]:2000`, with or without `tcp://`. The port is mandatory: a
 * serial bridge has no standard one.
 * @param {unknown} raw
 * @returns {{ host: string, port: number }|null}
 */
export function parseAddress(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const text = raw
    .trim()
    .replace(/^(?:tcp|raw|telnet):\/\//i, '')
    .replace(/\/+$/, '');
  const match = text.match(/^(?:\[([0-9a-fA-F:.]+)\]|([A-Za-z0-9.-]+)):(\d{1,5})$/);
  if (!match) {
    return null;
  }
  const port = Number(match[3]);
  if (port < 1 || port > 65535) {
    return null;
  }
  return { host: match[1] ?? match[2], port };
}

/** A SIM PIN: 4 to 8 digits (TS 31.101), spaces ignored. */
export function parsePin(raw) {
  const text = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
  const digits = text.replace(/\s/g, '');
  return /^\d{4,8}$/.test(digits) ? digits : null;
}

/** A whole number from a form value (number or string), within bounds. */
function integer(raw, fallback, min, max) {
  const number =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw.trim())
        : NaN;
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(number)));
}

/**
 * @param {Record<string, unknown>} raw the configuration returned by the SDK
 */
export function normalizeConfig(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const pick = (key, list) => {
    const value = source[key] === undefined || source[key] === null ? '' : String(source[key]);
    return list.includes(value) ? value : DEFAULT_CONFIG[key];
  };
  const typedAddress = typeof source.address === 'string' ? source.address.trim() : '';
  const address = parseAddress(typedAddress);
  const typedPin = source.pin === undefined || source.pin === null ? '' : String(source.pin).trim();
  const pin = parsePin(typedPin);
  return {
    address,
    addressProblem: address ? null : typedAddress ? 'invalid' : 'missing',
    pin,
    pinProblem: typedPin && !pin ? 'invalid' : null,
    maxSmsPerHour: integer(
      source.max_sms_per_hour,
      DEFAULT_CONFIG.max_sms_per_hour,
      MIN_SMS_PER_HOUR,
      MAX_SMS_PER_HOUR,
    ),
    rejectCalls: source.reject_calls === true || source.reject_calls === 'true',
    pollIntervalMs: Number(pick('poll_interval', POLL_INTERVALS)) * 1000,
    language: LANGUAGES.includes(source.language) ? source.language : DEFAULT_CONFIG.language,
  };
}
