// -----------------------------------------------------------------------------
// SMS PDUs (3GPP TS 23.040 / 23.038): reference vectors, the GSM alphabet and
// its extension table, UCS2 for the rest, the split of long messages, and the
// decoding of what a modem hands over.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PARTS, PduError, decodeDeliver, encodeSubmit, planText } from '../src/modem/pdu.js';
import { deliverPdus, readSubmit } from './helpers/fakeModem.js';

test('the reference SMS-SUBMIT vector: "hellohello" to +46708251358', () => {
  // The vector of the GSM 03.40 tutorials (dreamfabric.com/sms).
  assert.deepEqual(encodeSubmit({ number: '+46708251358', text: 'hellohello' }), [
    { pdu: '0011000B916407281553F80000AA0AE8329BFD4697D9EC37', length: 23 },
  ]);
});

test('the reference SMS-DELIVER vector: "How are you?" from +31641600986', () => {
  const sms = decodeDeliver(
    '07911326040000F0040B911346610089F60000208062917314080CC8F71D14969741F977FD07',
  );
  assert.equal(sms.sender, '+31641600986');
  assert.equal(sms.text, 'How are you?');
  assert.equal(sms.concatenation, null);
  // 2002-08-26 19:37:41. Its zone octet 0x08 has the sign bit and zero
  // quarters (TS 23.040 §9.2.3.11: the tens digit, with the sign, is in the
  // low nibble), so UTC: the "+2 h" some tutorials read is a misreading.
  assert.equal(new Date(sms.timestamp).toISOString(), '2002-08-26T19:37:41.000Z');
});

test('a national number is sent with the "unknown" type, digits swapped', () => {
  const [{ pdu }] = encodeSubmit({ number: '0639980012', text: 'x' });
  assert.match(pdu, /^0011000A816093890021/);
  assert.equal(readSubmit(pdu).number, '0639980012');
});

test('GSM alphabet: French accents of the table stay 7-bit, the extension costs two', () => {
  assert.equal(planText('é è ù à ì ò Ç É ß Ñ ü').encoding, 'gsm7');
  const euro = planText('€'.repeat(80));
  assert.equal(euro.encoding, 'gsm7');
  assert.equal(euro.parts, 1, '80 euros = 160 septets');
  assert.equal(planText('€'.repeat(81)).parts, 2);
  for (const text of ['{}', '[x]', '~|\\^']) {
    const [{ pdu }] = encodeSubmit({ number: '+33639980012', text });
    assert.equal(readSubmit(pdu).text, text);
  }
});

test('a character outside the GSM alphabet switches the whole text to UCS2', () => {
  for (const text of ['Fête de Noël', 'ça', 'Œuvre', 'Привет', 'Bonne année 🎉']) {
    const plan = planText(text);
    assert.equal(plan.encoding, 'ucs2', text);
    const [{ pdu }] = encodeSubmit({ number: '+33639980012', text });
    const read = readSubmit(pdu);
    assert.equal(read.encoding, 'ucs2');
    assert.equal(read.text, text);
  }
});

test('one SMS up to 160 GSM characters or 70 UCS2, then parts of 153 / 67', () => {
  assert.equal(planText('a'.repeat(160)).parts, 1);
  assert.equal(planText('a'.repeat(161)).parts, 2);
  assert.equal(planText('a'.repeat(306)).parts, 2);
  assert.equal(planText('a'.repeat(307)).parts, 3);
  assert.equal(planText('ê'.repeat(70)).parts, 1);
  assert.equal(planText('ê'.repeat(71)).parts, 2);
  assert.equal(planText('ê'.repeat(134)).parts, 2);
  assert.equal(planText('ê'.repeat(135)).parts, 3);
});

test('a long accented message: parts numbered, same reference, text rebuilt', () => {
  const text = 'Alerte : la température du congélateur dépasse −10 °C ! '.repeat(4);
  const parts = encodeSubmit({ number: '+33639980012', text, reference: 200 });
  assert.equal(parts.length, 4);
  const read = parts.map(({ pdu }) => readSubmit(pdu));
  read.forEach((part, index) => {
    assert.deepEqual(part.concatenation, { reference: 200, total: 4, index: index + 1 });
    assert.ok(part.text.length <= 67);
  });
  assert.equal(read.map((part) => part.text).join(''), text);
  // The length announced to AT+CMGS is the PDU without its service centre octet.
  for (const { pdu, length } of parts) {
    assert.equal(pdu.length / 2 - 1, length);
  }
});

test('a long 7-bit message: the header and its fill bit leave 153 septets per part', () => {
  const text = `${'0123456789'.repeat(15)}abc${'€'.repeat(3)}xyz`;
  const parts = encodeSubmit({ number: '+33639980012', text, reference: 9 });
  assert.equal(parts.length, 2);
  const read = parts.map(({ pdu }) => readSubmit(pdu));
  assert.equal(read[0].text, `${'0123456789'.repeat(15)}abc`);
  assert.equal(read.map((part) => part.text).join(''), text);
});

test('an escape pair and an emoji are never cut between two parts', () => {
  const gsm = `${'a'.repeat(152)}€${'b'.repeat(10)}`;
  const read = encodeSubmit({ number: '+33639980012', text: gsm }).map(({ pdu }) =>
    readSubmit(pdu),
  );
  assert.equal(read[0].text, 'a'.repeat(152));
  assert.equal(read[1].text, `€${'b'.repeat(10)}`);
  const ucs = `${'é'.repeat(66)}😀z`;
  const parts = encodeSubmit({ number: '+33639980012', text: `${ucs}${'é'.repeat(10)}` });
  const texts = parts.map(({ pdu }) => readSubmit(pdu).text);
  assert.equal(texts[0], 'é'.repeat(66));
  assert.ok(texts[1].startsWith('😀z'));
});

test('beyond ten SMS, an empty text or a bad number: refused', () => {
  assert.throws(
    () => encodeSubmit({ number: '+33639980012', text: 'a'.repeat(153 * MAX_PARTS + 1) }),
    (err) => err instanceof PduError && err.kind === 'too_long',
  );
  assert.equal(
    encodeSubmit({ number: '+33639980012', text: 'a'.repeat(153 * MAX_PARTS) }).length,
    MAX_PARTS,
  );
  assert.throws(() => encodeSubmit({ number: '+33639980012', text: '' }), PduError);
  assert.throws(() => encodeSubmit({ number: 'AMELI', text: 'x' }), PduError);
});

test('an alphanumeric sender (a service) is read as its name', () => {
  const [pdu] = deliverPdus({
    submits: encodeSubmit({ number: '+1', text: 'Votre code : 123456' }),
    sender: 'AMELI',
    at: Date.UTC(2026, 9, 12, 8, 0, 0),
  });
  const sms = decodeDeliver(pdu);
  assert.equal(sms.sender, 'AMELI');
  assert.equal(sms.text, 'Votre code : 123456');
  assert.equal(sms.timestamp, Date.UTC(2026, 9, 12, 8, 0, 0));
});

test('a 16-bit concatenation reference and a negative time zone are understood', () => {
  // SMS-DELIVER with UDHI, UDH 08 04 1234 02 01, UCS2 "Hé", sent 2026-01-31 23:59:00 UTC-5.
  const sms = decodeDeliver(
    '0040' + // no service centre, SMS-DELIVER + UDHI
      '0B913336990810F2' + // +33639980012
      '0008' + // PID, UCS2
      '62101332950020'.replace(/20$/, '0A') + // 26-01-31 23:59:00, zone -20 quarters
      '0B' + // UDL: 7 header octets (with its length) + 4 text octets
      '06080412340201' +
      '004800E9',
  );
  assert.equal(sms.sender, '+33639980012');
  assert.equal(sms.text, 'Hé');
  assert.deepEqual(sms.concatenation, { reference: 0x1234, total: 2, index: 1 });
  assert.equal(new Date(sms.timestamp).toISOString(), '2026-02-01T04:59:00.000Z');
});

test('a status report, a truncated PDU or garbage throw a PduError', () => {
  assert.throws(
    () => decodeDeliver('0006'),
    (err) => err instanceof PduError,
  );
  assert.throws(
    () => decodeDeliver('0002000B913336990810F2'),
    (err) => err.kind === 'not_deliver',
  );
  assert.throws(() => decodeDeliver('07911326040000F0040B9113'), PduError);
  assert.throws(() => decodeDeliver('xyz'), PduError);
});

test('an 8-bit SMS is read as Latin-1 rather than refused', () => {
  const sms = decodeDeliver(
    '0004' + '0B913336990810F2' + '0004' + '62012000000000' + '03' + '414243',
  );
  assert.equal(sms.text, 'ABC');
});
