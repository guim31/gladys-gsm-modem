// -----------------------------------------------------------------------------
// A fake GSM modem that speaks the standard AT commands the way real modems
// do (V.250 result codes, TS 27.007 / 27.005 answers and errors), on any
// byte stream: an in-memory duplex in the unit tests, a pseudo-terminal
// behind socat in the Docker test (e2e/).
//
// It keeps a SIM card (PIN with three attempts then PUK, absent), a network
// (registered home or roaming, searching, none), a signal (AT+CSQ), SMS
// storage on the SIM (AT+CMGL/CMGR/CMGD, +CMTI announcements) and calls
// (RING, +CLIP, ATH). The answers follow the formats of the Huawei E3372,
// SIM800 and Quectel EC25 manuals; quirks can be switched on to mimic them.
// Every SMS sent (AT+CMGS) is kept as its PDU, readable by the tests.
// -----------------------------------------------------------------------------

import { EventEmitter } from 'node:events';
import { decodeDeliver } from '../../src/modem/pdu.js';

export const FAKE_IMEI = '860000000000001';
export const FAKE_OPERATOR = 'Example Mobile';

/** BCD semi-octets of a time stamp: 26/10/12 08:00:00 UTC+0. */
function timestampBytes(time) {
  const date = new Date(time);
  const swap = (value) => {
    const text = String(value).padStart(2, '0');
    return parseInt(`${text[1]}${text[0]}`, 16);
  };
  return [
    swap(date.getUTCFullYear() % 100),
    swap(date.getUTCMonth() + 1),
    swap(date.getUTCDate()),
    swap(date.getUTCHours()),
    swap(date.getUTCMinutes()),
    swap(date.getUTCSeconds()),
    0x00,
  ];
}

/** The 7-bit packed address of an alphanumeric sender. */
function alphanumericAddress(name) {
  const septets = [...name].map((char) => char.charCodeAt(0) & 0x7f);
  const bytes = new Array(Math.ceil((septets.length * 7) / 8)).fill(0);
  septets.forEach((septet, index) => {
    const position = index * 7;
    bytes[position >> 3] |= (septet << (position & 7)) & 0xff;
    if ((position & 7) > 1) {
      bytes[(position >> 3) + 1] |= septet >> (8 - (position & 7));
    }
  });
  return [bytes.length * 2, 0xd0, ...bytes];
}

function numberAddress(number) {
  const international = number.startsWith('+');
  const digits = international ? number.slice(1) : number;
  const padded = digits.length % 2 ? `${digits}F` : digits;
  const bytes = [];
  for (let i = 0; i < padded.length; i += 2) {
    bytes.push(parseInt(`${padded[i + 1]}${padded[i]}`, 16));
  }
  return [digits.length, international ? 0x91 : 0x81, ...bytes];
}

/**
 * The SMS-DELIVER PDU(s) of a received message, built from the SMS-SUBMIT
 * PDUs our own encoder makes (same alphabet, same parts, same header), so a
 * test can receive any text a phone could send.
 */
export function deliverPdus({ submits, sender, at }) {
  const origin = /^\+?\d+$/.test(sender) ? numberAddress(sender) : alphanumericAddress(sender);
  return submits.map(({ pdu }) => {
    const bytes = Array.from(Buffer.from(pdu, 'hex'));
    // 00 (SMSC) | first | MR | DA len | DA type | DA… | PID | DCS | VP | UDL | UD
    const first = bytes[1];
    const daLength = bytes[3];
    let at2 = 5 + Math.ceil(daLength / 2);
    const pid = bytes[at2];
    const dcs = bytes[at2 + 1];
    at2 += 3; // PID, DCS, VP
    const rest = bytes.slice(at2);
    const deliver = [
      0x07,
      0x91,
      0x33,
      0x06,
      0x09,
      0x10,
      0x00,
      0xf0, // a service centre, +33609001000
      0x04 | (first & 0x40),
      ...origin,
      pid,
      dcs,
      ...timestampBytes(at),
      ...rest,
    ];
    return Buffer.from(deliver).toString('hex').toUpperCase();
  });
}

/** The SMS-SUBMIT PDU sent by the integration, read back as number + text. */
export function readSubmit(pdu) {
  const bytes = Array.from(Buffer.from(pdu, 'hex'));
  const daLength = bytes[3];
  const daType = bytes[4];
  const digits = [];
  for (const byte of bytes.slice(5, 5 + Math.ceil(daLength / 2))) {
    digits.push(byte & 0x0f, byte >> 4);
  }
  const number = `${daType === 0x91 ? '+' : ''}${digits
    .slice(0, daLength)
    .map((digit) => digit.toString(16))
    .join('')}`;
  const decoded = decodeDeliver(deliverPdus({ submits: [{ pdu }], sender: '+1', at: 0 })[0]);
  const dcs = bytes[5 + Math.ceil(daLength / 2) + 1];
  return { number, ...decoded, encoding: dcs === 0x08 ? 'ucs2' : 'gsm7' };
}

export class FakeModem extends EventEmitter {
  /**
   * @param {object} [options]
   * @param {string|null} [options.pin] PIN of the SIM, null: no PIN asked
   * @param {boolean} [options.sim] a SIM card is inserted
   * @param {'home'|'roaming'|'searching'|'none'|'denied'} [options.network]
   * @param {number} [options.rssi] 0-31, 99 unknown
   * @param {boolean} [options.echo] echo on at power-up (V.250 default)
   * @param {boolean} [options.lteOnly] AT+CREG says "not registered", AT+CEREG registered
   * @param {boolean} [options.refuseCnmi2] refuses AT+CNMI=2,… (some SIMCom firmwares)
   * @param {boolean} [options.mute] never answers (a bridge on the wrong port or speed)
   */
  constructor({
    pin = null,
    sim = true,
    network = 'home',
    rssi = 18,
    echo = true,
    lteOnly = false,
    refuseCnmi2 = false,
    mute = false,
    manufacturer = 'huawei',
    model = 'E3372',
  } = {}) {
    super();
    this.pin = pin;
    this.sim = sim;
    this.unlocked = pin === null;
    this.pinAttempts = 3;
    this.network = network;
    this.rssi = rssi;
    this.echo = echo;
    this.lteOnly = lteOnly;
    this.refuseCnmi2 = refuseCnmi2;
    this.mute = mute;
    this.manufacturer = manufacturer;
    this.model = model;
    this.cmee = 0;
    this.pduMode = false;
    this.cnmi = null;
    this.clip = false;
    this.storage = new Map(); // index → { pdu, stat }
    // Faults to switch on in a test.
    this.refuseDelete = false; // AT+CMGD answers +CMS ERROR: 321
    this.verboseErrors = false; // +CME ERROR: <text>, whatever AT+CMEE says
    this.silentPin = false; // AT+CPIN= processed, never answered
    this.silentSend = false; // AT+CMGS: the PDU taken, never answered
    this.failImei = false; // AT+CGSN answers ERROR
    this.nextIndex = 0;
    this.sent = []; // PDUs received through AT+CMGS
    this.commands = [];
    this.calling = null;
    this.messageReference = 0;
    this.stream = null;
    this.buffer = '';
    this.prompt = null;
  }

  /** Plug the modem on a byte stream (one at a time, like a serial port). */
  attach(stream) {
    this.stream = stream;
    stream.on('data', (chunk) => this.receive(chunk.toString('latin1')));
  }

  write(text) {
    if (this.stream && !this.stream.destroyed && !this.stream.writableEnded) {
      this.stream.write(text);
    }
  }

  line(text) {
    this.write(`\r\n${text}\r\n`);
  }

  receive(text) {
    if (this.mute) {
      return;
    }
    for (const char of text) {
      if (this.prompt) {
        if (char === '\x1a') {
          const payload = this.prompt.payload;
          const length = this.prompt.length;
          this.prompt = null;
          this.finishSend(payload.trim(), length);
        } else if (char === '\x1b') {
          this.prompt = null;
          this.line('OK');
        } else {
          this.prompt.payload += char;
        }
        continue;
      }
      if (char === '\x1b') {
        continue; // ESC outside a prompt: ignored, as real modems do
      }
      if (char === '\r') {
        const command = this.buffer.trim();
        this.buffer = '';
        if (command) {
          if (this.echo) {
            this.write(`${command}\r`);
          }
          this.commands.push(command);
          this.handle(command);
        }
      } else if (char !== '\n') {
        this.buffer += char;
      }
    }
  }

  ok(...lines) {
    for (const entry of lines) {
      this.line(entry);
    }
    this.line('OK');
  }

  cme(code, text) {
    this.line(
      this.cmee === 0 ? 'ERROR' : this.cmee === 1 ? `+CME ERROR: ${code}` : `+CME ERROR: ${text}`,
    );
  }

  cms(code) {
    this.line(this.cmee === 0 ? 'ERROR' : `+CMS ERROR: ${code}`);
  }

  /** +CME error of a SIM that is not usable, or null. */
  simProblem() {
    if (!this.sim) {
      return [10, 'SIM not inserted'];
    }
    if (this.pinAttempts <= 0) {
      return [12, 'SIM PUK required'];
    }
    if (!this.unlocked) {
      return [11, 'SIM PIN required'];
    }
    return null;
  }

  registered() {
    return ['home', 'roaming'].includes(this.network) && !this.simProblem();
  }

  stat() {
    if (this.simProblem()) {
      return 0;
    }
    return { home: 1, roaming: 5, searching: 2, denied: 3, none: 0 }[this.network];
  }

  handle(command) {
    const upper = command.toUpperCase();
    let match;
    if (upper === 'AT') {
      return this.ok();
    }
    if ((match = upper.match(/^ATE([01])$/))) {
      this.echo = match[1] === '1';
      return this.ok();
    }
    if ((match = upper.match(/^AT\+CMEE=([012])$/))) {
      this.cmee = Number(match[1]);
      return this.ok();
    }
    if (upper === 'AT+CGMI') {
      return this.ok(this.manufacturer);
    }
    if (upper === 'AT+CGMM') {
      return this.ok(this.model);
    }
    if (upper === 'AT+CGSN') {
      return this.failImei ? this.line('ERROR') : this.ok(FAKE_IMEI);
    }
    if (upper === 'AT+CPIN?') {
      if (!this.sim) {
        return this.cme(10, 'SIM not inserted');
      }
      return this.ok(
        `+CPIN: ${this.pinAttempts <= 0 ? 'SIM PUK' : this.unlocked ? 'READY' : 'SIM PIN'}`,
      );
    }
    if ((match = command.match(/^AT\+CPIN="?(\d+)"?$/i))) {
      if (!this.sim) {
        return this.cme(10, 'SIM not inserted');
      }
      if (this.pinAttempts <= 0) {
        return this.cme(12, 'SIM PUK required');
      }
      if (this.unlocked) {
        return this.cme(3, 'operation not allowed');
      }
      if (match[1] === this.pin) {
        this.unlocked = true;
        this.pinAttempts = 3;
        return this.silentPin ? undefined : this.ok();
      }
      this.pinAttempts -= 1;
      return this.silentPin ? undefined : this.cme(16, 'incorrect password');
    }
    if (upper === 'AT+CSQ') {
      return this.ok(`+CSQ: ${this.rssi},99`);
    }
    if (upper === 'AT+CREG?') {
      return this.ok(`+CREG: 0,${this.lteOnly ? 0 : this.stat()}`);
    }
    if (upper === 'AT+CEREG?') {
      return this.ok(`+CEREG: 0,${this.stat()}`);
    }
    if (upper === 'AT+COPS=3,0') {
      return this.ok();
    }
    if (upper === 'AT+COPS?') {
      return this.ok(this.registered() ? `+COPS: 0,0,"${FAKE_OPERATOR}",7` : '+COPS: 0');
    }
    if ((match = upper.match(/^AT\+CLIP=([01])$/))) {
      this.clip = match[1] === '1';
      return this.ok();
    }
    // SMS commands need a SIM.
    if (/^AT\+CM[GN]|^AT\+CPMS/.test(upper)) {
      const problem = this.simProblem();
      if (problem) {
        return this.cms(problem[0] === 10 ? 310 : problem[0] === 11 ? 311 : 316);
      }
    }
    if ((match = upper.match(/^AT\+CMGF=([01])$/))) {
      this.pduMode = match[1] === '0';
      return this.ok();
    }
    if (upper.startsWith('AT+CPMS=')) {
      const count = this.storage.size;
      return this.ok(`+CPMS: ${count},30,${count},30,${count},30`);
    }
    if ((match = upper.match(/^AT\+CNMI=(\d),(\d)/))) {
      if (this.refuseCnmi2 && match[1] === '2') {
        return this.cms(303);
      }
      this.cnmi = { mode: Number(match[1]), mt: Number(match[2]) };
      return this.ok();
    }
    if (/^AT\+CMGL=\d$/.test(upper)) {
      if (!this.pduMode) {
        return this.cms(302);
      }
      const lines = [];
      for (const [index, entry] of this.storage) {
        const { pdu } = entry;
        const length = pdu.length / 2 - 1 - parseInt(pdu.slice(0, 2), 16);
        lines.push(`+CMGL: ${index},${entry.stat},,${length}`, pdu);
        // Listed: received unread becomes received read (TS 27.005).
        if (entry.stat === 0) {
          entry.stat = 1;
        }
      }
      return this.ok(...lines);
    }
    if ((match = upper.match(/^AT\+CMGD=(\d+)/))) {
      if (this.refuseDelete) {
        return this.cms(321);
      }
      this.storage.delete(Number(match[1]));
      return this.ok();
    }
    if ((match = upper.match(/^AT\+CMGS=(\d+)$/))) {
      if (!this.pduMode) {
        return this.cms(302);
      }
      this.prompt = { payload: '', length: Number(match[1]) };
      this.write('\r\n> ');
      return undefined;
    }
    if (upper === 'ATH' || upper === 'AT+CHUP') {
      this.calling = null;
      return this.ok();
    }
    return this.line('ERROR');
  }

  finishSend(pdu, length) {
    if (
      !/^[0-9A-F]+$/i.test(pdu) ||
      pdu.length / 2 - 1 - parseInt(pdu.slice(0, 2), 16) !== length
    ) {
      return this.cms(304); // invalid PDU mode parameter
    }
    if (!this.registered()) {
      return this.cms(331); // no network service
    }
    this.sent.push(pdu.toUpperCase());
    this.messageReference = (this.messageReference + 1) % 256;
    this.emit('sent', pdu);
    if (this.silentSend) {
      return undefined;
    }
    return this.ok(`+CMGS: ${this.messageReference}`);
  }

  // --- What the outside world does ------------------------------------------------

  /** An SMS arrives: stored on the SIM, announced by +CMTI. */
  storeDeliver(pdus, stat = 0) {
    for (const pdu of pdus) {
      const index = this.nextIndex;
      this.nextIndex += 1;
      this.storage.set(index, { pdu, stat });
      if (this.cnmi && this.cnmi.mt === 1) {
        this.line(`+CMTI: "SM",${index}`);
      }
    }
  }

  /** A call rings: RING, then +CLIP when enabled (number null: hidden). */
  ring(number) {
    this.calling = number;
    this.line('RING');
    if (this.clip) {
      this.line(
        number
          ? `+CLIP: "${number}",${number.startsWith('+') ? 145 : 129},"",,"",0`
          : '+CLIP: "",128,"",,"",1',
      );
    }
  }

  /** The modem restarts: settings lost, SIM locked again, boot reports. */
  reboot() {
    this.echo = true;
    this.cmee = 0;
    this.pduMode = false;
    this.cnmi = null;
    this.clip = false;
    this.unlocked = this.pin === null;
    this.line('RDY');
    this.line('+CFUN: 1');
    this.line('SMS Ready');
  }

  /** The caller gave up. */
  callerHangsUp() {
    this.calling = null;
    this.line('NO CARRIER');
  }

  /** Lines received, parsed: the PDUs sent, read back. */
  sentMessages() {
    return this.sent.map(readSubmit);
  }
}
