// -----------------------------------------------------------------------------
// SMS in PDU mode (3GPP TS 23.040 for the message, TS 23.038 for the
// alphabets), the mode every modem implements: TS 27.005 makes it mandatory,
// text mode optional, and text mode cannot carry long messages nor
// characters outside the GSM alphabet on many modems.
//
//   - encodeSubmit: the SMS-SUBMIT PDUs of a text, one per part. GSM 7-bit
//     alphabet (with its extension table: € [ ] { } ~ \ | ^) when every
//     character fits, else UCS2 (UTF-16, so emoji pass too). Beyond one SMS
//     (160 GSM characters, 70 in UCS2), concatenated parts with an 8-bit
//     reference header: 153 / 67 characters each, never splitting an escape
//     pair or a surrogate pair.
//   - decodeDeliver: an SMS-DELIVER PDU read from the modem (AT+CMGL,
//     AT+CMGR, +CMT): sender (international, national or alphanumeric),
//     time stamp of the service centre, text (7-bit, 8-bit or UCS2) and the
//     concatenation header (8-bit or 16-bit reference) if any.
// -----------------------------------------------------------------------------

// GSM 03.38 default alphabet, by septet value. 0x1B is the escape to the
// extension table.
const GSM_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\u001bÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const ESCAPE = 0x1b;
const GSM_EXTENSION = {
  0x0a: '\f',
  0x14: '^',
  0x28: '{',
  0x29: '}',
  0x2f: '\\',
  0x3c: '[',
  0x3d: '~',
  0x3e: ']',
  0x40: '|',
  0x65: '€',
};

const BASIC_CODE = new Map([...GSM_BASIC].map((char, code) => [char, code]));
BASIC_CODE.delete('\u001b');
const EXTENSION_CODE = new Map(
  Object.entries(GSM_EXTENSION).map(([code, char]) => [char, Number(code)]),
);

export const ENCODINGS = Object.freeze({ GSM7: 'gsm7', UCS2: 'ucs2', BINARY: '8bit' });

// Payload of one SMS: 140 octets. With the 6-octet concatenation header:
// 134 octets, 153 septets (one fill bit) or 67 UTF-16 units.
const SINGLE = { [ENCODINGS.GSM7]: 160, [ENCODINGS.UCS2]: 70 };
const PART = { [ENCODINGS.GSM7]: 153, [ENCODINGS.UCS2]: 67 };
export const MAX_PARTS = 10;

export class PduError extends Error {
  constructor(message, kind = 'invalid') {
    super(message);
    this.name = 'PduError';
    this.kind = kind;
  }
}

// --- Alphabets -----------------------------------------------------------------

/**
 * The septets of a text in the GSM alphabet, or null when a character does
 * not fit. Each element is the list of septets of one character (two for an
 * extension character), so the text is never split inside an escape pair.
 */
function gsmCharacters(text) {
  const characters = [];
  for (const char of text) {
    if (BASIC_CODE.has(char)) {
      characters.push([BASIC_CODE.get(char)]);
    } else if (EXTENSION_CODE.has(char)) {
      characters.push([ESCAPE, EXTENSION_CODE.get(char)]);
    } else {
      return null;
    }
  }
  return characters;
}

/** UTF-16 units of a text, grouped by character (a surrogate pair stays whole). */
function ucs2Characters(text) {
  return [...text].map((char) => {
    const units = [];
    for (let i = 0; i < char.length; i += 1) {
      units.push(char.charCodeAt(i));
    }
    return units;
  });
}

/** Text from septets (an unknown extension code falls back to the basic table). */
function gsmText(septets) {
  let text = '';
  for (let i = 0; i < septets.length; i += 1) {
    const code = septets[i];
    if (code === ESCAPE && i + 1 < septets.length) {
      i += 1;
      text += GSM_EXTENSION[septets[i]] ?? GSM_BASIC[septets[i]];
    } else if (code !== ESCAPE) {
      text += GSM_BASIC[code];
    }
  }
  return text;
}

// --- Packing -------------------------------------------------------------------

/** Septets packed after `startBit` bits (header and fill bits), LSB first. */
function packSeptets(septets, prefix = [], fillBits = 0) {
  const startBit = prefix.length * 8 + fillBits;
  const bytes = new Array(Math.ceil((startBit + septets.length * 7) / 8)).fill(0);
  prefix.forEach((byte, index) => {
    bytes[index] = byte;
  });
  septets.forEach((septet, index) => {
    const position = startBit + index * 7;
    const byte = position >> 3;
    const shift = position & 7;
    bytes[byte] |= (septet << shift) & 0xff;
    if (shift > 1) {
      bytes[byte + 1] |= septet >> (8 - shift);
    }
  });
  return bytes;
}

/** `count` septets unpacked from `bytes`, starting after `startBit` bits. */
function unpackSeptets(bytes, count, startBit = 0) {
  const septets = [];
  for (let index = 0; index < count; index += 1) {
    const position = startBit + index * 7;
    const byte = position >> 3;
    const shift = position & 7;
    let value = bytes[byte] >> shift;
    if (shift > 1) {
      value |= (bytes[byte + 1] ?? 0) << (8 - shift);
    }
    septets.push(value & 0x7f);
  }
  return septets;
}

const hex = (bytes) =>
  bytes
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();

// --- Addresses -----------------------------------------------------------------

/** A phone number as an address field: length in digits, type, swapped BCD. */
function encodeAddress(number) {
  const international = number.startsWith('+');
  const digits = international ? number.slice(1) : number;
  if (!/^\d{1,20}$/.test(digits)) {
    throw new PduError(`Not a phone number: ${number}`, 'number');
  }
  const padded = digits.length % 2 ? `${digits}F` : digits;
  const bytes = [digits.length, international ? 0x91 : 0x81];
  for (let i = 0; i < padded.length; i += 2) {
    bytes.push(parseInt(`${padded[i + 1]}${padded[i]}`, 16));
  }
  return bytes;
}

/** Semi-octets (swapped nibbles) as digits, stopping at the F filler. */
function semiOctets(bytes) {
  let digits = '';
  for (const byte of bytes) {
    for (const nibble of [byte & 0x0f, byte >> 4]) {
      if (nibble === 0x0f) {
        return digits;
      }
      digits += nibble < 10 ? String(nibble) : '*#abc'[nibble - 10];
    }
  }
  return digits;
}

/** The originating address of a received SMS: `+33…`, `0639…` or `AMELI`. */
function decodeAddress(length, type, bytes) {
  const numbering = (type >> 4) & 0x07;
  if (numbering === 0x05) {
    // Alphanumeric sender (a service name): GSM 7-bit, `length` semi-octets.
    return gsmText(unpackSeptets(bytes, Math.floor((length * 4) / 7))).replace(/@+$/, '');
  }
  const digits = semiOctets(bytes).slice(0, length);
  return numbering === 0x01 && digits ? `+${digits}` : digits;
}

// --- Encoding (SMS-SUBMIT) -------------------------------------------------------

/**
 * Which alphabet a text needs, and how many SMS it takes.
 * @param {string} text
 * @returns {{ encoding: string, parts: number, characters: Array<number[]> }}
 */
export function planText(text) {
  const gsm = gsmCharacters(text);
  const encoding = gsm ? ENCODINGS.GSM7 : ENCODINGS.UCS2;
  const characters = gsm ?? ucs2Characters(text);
  const units = characters.reduce((sum, character) => sum + character.length, 0);
  if (units <= SINGLE[encoding]) {
    return { encoding, parts: 1, characters, chunks: [characters] };
  }
  // Fill each part greedily without splitting a character.
  const chunks = [];
  let current = [];
  let used = 0;
  for (const character of characters) {
    if (used + character.length > PART[encoding]) {
      chunks.push(current);
      current = [];
      used = 0;
    }
    current.push(character);
    used += character.length;
  }
  chunks.push(current);
  return { encoding, parts: chunks.length, characters, chunks };
}

/**
 * The SMS-SUBMIT PDUs of a text to one number, as AT+CMGS expects them: the
 * hex string (with an empty service centre field: the SIM's own is used) and
 * the length to announce (the octets after the service centre field).
 * @param {object} options
 * @param {string} options.number `+33639980012` or a national number / short code
 * @param {string} options.text
 * @param {number} [options.reference] concatenation reference (0-255)
 * @returns {Array<{ pdu: string, length: number }>}
 */
export function encodeSubmit({ number, text, reference = 0 }) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new PduError('Empty text', 'empty');
  }
  const plan = planText(text);
  if (plan.parts > MAX_PARTS) {
    throw new PduError(`Text too long: ${plan.parts} SMS`, 'too_long');
  }
  const address = encodeAddress(number);
  const concatenated = plan.parts > 1;
  return plan.chunks.map((chunk, index) => {
    const header = concatenated ? [0x05, 0x00, 0x03, reference & 0xff, plan.parts, index + 1] : [];
    let userData;
    let userDataLength;
    if (plan.encoding === ENCODINGS.GSM7) {
      const septets = chunk.flat();
      // The header is followed by fill bits up to a septet boundary.
      const fillBits = header.length ? (7 - ((header.length * 8) % 7)) % 7 : 0;
      userData = packSeptets(septets, header, fillBits);
      userDataLength = septets.length + Math.ceil((header.length * 8) / 7);
    } else {
      const units = chunk.flat();
      userData = [...header];
      for (const unit of units) {
        userData.push(unit >> 8, unit & 0xff);
      }
      userDataLength = userData.length;
    }
    const tpdu = [
      // SMS-SUBMIT, relative validity period, user data header indicator.
      0x11 | (concatenated ? 0x40 : 0),
      0x00, // message reference: set by the modem
      ...address,
      0x00, // protocol identifier: plain SMS
      plan.encoding === ENCODINGS.GSM7 ? 0x00 : 0x08,
      0xaa, // validity: 4 days
      userDataLength,
      ...userData,
    ];
    return { pdu: `00${hex(tpdu)}`, length: tpdu.length };
  });
}

// --- Decoding (SMS-DELIVER) ------------------------------------------------------

/** The alphabet of a data coding scheme (TS 23.038 §4). */
function alphabetOf(dcs) {
  const group = dcs >> 4;
  if (group <= 0x07) {
    if (dcs & 0x20) {
      return null; // compressed: never seen in practice, not supported
    }
    return [ENCODINGS.GSM7, ENCODINGS.BINARY, ENCODINGS.UCS2, null][(dcs >> 2) & 0x03];
  }
  if (group === 0x0c || group === 0x0d) {
    return ENCODINGS.GSM7; // message waiting indication
  }
  if (group === 0x0e) {
    return ENCODINGS.UCS2;
  }
  if (group === 0x0f) {
    return dcs & 0x04 ? ENCODINGS.BINARY : ENCODINGS.GSM7;
  }
  return null;
}

/** The service centre time stamp: 7 semi-octets, the last a signed quarter-hour offset. */
function decodeTimestamp(bytes) {
  const swap = (byte) => ((byte & 0x0f) * 10 + (byte >> 4)) | 0;
  const [year, month, day, hour, minute, second] = bytes.slice(0, 6).map(swap);
  const zone = bytes[6];
  const quarters = (zone & 0x07) * 10 + (zone >> 4);
  const offsetMinutes = (zone & 0x08 ? -1 : 1) * quarters * 15;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    return null;
  }
  const utc = Date.UTC(2000 + year, month - 1, day, hour, minute, second) - offsetMinutes * 60_000;
  return Number.isFinite(utc) ? utc : null;
}

/** Concatenation information of a user data header, if any. */
function concatenationOf(header) {
  for (let i = 0; i + 1 < header.length;) {
    const id = header[i];
    const length = header[i + 1];
    const data = header.slice(i + 2, i + 2 + length);
    if (id === 0x00 && length === 3) {
      return { reference: data[0], total: data[1], index: data[2] };
    }
    if (id === 0x08 && length === 4) {
      return { reference: (data[0] << 8) | data[1], total: data[2], index: data[3] };
    }
    i += 2 + length;
  }
  return null;
}

function bytesOf(pduHex) {
  const text = String(pduHex ?? '').trim();
  if (!/^(?:[0-9A-Fa-f]{2})+$/.test(text)) {
    throw new PduError('Not a hexadecimal PDU');
  }
  return Array.from(Buffer.from(text, 'hex'));
}

/**
 * A received SMS, from its PDU (with the service centre field, as the modem
 * gives it).
 * @param {string} pduHex
 * @returns {{ sender: string, text: string, timestamp: number|null,
 *   concatenation: { reference: number, total: number, index: number }|null }}
 * @throws {PduError} not an SMS-DELIVER, or truncated
 */
export function decodeDeliver(pduHex) {
  const bytes = bytesOf(pduHex);
  let at = 0;
  const take = (count) => {
    if (at + count > bytes.length) {
      throw new PduError('Truncated PDU');
    }
    const slice = bytes.slice(at, at + count);
    at += count;
    return slice;
  };
  const [smscLength] = take(1);
  take(smscLength);
  const [first] = take(1);
  if ((first & 0x03) !== 0x00) {
    throw new PduError('Not an SMS-DELIVER', 'not_deliver');
  }
  const hasHeader = Boolean(first & 0x40);
  const [addressLength, addressType] = take(2);
  const sender = decodeAddress(addressLength, addressType, take(Math.ceil(addressLength / 2)));
  take(1); // protocol identifier
  const [dcs] = take(1);
  const timestamp = decodeTimestamp(take(7));
  const [userDataLength] = take(1);
  const userData = bytes.slice(at);
  const alphabet = alphabetOf(dcs);
  if (!alphabet) {
    throw new PduError(`Unsupported data coding scheme ${dcs}`, 'coding');
  }

  let header = [];
  let headerOctets = 0;
  if (hasHeader && userData.length > 0) {
    headerOctets = userData[0] + 1;
    header = userData.slice(1, headerOctets);
  }
  let text;
  if (alphabet === ENCODINGS.GSM7) {
    const headerSeptets = Math.ceil((headerOctets * 8) / 7);
    const count = userDataLength - headerSeptets;
    if (Math.ceil((headerOctets * 8 + Math.max(0, count) * 7) / 8) > userData.length) {
      throw new PduError('Truncated user data');
    }
    text = gsmText(unpackSeptets(userData, Math.max(0, count), headerSeptets * 7));
  } else {
    if (userDataLength > userData.length) {
      throw new PduError('Truncated user data');
    }
    const body = userData.slice(headerOctets, userDataLength);
    if (alphabet === ENCODINGS.UCS2) {
      text = '';
      for (let i = 0; i + 1 < body.length; i += 2) {
        text += String.fromCharCode((body[i] << 8) | body[i + 1]);
      }
    } else {
      // 8-bit data (a binary SMS): shown as Latin-1, rarely meant for reading.
      text = Buffer.from(body).toString('latin1');
    }
  }
  return { sender, text, timestamp, concatenation: concatenationOf(header) };
}
