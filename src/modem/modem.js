// -----------------------------------------------------------------------------
// The modem, in standard AT commands only (3GPP TS 27.007 for the device, the
// SIM, the network and the caller id; TS 27.005 for SMS in PDU mode), so the
// same code drives a Huawei E3372 in serial mode, a SIMCom SIM800 or a
// Quectel EC25.
//
//   - identify(): manufacturer, model, IMEI (the identity of the device);
//   - simState() / unlock(pin): AT+CPIN. A PIN is typed once per
//     configuration: a refused PIN is never tried again (three refusals lock
//     the SIM behind its PUK);
//   - prepareSms(): PDU mode, new SMS stored on the SIM and announced
//     (+CMTI), caller id (+CLIP);
//   - status(): signal (AT+CSQ), registration (AT+CREG / AT+CEREG), operator
//     (AT+COPS);
//   - inbox() / remove(index): the stored SMS (AT+CMGL=4), deleted once read;
//   - sendPdu(): AT+CMGS; hangUp(): ATH, else AT+CHUP.
// -----------------------------------------------------------------------------

import { AtError } from './at.js';

export const SIM_STATES = Object.freeze({
  READY: 'ready',
  PIN: 'pin',
  PUK: 'puk',
  MISSING: 'missing',
  ERROR: 'error',
});

export const REGISTRATION = Object.freeze({
  HOME: 'home',
  ROAMING: 'roaming',
  SEARCHING: 'searching',
  DENIED: 'denied',
  NONE: 'none',
});

// AT+CREG / AT+CEREG <stat>: 0 not searching, 1 home, 2 searching, 3 denied,
// 4 unknown, 5 roaming; 6 and 7 are the "SMS only" variants of 1 and 5.
const REGISTRATION_OF_STAT = {
  0: REGISTRATION.NONE,
  1: REGISTRATION.HOME,
  2: REGISTRATION.SEARCHING,
  3: REGISTRATION.DENIED,
  4: REGISTRATION.NONE,
  5: REGISTRATION.ROAMING,
  6: REGISTRATION.HOME,
  7: REGISTRATION.ROAMING,
};

// +CME ERROR codes about the SIM (TS 27.007 §9.2.1).
const CME_SIM_MISSING = 10;
const CME_SIM_PIN = 11;
const CME_SIM_PUK = 12;
const CME_SIM_FAILURE = 13;
const CME_SIM_BUSY = 14;
const CME_SIM_WRONG = 15;

export const SEND_TIMEOUT_MS = 60_000;

/** The value after "+XXX: " of the first answer line starting with `prefix`. */
function answer(lines, prefix) {
  const line = lines.find((entry) => entry.startsWith(prefix));
  return line === undefined ? null : line.slice(prefix.length).trim();
}

/** Comma-separated fields, quotes removed, commas inside quotes kept. */
export function fields(text) {
  const result = [];
  let current = '';
  let quoted = false;
  for (const char of text) {
    if (char === '"') {
      quoted = !quoted;
    } else if (char === ',' && !quoted) {
      result.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current.trim());
  return result;
}

/**
 * Signal of AT+CSQ: rssi 0-31 (99 unknown) → dBm and bars (0-5), as a phone
 * shows them (thresholds of the GSM RSSI scale: -105, -97, -89, -81, -73 dBm).
 */
export function signalOf(rssi) {
  if (!Number.isInteger(rssi) || rssi < 0 || rssi > 31) {
    return { dbm: null, bars: 0 };
  }
  const dbm = -113 + 2 * rssi;
  const bars = [-105, -97, -89, -81, -73].filter((threshold) => dbm >= threshold).length;
  return { dbm, bars };
}

/** The caller of a +CLIP report: `+CLIP: "0639980012",129,"",,"",0`. */
export function callerOf(line) {
  const [number = '', type = ''] = fields(line.replace(/^\+CLIP:\s*/, ''));
  const digits = number.replace(/[^\d+*#]/g, '');
  if (!digits) {
    return ''; // hidden or unknown caller
  }
  // Type 145: international, sometimes given without its "+".
  return Number(type) === 145 && !digits.startsWith('+') ? `+${digits}` : digits;
}

export class Modem {
  /**
   * @param {import('./at.js').AtChannel} channel
   * @param {object} [timeouts] of AT+CPIN (the SIM may take seconds) and AT+CMGS (the network)
   */
  constructor(
    channel,
    { pinTimeoutMs = 20_000, sendTimeoutMs = SEND_TIMEOUT_MS, escapeWaitMs = 300 } = {},
  ) {
    this.channel = channel;
    this.escapeWaitMs = escapeWaitMs;
    this.pinTimeoutMs = pinTimeoutMs;
    this.sendTimeoutMs = sendTimeoutMs;
  }

  send(command, options) {
    return this.channel.send(command, options);
  }

  /** Commands whose failure only means "not supported by this modem". */
  async optional(command, options) {
    try {
      return await this.send(command, options);
    } catch (err) {
      if (err instanceof AtError && ['closed', 'timeout'].includes(err.kind)) {
        throw err;
      }
      return null;
    }
  }

  /** Wake the modem up, disable the echo, numeric errors. */
  async handshake() {
    // A modem left at the "> " prompt of AT+CMGS (the integration restarted
    // during a send) would take "AT" as message text: ESC leaves the prompt.
    // The OK some modems answer to it arrives while no command waits, and is
    // dropped as a stray line instead of being taken for the answer to AT.
    this.channel.write('\x1b');
    if (this.escapeWaitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.escapeWaitMs));
    }
    let lastError;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.send('AT', { timeoutMs: Math.min(3000, this.channel.timeoutMs) });
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        if (err.kind === 'closed') {
          break;
        }
      }
    }
    if (lastError) {
      throw lastError;
    }
    await this.optional('ATE0');
    await this.optional('AT+CMEE=1');
  }

  async identify() {
    const line = async (command) => {
      const lines = (await this.optional(command)) ?? [];
      const value = lines.find((entry) => entry && !entry.startsWith('+')) ?? lines[0] ?? '';
      return value
        .replace(/^\+\w+:\s*/, '')
        .replace(/"/g, '')
        .trim();
    };
    const manufacturer = await line('AT+CGMI');
    const model = await line('AT+CGMM');
    const imeiText = await line('AT+CGSN');
    const imei = (imeiText.match(/\d{14,16}/) ?? [null])[0];
    return { manufacturer, model, imei };
  }

  /** @returns {Promise<string>} a SIM_STATES value */
  async simState() {
    try {
      const value = answer(await this.send('AT+CPIN?'), '+CPIN:') ?? '';
      if (value === 'READY') {
        return SIM_STATES.READY;
      }
      if (value === 'SIM PIN') {
        return SIM_STATES.PIN;
      }
      if (value === 'SIM PUK') {
        return SIM_STATES.PUK;
      }
      return SIM_STATES.ERROR; // PH-SIM PIN, SIM PIN2…: nothing we can type
    } catch (err) {
      if (err.kind === 'cme') {
        if (err.code === CME_SIM_MISSING) {
          return SIM_STATES.MISSING;
        }
        if (err.code === CME_SIM_PIN) {
          return SIM_STATES.PIN;
        }
        if (err.code === CME_SIM_PUK) {
          return SIM_STATES.PUK;
        }
        if ([CME_SIM_FAILURE, CME_SIM_BUSY, CME_SIM_WRONG].includes(err.code)) {
          return SIM_STATES.ERROR;
        }
      }
      if (err.kind === 'error') {
        // A modem without numeric errors: most say ERROR without a SIM.
        return SIM_STATES.MISSING;
      }
      throw err;
    }
  }

  /**
   * Type the PIN.
   * @returns {Promise<'ok'|'refused'|'busy'>} busy: the SIM did not process it
   * @throws {AtError} closed or timeout: the PIN may have been processed
   */
  async unlock(pin) {
    try {
      await this.send(`AT+CPIN="${pin}"`, { timeoutMs: this.pinTimeoutMs });
      return 'ok';
    } catch (err) {
      if (err.kind === 'cme' && err.code === CME_SIM_BUSY) {
        return 'busy';
      }
      if (['closed', 'timeout'].includes(err.kind)) {
        throw err;
      }
      // Any other answer (+CME 16, a verbose error, ERROR…): refused.
      return 'refused';
    }
  }

  /** PDU mode, SMS stored on the SIM and announced, caller id on. */
  async prepareSms() {
    await this.send('AT+CMGF=0');
    await this.optional('AT+CPMS="SM","SM","SM"');
    // Store new SMS and report their index (+CMTI); some modems refuse
    // mode 2 and only buffer with mode 1.
    if ((await this.optional('AT+CNMI=2,1,0,0,0')) === null) {
      await this.optional('AT+CNMI=1,1,0,0,0');
    }
    const clip = await this.optional('AT+CLIP=1');
    await this.optional('AT+COPS=3,0'); // operator as a long name
    return { callerId: clip !== null };
  }

  /** Signal, registration and operator. */
  async status() {
    const csq = answer((await this.optional('AT+CSQ')) ?? [], '+CSQ:');
    const rssi = csq === null ? null : Number(fields(csq)[0]);
    const registration = async (command, prefix) => {
      const value = answer((await this.optional(command)) ?? [], prefix);
      if (value === null) {
        return null;
      }
      const parts = fields(value);
      // "+CREG: n,stat[,…]" (query) — the first field is the report mode.
      return REGISTRATION_OF_STAT[Number(parts[1])] ?? REGISTRATION.NONE;
    };
    const gsm = await registration('AT+CREG?', '+CREG:');
    const registered = (value) => value === REGISTRATION.HOME || value === REGISTRATION.ROAMING;
    // 4G modems may report the LTE registration only.
    const lte = registered(gsm) ? null : await registration('AT+CEREG?', '+CEREG:');
    const network = registered(lte) ? lte : (gsm ?? lte ?? REGISTRATION.NONE);
    const cops = answer((await this.optional('AT+COPS?')) ?? [], '+COPS:');
    const operatorName = cops === null ? '' : (fields(cops)[2] ?? '');
    return {
      signal: signalOf(rssi),
      network,
      operator: registered(network) ? operatorName.slice(0, 60) : '',
    };
  }

  /**
   * Every SMS stored on the SIM, as PDUs, with their status (0 received
   * unread, 1 received read, 2-3 stored to send: TS 27.005 §3.1).
   * @returns {Promise<Array<{ index: number, stat: number, pdu: string }>>}
   */
  async inbox() {
    const lines = await this.send('AT+CMGL=4', { timeoutMs: 30_000 });
    const messages = [];
    for (let i = 0; i < lines.length; i += 1) {
      const match = lines[i].match(/^\+CMGL:\s*(\d+)\s*,\s*(\d+)/);
      if (match && i + 1 < lines.length && !lines[i + 1].startsWith('+CMGL:')) {
        messages.push({ index: Number(match[1]), stat: Number(match[2]), pdu: lines[i + 1] });
        i += 1;
      }
    }
    return messages;
  }

  async remove(index) {
    await this.send(`AT+CMGD=${index}`);
  }

  /**
   * Send one SMS-SUBMIT PDU.
   * @returns {Promise<number|null>} the message reference given by the network
   */
  async sendPdu({ pdu, length }) {
    const lines = await this.send(`AT+CMGS=${length}`, {
      payload: pdu,
      timeoutMs: this.sendTimeoutMs,
    });
    const reference = answer(lines, '+CMGS:');
    return reference === null ? null : Number(fields(reference)[0]);
  }

  async hangUp() {
    if ((await this.optional('ATH')) === null) {
      await this.send('AT+CHUP');
    }
  }
}
