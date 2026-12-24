// -----------------------------------------------------------------------------
// The AT command channel (ITU-T V.250, 3GPP TS 27.007 / 27.005) over a byte
// stream: the TCP socket of the serial-to-network bridge (ser2net, socat…)
// the modem is plugged into.
//
//   - One command at a time, in order: a modem never interleaves two
//     answers. Each waits for its final result code (OK, ERROR, +CME ERROR,
//     +CMS ERROR, NO CARRIER…) or a timeout.
//   - AT+CMGS waits for the "> " prompt, then sends the PDU and Ctrl-Z; on a
//     timeout, ESC cancels the message so the modem leaves the prompt.
//   - Unsolicited result codes (RING, +CLIP with a number, +CMTI, +CMT and
//     its PDU line, NO CARRIER outside a dial, Huawei "^" reports) can
//     arrive at any moment, even in the middle of an answer: they are
//     emitted as 'urc' events and never mixed into the answer.
//   - The echo of a command (before ATE0 took effect) is dropped.
// -----------------------------------------------------------------------------

import { EventEmitter } from 'node:events';

export const DEFAULT_TIMEOUT_MS = 10_000;

export class AtError extends Error {
  /**
   * @param {string} message
   * @param {object} details
   * @param {'error'|'cme'|'cms'|'timeout'|'closed'|'result'} details.kind
   * @param {number|null} [details.code] the +CME / +CMS error number
   * @param {string} [details.command]
   */
  constructor(message, { kind, code = null, command = '' }) {
    super(message);
    this.name = 'AtError';
    this.kind = kind;
    this.code = code;
    this.command = command;
  }
}

// Final result codes of a command.
const FINAL_OK = /^OK$/;
const FINAL_ERROR = /^(?:ERROR|COMMAND NOT SUPPORT|TOO MANY PARAMETERS)$/;
const FINAL_CME = /^\+CME ERROR:\s*(.*)$/;
const FINAL_CMS = /^\+CMS ERROR:\s*(.*)$/;
const FINAL_CALL = /^(?:NO CARRIER|BUSY|NO ANSWER|NO DIALTONE)$/;

/**
 * Whether a line is an unsolicited report, never part of an answer. +CLIP
 * is one only with a quoted number: "+CLIP: 0,1" answers AT+CLIP?.
 */
export function isUnsolicited(line) {
  return (
    line === 'RING' ||
    line.startsWith('+CRING:') ||
    /^\+CLIP:\s*"/.test(line) ||
    line.startsWith('+CMTI:') ||
    line.startsWith('+CMT:') ||
    line.startsWith('+CDSI:') ||
    line.startsWith('^') ||
    /^(?:RDY|\+CFUN: 1|\+CPIN: NOT READY|Call Ready|SMS Ready|PB DONE)$/.test(line)
  );
}

export class AtChannel extends EventEmitter {
  /**
   * @param {import('node:stream').Duplex} stream connected byte stream
   * @param {object} [options]
   * @param {number} [options.timeoutMs] default command timeout
   */
  constructor(stream, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    super();
    this.stream = stream;
    this.timeoutMs = timeoutMs;
    this.buffer = '';
    this.queue = Promise.resolve();
    this.current = null;
    this.expectPduLine = false;
    this.closed = false;
    stream.on('data', (chunk) => this.receive(chunk));
    const onEnd = () => this.close(new AtError('Connection closed', { kind: 'closed' }));
    stream.on('end', onEnd);
    stream.on('close', onEnd);
    stream.on('error', (err) =>
      this.close(new AtError(`Connection error: ${err.message}`, { kind: 'closed' })),
    );
  }

  /** The stream ended: fail the command in progress and the next ones. */
  close(error) {
    if (this.closed) {
      return;
    }
    this.closed = true;
    const current = this.current;
    if (current) {
      // Closed after the PDU of AT+CMGS went out: it may have been sent.
      const own = Object.assign(
        new AtError(error.message, { kind: error.kind, command: current.label }),
        {
          payloadSent: current.payload !== undefined && !current.waitingPrompt,
        },
      );
      current.fail(own);
    }
    this.emit('close', error);
  }

  /** Close the stream on our side. */
  destroy() {
    this.close(new AtError('Connection closed', { kind: 'closed' }));
    this.stream.destroy();
  }

  receive(chunk) {
    this.buffer += chunk.toString('latin1');
    for (;;) {
      const end = this.buffer.search(/\r\n|\n|\r/);
      if (end < 0) {
        // The prompt of AT+CMGS has no line end: checked once the complete
        // lines before it (a RING, a +CMTI…) are handled.
        if (this.current?.waitingPrompt && /^> ?$/.test(this.buffer)) {
          this.buffer = '';
          this.current.onPrompt();
        }
        return;
      }
      const line = this.buffer.slice(0, end).trim();
      const separator = this.buffer.slice(end).match(/^(\r\n|\n|\r)/)[0];
      this.buffer = this.buffer.slice(end + separator.length);
      if (line) {
        this.line(line);
      }
    }
  }

  /** Bytes written as they are (ESC to leave a prompt left by a previous run). */
  write(raw) {
    if (!this.closed) {
      this.stream.write(raw);
    }
  }

  line(line) {
    if (this.expectPduLine) {
      // The PDU that follows a +CMT report.
      this.expectPduLine = false;
      this.emit('urc', { line: '+CMT-PDU', pdu: line });
      return;
    }
    const current = this.current;
    if (line.startsWith('+CMT:')) {
      this.expectPduLine = true;
      return;
    }
    if (isUnsolicited(line)) {
      this.emit('urc', { line });
      return;
    }
    if (!current) {
      if (line === 'NO CARRIER') {
        this.emit('urc', { line }); // the caller hung up
      }
      return; // a stray line: nothing waits for it
    }
    if (line === current.command) {
      return; // echo
    }
    if (FINAL_OK.test(line)) {
      current.done();
      return;
    }
    let match;
    if (FINAL_ERROR.test(line)) {
      current.fail(
        new AtError(`${current.label}: ${line}`, { kind: 'error', command: current.label }),
      );
    } else if ((match = line.match(FINAL_CME))) {
      current.fail(errorWithCode('cme', match[1], current.label));
    } else if ((match = line.match(FINAL_CMS))) {
      current.fail(errorWithCode('cms', match[1], current.label));
    } else if (FINAL_CALL.test(line)) {
      if (current.command.startsWith('ATD')) {
        current.fail(
          new AtError(`${current.label}: ${line}`, { kind: 'result', command: current.label }),
        );
      } else {
        this.emit('urc', { line });
      }
    } else {
      current.lines.push(line);
    }
  }

  /**
   * Run one command.
   * @param {string} command `AT+CSQ`
   * @param {object} [options]
   * @param {number} [options.timeoutMs]
   * @param {string} [options.payload] sent after the "> " prompt, then Ctrl-Z
   * @returns {Promise<string[]>} the answer lines, without echo nor result code
   */
  send(command, { timeoutMs = this.timeoutMs, payload } = {}) {
    const run = () => this.run(command, timeoutMs, payload);
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }

  run(command, timeoutMs, payload) {
    const label = redact(command);
    if (this.closed) {
      return Promise.reject(new AtError('Connection closed', { kind: 'closed', command: label }));
    }
    return new Promise((resolve, reject) => {
      const entry = {
        command,
        label,
        payload,
        lines: [],
        waitingPrompt: payload !== undefined,
        settled: false,
        done: () => finish(() => resolve(entry.lines)),
        fail: (error) => finish(() => reject(error)),
        onPrompt: () => {
          entry.waitingPrompt = false;
          this.stream.write(`${payload}\x1a`);
        },
      };
      const timer = setTimeout(() => {
        const pastPrompt = payload !== undefined && !entry.waitingPrompt;
        if (payload !== undefined && !pastPrompt) {
          this.write('\x1b'); // leave the prompt
        }
        const error = new AtError(`${label}: no answer`, { kind: 'timeout', command: label });
        // The PDU went out: the SMS may have been sent all the same.
        error.payloadSent = pastPrompt;
        entry.fail(error);
      }, timeoutMs);
      const finish = (settle) => {
        if (entry.settled) {
          return;
        }
        entry.settled = true;
        clearTimeout(timer);
        if (this.current === entry) {
          this.current = null;
        }
        settle();
      };
      this.current = entry;
      this.stream.write(`${command}\r`);
    });
  }
}

/** A command as it may appear in a log: never the PIN of AT+CPIN. */
export const redact = (command) => command.replace(/^(AT\+CPIN=).*/i, '$1***');

function errorWithCode(kind, raw, command) {
  const code = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : null;
  return new AtError(`${command}: +${kind.toUpperCase()} ERROR: ${raw}`, { kind, code, command });
}
