// -----------------------------------------------------------------------------
// The AT channel: one command at a time, final result codes, numeric errors,
// the "> " prompt of AT+CMGS, echo, and the unsolicited reports that arrive
// in the middle of an answer.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duplexPair } from 'node:stream';
import { AtChannel, AtError, isUnsolicited } from '../src/modem/at.js';
import { callerOf, fields, signalOf } from '../src/modem/modem.js';

/** A channel and the modem side of its stream, answering with `script`. */
function rig(script, options) {
  const [ours, theirs] = duplexPair();
  const channel = new AtChannel(ours, { timeoutMs: 100, ...options });
  const received = [];
  const urcs = [];
  channel.on('urc', (urc) => urcs.push(urc));
  theirs.on('data', (chunk) => {
    const text = chunk.toString('latin1');
    received.push(text);
    const answer = script(text);
    if (answer) {
      theirs.write(answer);
    }
  });
  return { channel, theirs, received, urcs };
}

test('answer lines, without echo nor result code; commands in order', async () => {
  const { channel } = rig((text) =>
    text === 'AT+CSQ\r'
      ? 'AT+CSQ\r\r\n+CSQ: 18,99\r\n\r\nOK\r\n'
      : text === 'AT+COPS?\r'
        ? '\r\n+COPS: 0,0,"Example Mobile",7\r\n\r\nOK\r\n'
        : null,
  );
  const [csq, cops] = await Promise.all([channel.send('AT+CSQ'), channel.send('AT+COPS?')]);
  assert.deepEqual(csq, ['+CSQ: 18,99']);
  assert.deepEqual(cops, ['+COPS: 0,0,"Example Mobile",7']);
});

test('+CME and +CMS errors carry their number, ERROR its kind', async () => {
  const { channel } = rig((text) =>
    text.startsWith('AT+CPIN')
      ? '\r\n+CME ERROR: 10\r\n'
      : text.startsWith('AT+CMGS')
        ? '\r\n+CMS ERROR: 331\r\n'
        : '\r\nERROR\r\n',
  );
  await assert.rejects(channel.send('AT+CPIN?'), { kind: 'cme', code: 10 });
  await assert.rejects(channel.send('AT+CMGS=12'), { kind: 'cms', code: 331 });
  await assert.rejects(channel.send('AT+XYZ'), { kind: 'error', code: null });
  // The channel still works after errors.
  await assert.rejects(channel.send('AT+CPIN?'), AtError);
});

test('a verbose +CME error has no number but is still an error', async () => {
  const { channel } = rig(() => '\r\n+CME ERROR: SIM not inserted\r\n');
  await assert.rejects(channel.send('AT+CPIN?'), { kind: 'cme', code: null });
});

test('unsolicited reports in the middle of an answer are set apart', async () => {
  const { channel, urcs } = rig(
    () =>
      '\r\n+CMGL: 0,1,,23\r\n\r\nRING\r\n\r\n+CLIP: "+33639980012",145,"",,"",0\r\n' +
      '0791\r\n\r\n+CMTI: "SM",3\r\n^RSSI: 12\r\nOK\r\n',
  );
  const lines = await channel.send('AT+CMGL=4');
  assert.deepEqual(lines, ['+CMGL: 0,1,,23', '0791']);
  assert.deepEqual(
    urcs.map((urc) => urc.line),
    ['RING', '+CLIP: "+33639980012",145,"",,"",0', '+CMTI: "SM",3', '^RSSI: 12'],
  );
});

test('the answer to AT+CLIP? is not mistaken for a caller id', () => {
  assert.equal(isUnsolicited('+CLIP: 1,1'), false);
  assert.equal(isUnsolicited('+CLIP: "0639980012",129'), true);
});

test('+CMT delivers its PDU on the next line', async () => {
  const { theirs, urcs } = rig(() => null);
  theirs.write(
    '\r\n+CMT: ,24\r\n07911326040000F0040B911346610089F60000208062917314080CC8F71D14969741F977FD07\r\n',
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(urcs.length, 1);
  assert.equal(urcs[0].line, '+CMT-PDU');
  assert.match(urcs[0].pdu, /^0791/);
});

test('AT+CMGS waits for the prompt, sends the PDU and Ctrl-Z', async () => {
  const { channel, received } = rig((text) =>
    text.startsWith('AT+CMGS')
      ? '\r\n> '
      : text.endsWith('\x1a')
        ? '\r\n+CMGS: 42\r\n\r\nOK\r\n'
        : null,
  );
  const lines = await channel.send('AT+CMGS=23', { payload: '0011ABCD' });
  assert.deepEqual(lines, ['+CMGS: 42']);
  assert.deepEqual(received, ['AT+CMGS=23\r', '0011ABCD\x1a']);
});

test('a prompt that never comes: timeout, and ESC to leave the prompt', async () => {
  const { channel, received } = rig(() => null);
  await assert.rejects(channel.send('AT+CMGS=23', { payload: '00' }), { kind: 'timeout' });
  assert.deepEqual(received, ['AT+CMGS=23\r', '\x1b']);
});

test('a closed stream fails the command in progress and the next ones', async () => {
  const { channel, theirs } = rig(() => null);
  const closed = [];
  channel.on('close', (err) => closed.push(err.kind));
  const pending = channel.send('AT', { timeoutMs: 5000 });
  theirs.end(); // the peer closes, as a TCP socket does
  await assert.rejects(pending, { kind: 'closed' });
  await assert.rejects(channel.send('AT'), { kind: 'closed' });
  assert.deepEqual(closed, ['closed']);
});

test('NO CARRIER outside a dial is the caller hanging up', async () => {
  const { theirs, urcs } = rig(() => null);
  theirs.write('\r\nNO CARRIER\r\n');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(urcs, [{ line: 'NO CARRIER' }]);
});

test('parsing helpers: fields, signal, caller id', () => {
  assert.deepEqual(fields('0,0,"Orange, F",7'), ['0', '0', 'Orange, F', '7']);
  assert.deepEqual(signalOf(99), { dbm: null, bars: 0 });
  assert.deepEqual(signalOf(0), { dbm: -113, bars: 0 });
  assert.deepEqual(signalOf(4), { dbm: -105, bars: 1 });
  assert.deepEqual(signalOf(20), { dbm: -73, bars: 5 });
  assert.deepEqual(signalOf(31), { dbm: -51, bars: 5 });
  assert.equal(callerOf('+CLIP: "+33639980012",145,"",,"",0'), '+33639980012');
  assert.equal(callerOf('+CLIP: "33639980012",145'), '+33639980012', 'type 145 without its +');
  assert.equal(callerOf('+CLIP: "0639980012",129,"",,"",0'), '0639980012');
  assert.equal(callerOf('+CLIP: "",128,"",,"",1'), '');
});
