// -----------------------------------------------------------------------------
// The fake AT modem of test/helpers/fakeModem.js on its standard input and
// output, so socat can put it behind a real pseudo-terminal (e2e/
// run.sh): the integration then talks to it exactly as to a USB modem shared
// by ser2net. A control port (2001) plays the outside world, one command per
// line, one JSON answer per line:
//
//   sms <sender> <text…>     an SMS arrives        call <number|hidden>  a call rings
//   network <home|none|…>    the network changes   sent                  SMS sent so far
//   commands                 AT commands received  calling               call in progress
//
// Environment: FAKE_PIN (the SIM asks for this PIN), FAKE_CONTROL_PORT.
// -----------------------------------------------------------------------------

import { createServer } from 'node:net';
import { Duplex } from 'node:stream';
import { encodeSubmit } from '../src/modem/pdu.js';
import { FakeModem, deliverPdus } from '../test/helpers/fakeModem.js';

const serial = new Duplex({
  read() {},
  write(chunk, encoding, callback) {
    process.stdout.write(chunk, callback);
  },
});
process.stdin.on('data', (chunk) => serial.push(chunk));
process.stdin.on('end', () => process.exit(0));

const modem = new FakeModem({ pin: process.env.FAKE_PIN || null });
modem.attach(serial);
let reference = 0;

const handlers = {
  sms(sender, ...words) {
    reference = (reference + 1) % 256;
    const submits = encodeSubmit({ number: '+33600000000', text: words.join(' '), reference });
    modem.storeDeliver(deliverPdus({ submits, sender, at: Date.now() }));
    return { stored: submits.length };
  },
  call(number) {
    modem.ring(number === 'hidden' ? null : number);
    return { ringing: true };
  },
  network(state) {
    modem.network = state;
    return { network: state };
  },
  sent: () => modem.sentMessages(),
  commands: () => modem.commands,
  calling: () => ({ calling: modem.calling }),
};

createServer((socket) => {
  let buffer = '';
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const [name, ...args] = buffer.slice(0, end).trim().split(' ');
      buffer = buffer.slice(end + 1);
      const handler = handlers[name];
      socket.write(`${JSON.stringify(handler ? handler(...args) : { error: name })}\n`);
    }
  });
}).listen(Number(process.env.FAKE_CONTROL_PORT || 2001));
