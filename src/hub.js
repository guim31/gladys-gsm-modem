// -----------------------------------------------------------------------------
// The modem hub: keeps one connection to the modem through its serial bridge,
// reads it on a timer of the container (the interval chosen in the
// configuration), publishes its states to Gladys when they change, turns the
// SMS and the calls it receives into scene events, and sends the SMS of the
// scene action and of the Configuration screen, under the hourly limit.
//
// Received SMS: the modem stores them on the SIM and announces them (+CMTI);
// the hub then lists the SIM (AT+CMGL), fires one event per message (the
// parts of a long message are joined first) and deletes them, so the SIM
// never fills up. The list is also read at every cycle: an announcement lost
// while the connection was down is caught up.
//
// Calls: RING and +CLIP (the caller id) are reported as they come; one call
// fires one event, with the number (empty when hidden). With "reject calls"
// on, the hub hangs up right after.
//
// Gladys never polls the device (should_poll: false): the interval goes up
// to 5 minutes, beyond the fixed list of the core scheduler, and a device
// created without polling is never polled by Gladys 5.2
// (GladysAssistant/Gladys#3198). onPoll stays as a fallback.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import { connect as netConnect } from 'node:net';
import { DEVICE_TRANSPORTS, createLogger } from '@gladysassistant/integration-sdk';
import {
  buildDevice,
  deviceIds,
  featureValues,
  isModemDevice,
  modelName,
  modemIdOf,
} from './devices.js';
import { createIssueLog } from './issues.js';
import { HourlyLimiter } from './limiter.js';
import { MAX_RECIPIENTS, maskEntry, maskNumber, parseRecipients } from './phone.js';
import { AtChannel, AtError } from './modem/at.js';
import { Modem, REGISTRATION, SIM_STATES, callerOf } from './modem/modem.js';
import { MAX_PARTS, PduError, decodeDeliver, encodeSubmit, planText } from './modem/pdu.js';
import { ActionFailure, CONNECTION_TEXT, SEND_TEXT, allLanguages, pick, timeOf } from './texts.js';

const logger = createLogger({ name: 'gsm-hub' });

export const WIDGET_KEY = 'gsm_modem';

// Scene trigger keys (manifest `scene_triggers`): permanent once published.
export const TRIGGERS = Object.freeze({
  SMS_RECEIVED: 'sms_received',
  INCOMING_CALL: 'incoming_call',
});

export const HUB_TIMINGS = {
  // Opening the TCP connection to the bridge.
  connectTimeoutMs: 5000,
  // Default timeout of an AT command; AT+CPIN and AT+CMGS wait longer.
  commandTimeoutMs: 10_000,
  pinTimeoutMs: 20_000,
  sendTimeoutMs: 60_000,
  // After the ESC that leaves a forgotten "> " prompt, before the first AT.
  escapeWaitMs: 300,
  // After a lost connection, the next attempt comes this soon (then at
  // every cycle).
  reconnectMs: 5000,
  // The SIM card needs a moment after its PIN before answering again.
  unlockDelayMs: 3000,
  // A RING is followed by its +CLIP within this delay, else the call is
  // announced without a number.
  clipWaitMs: 1500,
  // Rings this far apart are two calls (a modem rings every 3 to 6 s).
  callGapMs: 10_000,
  // The parts of a long SMS are waited for this long, then what came is
  // delivered, with "…" for the missing parts.
  partialTimeoutMs: 10 * 60_000,
  // Every state is sent again at least this often, unchanged or not: a value
  // older than 48 h shows as "no recent value" in Gladys.
  heartbeatMs: 6 * 60 * 60_000,
};

// Core bound of a scene event string.
const MAX_EVENT_TEXT = 1000;
// SMS sent by one action at most (parts × recipients).
export const MAX_SMS_PER_ACTION = 20;
// Events kept for the widget.
export const MAX_RECENT = 10;

export const EVENT_KINDS = Object.freeze({ RECEIVED: 'received', SENT: 'sent', CALL: 'call' });

/** The default seam: a TCP connection to the bridge. */
function tcpConnect({ host, port }, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('connection timed out'));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.setKeepAlive(true, 30_000);
      resolve(socket);
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

const emptySaved = () => ({
  counters: { sent: 0, received: 0, calls: 0 },
  limiter: [],
  recent: [],
  // Fingerprints of the PINs typed without the SIM confirming them: never
  // typed again (three refusals lock the SIM behind its PUK).
  triedPins: [],
  salt: randomBytes(16).toString('hex'),
  // The device id first computed at each bridge address: it stays the same
  // when one AT+CGSN fails, or answers only later.
  modemIds: {},
});

const MAX_TRIED_PINS = 5;

function readSaved(raw) {
  const saved = emptySaved();
  const count = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);
  if (raw && typeof raw === 'object') {
    for (const key of Object.keys(saved.counters)) {
      saved.counters[key] = count(raw.counters?.[key]);
    }
    saved.limiter = Array.isArray(raw.limiter) ? raw.limiter : [];
    saved.recent = Array.isArray(raw.recent)
      ? raw.recent
          .filter(
            (event) =>
              Object.values(EVENT_KINDS).includes(event?.kind) && Number.isFinite(event.at),
          )
          .slice(0, MAX_RECENT)
      : [];
    saved.triedPins = Array.isArray(raw.triedPins)
      ? raw.triedPins.filter((entry) => typeof entry === 'string').slice(-MAX_TRIED_PINS)
      : [];
    if (typeof raw.salt === 'string' && raw.salt.length >= 16) {
      saved.salt = raw.salt;
    }
    if (raw.modemIds && typeof raw.modemIds === 'object') {
      for (const [key, value] of Object.entries(raw.modemIds)) {
        if (typeof value === 'string' && /^[A-Za-z0-9.-]{1,80}$/.test(value)) {
          saved.modemIds[key] = value;
        }
      }
    }
  }
  return saved;
}

/** A PIN is remembered as a salted hash: never the PIN itself in /data. */
const pinFingerprint = (salt, pin) => createHash('sha256').update(`${salt}:${pin}`).digest('hex');

// Reports of a modem that just started (again): its settings are lost. Not
// "Call Ready", "SMS Ready" nor "PB DONE": SIMCom modems also send them right
// after the PIN is typed.
const BOOT_REPORTS = new Set(['RDY', '+CFUN: 1']);

/** The connection is down: ends the cycle (the reason is in hub.link). */
class LinkDown extends Error {}

const addressText = (address) =>
  address.host.includes(':')
    ? `[${address.host}]:${address.port}`
    : `${address.host}:${address.port}`;

export class ModemHub {
  /**
   * @param {object} options
   * @param {object} options.gladys GladysIntegration (or the SDK's fake Gladys)
   * @param {object} options.store persistence (src/store.js)
   * @param {Function} [options.connect] `(address, timeoutMs) => Promise<Duplex>` (tests: a fake modem)
   * @param {boolean} [options.timers] periodic timer (off in tests)
   * @param {object} [options.timings] HUB_TIMINGS overrides
   * @param {() => number} [options.now]
   */
  constructor({ gladys, store, connect, timers = true, timings, now }) {
    this.gladys = gladys;
    this.store = store;
    this.connect = connect ?? tcpConnect;
    this.timersEnabled = timers;
    this.timings = { ...HUB_TIMINGS, ...timings };
    this.now = now ?? (() => Date.now());
    this.issues = createIssueLog(logger);
    this.config = null;
    this.saved = emptySaved();
    this.limiter = new HourlyLimiter({ now: this.now });
    this.resetModem();
    this.devicesKey = null;
    this.transportKey = null;
    this.connectionKey = null;
    this.lastRefreshAt = 0;
    this.refreshing = null;
    this.inboxRun = null;
    this.inboxAgain = false;
    this.timer = null;
    this.reconnectTimer = null;
    this.stopped = false;
    this.reference = Math.floor(Math.random() * 256);
  }

  /** Forget everything known about the modem (new address, lost link). */
  resetModem() {
    // Forgotten before being closed: its 'close' is not a lost connection.
    const channel = this.channel;
    this.channel = null;
    channel?.destroy();
    this.modem = null;
    /** null: never reached; true: the modem answers; else `{ kind }`. */
    this.link = null;
    this.identity = null;
    this.modemId = null;
    this.sim = null;
    this.smsReady = false;
    this.callerId = true;
    this.status = null;
    this.partials = new Map();
    this.delivered = [];
    this.call = null;
    clearTimeout(this.clipTimer);
    this.clipTimer = null;
  }

  // --- Lifecycle -------------------------------------------------------------

  async start(config) {
    this.saved = readSaved(await this.store.load());
    this.limiter = new HourlyLimiter({ now: this.now, entries: this.saved.limiter });
    await this.reconfigure(config);
  }

  /** Gladys reconnected (it restarted): send everything again. */
  async resync(config) {
    this.gladys.forgetPublishedStates();
    this.devicesKey = null;
    this.transportKey = null;
    this.connectionKey = null;
    await this.reconfigure(config);
  }

  async reconfigure(config) {
    const previous = this.config;
    this.config = config;
    const sameModem =
      previous &&
      JSON.stringify(previous.address) === JSON.stringify(config.address) &&
      previous.pin === config.pin;
    if (!sameModem) {
      this.resetModem();
      this.issues.clear();
    }
    this.devicesKey = null; // the names follow the language
    await this.refresh({ force: true });
    this.schedule();
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.reconnectTimer);
    this.timer = null;
    await this.refreshing?.catch(() => {});
    await this.inboxRun?.catch(() => {});
    this.resetModem();
    this.save();
    await this.store.flush();
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.timersEnabled || this.stopped || !this.config?.address) {
      return;
    }
    this.timer = setTimeout(async () => {
      this.timer = null;
      try {
        await this.refresh();
      } catch (err) {
        this.issues.fail('cycle', `Refresh cycle failed (${err.message})`, 'error');
      } finally {
        this.schedule();
      }
    }, this.config.pollIntervalMs);
  }

  save() {
    this.saved.limiter = this.limiter.toJSON();
    this.store.save(this.saved);
  }

  // --- Reading the modem -------------------------------------------------------

  /**
   * One cycle. Concurrent calls share the cycle in progress; without `force`,
   * a cycle less than `minGap` periods after the previous one is skipped (the
   * core's onPoll arriving just after the timer).
   */
  async refresh({ force = false, minGap = 0.5 } = {}) {
    if (this.refreshing) {
      if (!force) {
        await this.refreshing.catch(() => {});
        return;
      }
      // Forced while a cycle runs: one more cycle after it, shared by every
      // forced caller (never two cycles, never two connections).
      this.followUp ??= this.refreshing
        .catch(() => {})
        .then(() => {
          this.followUp = null;
          return this.refresh({ force: true });
        });
      return this.followUp;
    }
    if (!force && this.now() - this.lastRefreshAt < this.config.pollIntervalMs * minGap) {
      logger.debug('Refreshed moments ago: skipped');
      return;
    }
    this.lastRefreshAt = this.now();
    this.refreshing = this.cycle().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  /** The core's onPoll (fallback): refresh unless the timer just did. */
  async pollDevice() {
    await this.refresh({ minGap: 0.9 });
  }

  async cycle() {
    if (this.stopped) {
      return;
    }
    const before = this.widgetKey();
    if (this.config.address && !this.config.pinProblem) {
      try {
        await this.ensureConnected();
        // The same modem for the whole cycle: a restart report or a lost
        // link may drop this.modem between two commands.
        const modem = this.modem;
        await this.readSim(modem);
        this.status = await modem.status();
        if (this.sim === SIM_STATES.READY && this.smsReady) {
          await this.readInbox();
        }
        this.issues.ok('at-error', 'The modem accepts the commands again');
      } catch (err) {
        if (!(err instanceof LinkDown)) {
          this.atFailure(err);
        }
      }
    }
    await this.publishAll();
    if (this.widgetKey() !== before) {
      this.gladys.requestWidgetRefresh(WIDGET_KEY);
    }
  }

  async publishAll() {
    await this.publishDevices();
    await this.publishStates();
    await this.publishTransports();
    await this.publishConnectionStatus();
    this.save();
  }

  /** What the widget shows, to ask for a refresh only when it changed. */
  widgetKey() {
    return JSON.stringify([this.link === true, this.sim, this.status, this.saved.recent[0]?.at]);
  }

  /** Open the connection and greet the modem, unless already done. */
  async ensureConnected() {
    if (this.channel && !this.channel.closed) {
      return;
    }
    const address = this.config.address;
    const where = addressText(address);
    let stream;
    try {
      stream = await this.connect(address, this.timings.connectTimeoutMs);
    } catch (err) {
      this.link = { kind: 'unreachable' };
      this.issues.fail('link', `Cannot reach the serial bridge at ${where} (${err.message})`);
      throw new LinkDown();
    }
    const channel = new AtChannel(stream, { timeoutMs: this.timings.commandTimeoutMs });
    const modem = new Modem(channel, {
      pinTimeoutMs: this.timings.pinTimeoutMs,
      sendTimeoutMs: this.timings.sendTimeoutMs,
      escapeWaitMs: this.timings.escapeWaitMs,
    });
    channel.on('urc', (urc) => this.onUrc(urc));
    channel.on('close', () => this.onClose(channel));
    this.channel = channel;
    this.modem = modem;
    try {
      await modem.handshake();
      this.identity = await modem.identify();
    } catch (err) {
      if (!(err instanceof AtError)) {
        throw err;
      }
      this.link = { kind: 'no_answer' };
      this.issues.fail(
        'link',
        `The serial bridge at ${where} answers, the modem does not (${err.message})`,
      );
      this.dropChannel();
      throw new LinkDown();
    }
    // The first identity computed for this address stays: a failed AT+CGSN
    // (or one that answers only later) must not make another device.
    const key = addressText(address);
    this.saved.modemIds[key] ??= modemIdOf(this.identity, address);
    this.modemId = this.saved.modemIds[key];
    this.smsReady = false;
    const wasDown = this.issues.has('link');
    this.link = true;
    if (wasDown) {
      this.issues.ok('link', `The modem answers again at ${where}`);
    } else {
      logger.info(
        `Connected to the modem ${modelName(this.identity) || '(unknown model)'} at ${where}`,
      );
    }
  }

  dropChannel() {
    const channel = this.channel;
    this.channel = null;
    this.modem = null;
    this.smsReady = false;
    channel?.destroy();
  }

  /** The connection closed under us: say it once, try again soon. */
  onClose(channel) {
    if (channel !== this.channel || this.stopped) {
      return;
    }
    this.channel = null;
    this.modem = null;
    this.smsReady = false;
    this.link = { kind: 'unreachable' };
    this.issues.fail('link', 'Connection to the serial bridge lost');
    this.publishAll().catch(() => {});
    this.reconnectSoon();
  }

  reconnectSoon() {
    if (this.timersEnabled && !this.reconnectTimer && !this.stopped) {
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (!this.stopped) {
          this.refresh({ force: true }).catch(() => {});
        }
      }, this.timings.reconnectMs);
    }
  }

  /**
   * An AT command failed. Closed or timed out: the link is unusable (a late
   * answer would be taken for the next command's), so it is dropped and
   * opened again. Any other error is the modem refusing one command.
   */
  atFailure(err) {
    if (!(err instanceof AtError)) {
      throw err;
    }
    if (['closed', 'timeout'].includes(err.kind)) {
      this.linkLost(err);
    } else {
      this.issues.fail('at-error', `The modem refused a command (${err.message})`);
    }
  }

  /** The modem restarted: its settings are gone, greet it again. */
  onBoot(line) {
    if (!this.channel) {
      return;
    }
    logger.info(`The modem restarted (${line}): setting it up again`);
    this.dropChannel();
    this.link = { kind: 'no_answer' };
    this.reconnectSoon();
  }

  linkLost(err) {
    if (err.kind === 'closed') {
      this.link = { kind: 'unreachable' };
      this.issues.fail('link', 'Connection to the serial bridge lost');
    } else {
      this.link = { kind: 'no_answer' };
      this.issues.fail('link', `The modem stopped answering (${err.message})`);
    }
    this.dropChannel();
  }

  /** "Try the PIN again": the user says the PIN may be typed once more. */
  async retryPin() {
    this.saved.triedPins = [];
    this.save();
    await this.store.flush();
    logger.info('PIN may be tried again (Configuration screen)');
    await this.refresh({ force: true });
  }

  /** Whether this PIN was typed without the SIM confirming it. */
  pinTried(pin) {
    return this.saved.triedPins.includes(pinFingerprint(this.saved.salt, pin));
  }

  /**
   * The SIM state; the PIN typed once when the SIM asks for it. The PIN is
   * marked as tried, on disk, BEFORE it is typed, and only cleared once the
   * SIM reads ready: a refusal, a lost answer or a crash in between never
   * lead to typing it again.
   */
  async readSim(modem) {
    let sim = await modem.simState();
    if (sim === SIM_STATES.PIN && this.config.pin && !this.pinTried(this.config.pin)) {
      const fingerprint = pinFingerprint(this.saved.salt, this.config.pin);
      this.saved.triedPins = [...this.saved.triedPins, fingerprint].slice(-MAX_TRIED_PINS);
      this.save();
      if (!(await this.store.flush())) {
        // Not on disk: a restart would type it again. Better not type it.
        this.saved.triedPins = this.saved.triedPins.filter((entry) => entry !== fingerprint);
        this.issues.fail('pin-store', 'PIN not typed: /data cannot be written', 'error');
        this.sim = sim;
        return;
      }
      const result = await modem.unlock(this.config.pin);
      if (result === 'ok') {
        logger.info('SIM card unlocked with the PIN of the configuration');
        await new Promise((resolve) => setTimeout(resolve, this.timings.unlockDelayMs));
      } else if (result === 'busy') {
        // Not processed by the SIM: may be typed at the next cycle.
        this.saved.triedPins = this.saved.triedPins.filter((entry) => entry !== fingerprint);
      } else {
        logger.error(
          'PIN refused by the SIM card: not typed again until the PIN of the configuration is corrected',
        );
      }
      sim = await modem.simState();
    }
    if (sim === SIM_STATES.MISSING && this.saved.triedPins.length > 0) {
      // The card was taken out (unlocked in a phone…): its PIN may be tried.
      this.saved.triedPins = [];
      this.save();
    }
    if (sim === SIM_STATES.READY && this.saved.triedPins.length > 0) {
      this.saved.triedPins = [];
      this.save();
    }
    if (sim !== this.sim && this.sim !== null) {
      logger.info(`SIM card: ${sim}`);
    }
    this.sim = sim;
    if (sim === SIM_STATES.READY && !this.smsReady) {
      try {
        const { callerId } = await modem.prepareSms();
        this.callerId = callerId;
        this.smsReady = true;
        this.issues.ok('sms-setup', 'SMS ready on the modem');
      } catch (err) {
        if (!(err instanceof AtError) || ['closed', 'timeout'].includes(err.kind)) {
          throw err;
        }
        // Often "SIM busy" for a few seconds after boot: next cycle.
        this.issues.fail('sms-setup', `The modem refused the SMS settings (${err.message})`);
      }
    }
  }

  // --- Received SMS --------------------------------------------------------------

  /**
   * Read the SMS stored on the SIM, fire their events, delete them. One read
   * at a time: an announcement during a read asks for another one after it.
   * @returns {Promise<number>} messages delivered
   */
  async readInbox() {
    if (this.inboxRun) {
      this.inboxAgain = true;
      return this.inboxRun.then(() => 0);
    }
    this.inboxRun = (async () => {
      let delivered = 0;
      do {
        this.inboxAgain = false;
        delivered += await this.readInboxOnce();
      } while (this.inboxAgain && this.modem);
      return delivered;
    })().finally(() => {
      this.inboxRun = null;
    });
    return this.inboxRun;
  }

  async readInboxOnce() {
    const modem = this.modem;
    if (!modem) {
      return 0;
    }
    let delivered = 0;
    const listed = await modem.inbox();
    // Listing turns every unread SMS into read (TS 27.005): all of them fire
    // first, then all are deleted, so a link lost during the deletes never
    // leaves an SMS that would be deleted unannounced at the next read. Only
    // the SMS received unread fire a scene: the ones already read (stored
    // before the integration) and the stored outgoing ones are just deleted,
    // so the SIM never fills up. A short memory of the PDUs delivered guards
    // against a modem that keeps them "unread" after a refused delete.
    for (const { index, stat, pdu } of listed) {
      const fingerprint = createHash('sha1').update(pdu).digest('hex');
      if (stat !== 0 || this.delivered.includes(fingerprint)) {
        continue;
      }
      let sms = null;
      try {
        sms = decodeDeliver(pdu);
      } catch (err) {
        if (!(err instanceof PduError)) {
          throw err;
        }
        // A status report or a coding we cannot read: deleted all the same.
        logger.warn(`SMS ${index} cannot be read (${err.message}): deleted`);
      }
      if (sms) {
        this.delivered = [...this.delivered, fingerprint].slice(-50);
        delivered += await this.collect(sms);
      }
    }
    for (const { index } of listed) {
      try {
        await modem.remove(index);
        this.issues.ok('delete');
      } catch (err) {
        if (!(err instanceof AtError) || ['closed', 'timeout'].includes(err.kind)) {
          throw err;
        }
        this.issues.fail('delete', `The modem refused to delete SMS ${index} (${err.message})`);
      }
    }
    delivered += await this.expirePartials();
    return delivered;
  }

  /** One SMS or one part of a long one. */
  async collect(sms) {
    const parts = sms.concatenation;
    if (!parts || parts.total <= 1) {
      await this.deliver(sms.sender, sms.text, sms.timestamp);
      return 1;
    }
    const key = `${sms.sender}|${parts.reference}|${parts.total}`;
    const entry = this.partials.get(key) ?? { firstAt: this.now(), parts: new Map(), sms };
    entry.parts.set(parts.index, sms.text);
    this.partials.set(key, entry);
    if (entry.parts.size < parts.total) {
      return 0;
    }
    this.partials.delete(key);
    await this.deliver(sms.sender, this.joinParts(entry, parts.total), entry.sms.timestamp);
    return 1;
  }

  joinParts(entry, total) {
    let text = '';
    for (let index = 1; index <= total; index += 1) {
      text += entry.parts.get(index) ?? '…';
    }
    return text;
  }

  async expirePartials() {
    let delivered = 0;
    for (const [key, entry] of this.partials) {
      if (this.now() - entry.firstAt >= this.timings.partialTimeoutMs) {
        this.partials.delete(key);
        const total = entry.sms.concatenation.total;
        logger.debug(`Long SMS incomplete after the wait: ${entry.parts.size} of ${total} parts`);
        await this.deliver(entry.sms.sender, this.joinParts(entry, total), entry.sms.timestamp);
        delivered += 1;
      }
    }
    return delivered;
  }

  async deliver(sender, text, timestamp) {
    // Neither the number nor the text at info.
    logger.debug(`SMS received from ${maskNumber(sender)}`);
    this.saved.counters.received += 1;
    this.remember({ kind: EVENT_KINDS.RECEIVED, who: maskNumber(sender) });
    await this.fire(TRIGGERS.SMS_RECEIVED, {
      sender,
      message: text.slice(0, MAX_EVENT_TEXT),
      received_at: new Date(timestamp ?? this.now()).toISOString(),
    });
  }

  remember(event) {
    this.saved.recent.unshift({ at: this.now(), ...event });
    this.saved.recent.length = Math.min(this.saved.recent.length, MAX_RECENT);
  }

  async fire(key, data) {
    try {
      await this.gladys.publishSceneEvent(key, data);
      this.issues.ok('scene-event');
    } catch (err) {
      this.issues.fail('scene-event', `Scene event ${key} refused: ${err.message}`);
    }
  }

  // --- Unsolicited reports -------------------------------------------------------

  onUrc({ line, pdu }) {
    if (line.startsWith('+CMTI:')) {
      this.afterEvent(() => this.readInbox());
    } else if (line === '+CMT-PDU') {
      // A modem that delivers SMS directly instead of storing them.
      this.afterEvent(async () => {
        try {
          await this.collect(decodeDeliver(pdu));
        } catch (err) {
          if (!(err instanceof PduError)) {
            throw err;
          }
          logger.warn(`SMS cannot be read (${err.message})`);
        }
      });
    } else if (line === 'RING' || line.startsWith('+CRING:')) {
      this.ringing(null);
    } else if (line.startsWith('+CLIP:')) {
      this.ringing(callerOf(line));
    } else if (line === 'NO CARRIER') {
      this.call = null;
    } else if (BOOT_REPORTS.has(line)) {
      this.onBoot(line);
    } else {
      logger.debug(`Modem report: ${line.slice(0, 40)}`);
    }
  }

  /** Run what an unsolicited report asks, then publish the counters. */
  afterEvent(work) {
    if (!this.modem || this.stopped) {
      return;
    }
    Promise.resolve()
      .then(work)
      .then(async () => {
        await this.publishStates();
        this.save();
        this.gladys.requestWidgetRefresh(WIDGET_KEY);
      })
      .catch((err) => {
        if (err instanceof AtError) {
          this.atFailure(err);
          this.publishAll().catch(() => {});
        } else {
          logger.error('Handling a modem report failed', err);
        }
      });
  }

  /** A RING (caller null) or a +CLIP (caller known, '' when hidden). */
  ringing(caller) {
    const now = this.now();
    if (!this.call || now - this.call.lastRing > this.timings.callGapMs) {
      this.call = { at: now, lastRing: now, caller: null, announced: false };
    }
    this.call.lastRing = now;
    if (caller !== null) {
      this.call.caller = caller;
    }
    if (this.call.announced) {
      return;
    }
    if (caller !== null || !this.callerId) {
      this.announceCall(this.call);
    } else if (!this.clipTimer) {
      const call = this.call;
      this.clipTimer = setTimeout(() => {
        this.clipTimer = null;
        if (!call.announced) {
          this.announceCall(call);
        }
      }, this.timings.clipWaitMs);
    }
  }

  announceCall(call) {
    call.announced = true;
    clearTimeout(this.clipTimer);
    this.clipTimer = null;
    const caller = call.caller ?? '';
    logger.debug(`Incoming call from ${caller ? maskNumber(caller) : 'a hidden number'}`);
    this.saved.counters.calls += 1;
    this.remember({ kind: EVENT_KINDS.CALL, who: caller ? maskNumber(caller) : '' });
    this.afterEvent(async () => {
      await this.fire(TRIGGERS.INCOMING_CALL, {
        caller,
        received_at: new Date(call.at).toISOString(),
      });
      if (this.config.rejectCalls && this.modem) {
        await this.modem.hangUp();
        this.call = null;
      }
    });
  }

  // --- Sending ---------------------------------------------------------------------

  /** Why the modem cannot send now, or null. */
  notReady() {
    const status = this.connectionStatus();
    if (!status.connected) {
      return status.message ?? CONNECTION_TEXT.unreachable;
    }
    if (!this.smsReady || !this.modem) {
      return CONNECTION_TEXT.simError;
    }
    if (this.status && ![REGISTRATION.HOME, REGISTRATION.ROAMING].includes(this.status.network)) {
      return CONNECTION_TEXT.noNetwork;
    }
    return null;
  }

  text(entry) {
    return allLanguages((language) => {
      const value = pick(SEND_TEXT, language)[entry.key];
      return typeof value === 'function' ? value(...(entry.args ?? [])) : value;
    });
  }

  refuse(key, ...args) {
    const message = this.text({ key, args });
    return new ActionFailure(message);
  }

  /**
   * Send one text to one or several numbers.
   * @returns {Promise<{ recipients: number, parts: number }>}
   */
  async send({ recipients, text, origin }) {
    const { numbers, invalid } = parseRecipients(recipients);
    if (invalid.length > 0) {
      throw this.refuse('invalid', invalid.map(maskEntry).join(', '));
    }
    if (numbers.length === 0) {
      throw this.refuse('noRecipient');
    }
    if (numbers.length > MAX_RECIPIENTS) {
      throw this.refuse('tooManyRecipients', MAX_RECIPIENTS);
    }
    // Sent as typed; only a text of blanks is refused.
    const body = typeof text === 'string' ? text : '';
    if (!body.trim()) {
      throw this.refuse('emptyText');
    }
    const plan = planText(body);
    if (plan.parts > MAX_PARTS) {
      throw this.refuse('tooLong', MAX_PARTS);
    }
    // A send blocks the modem (calls, received SMS) for 3 to 6 s per SMS,
    // and must end within the timeout of the scene action.
    if (plan.parts * numbers.length > MAX_SMS_PER_ACTION) {
      throw this.refuse('tooMany', MAX_SMS_PER_ACTION);
    }
    if (!this.modem) {
      // Not connected yet (or lost): one attempt now.
      await this.refresh({ force: true });
    }
    const problem = this.notReady();
    if (problem) {
      throw new ActionFailure(problem);
    }
    const cost = plan.parts * numbers.length;
    const check = this.limiter.check(cost, this.config.maxSmsPerHour);
    if (!check.allowed) {
      this.issues.fail(
        'limit',
        `Sending refused: limit of ${this.config.maxSmsPerHour} SMS per hour reached`,
      );
      const when = check.retryAt ? (language) => timeOf(check.retryAt, language) : null;
      throw new ActionFailure(
        allLanguages((language) =>
          pick(SEND_TEXT, language).limit(this.config.maxSmsPerHour, when ? when(language) : null),
        ),
      );
    }
    this.issues.ok('limit');
    // Reserved before the first await: concurrent sends see it.
    const reservation = this.limiter.reserve(cost);

    const modem = this.modem;
    let sentParts = 0;
    try {
      for (const number of numbers) {
        this.reference = (this.reference + 1) % 256;
        for (const pdu of encodeSubmit({ number, text: body, reference: this.reference })) {
          await modem.sendPdu(pdu);
          sentParts += 1;
        }
      }
    } catch (err) {
      if (!(err instanceof AtError)) {
        this.limiter.settle(reservation, sentParts);
        throw err;
      }
      // A part whose PDU went out before the timeout may have been sent:
      // counted, so the limit never lets more through than allowed.
      const maybe = err.payloadSent ? 1 : 0;
      this.limiter.settle(reservation, sentParts + maybe);
      this.saved.counters.sent += sentParts + maybe;
      logger.warn(`SMS not sent (${origin}): ${err.message}`);
      this.atFailure(err);
      await this.publishAll();
      const reason = err.code !== null ? `${err.kind.toUpperCase()} ${err.code}` : err.kind;
      throw this.refuse('failed', reason);
    }
    this.saved.counters.sent += sentParts;
    this.remember({
      kind: EVENT_KINDS.SENT,
      who: `${maskNumber(numbers[0])}${numbers.length > 1 ? ` +${numbers.length - 1}` : ''}`,
      parts: plan.parts,
    });
    logger.info(
      `SMS sent (${origin}) to ${numbers.length} recipient(s) (${numbers.map(maskNumber).join(', ')}), ${plan.parts} part(s) each`,
    );
    await this.publishStates();
    this.save();
    this.gladys.requestWidgetRefresh(WIDGET_KEY);
    return { recipients: numbers.length, parts: plan.parts };
  }

  /** Hang up the call ringing now. */
  async hangUp(origin) {
    const ringing = this.call && this.now() - this.call.lastRing <= this.timings.callGapMs;
    if (!ringing || !this.modem) {
      throw this.refuse('noCall');
    }
    try {
      await this.modem.hangUp();
    } catch (err) {
      this.atFailure(err);
      throw this.refuse('hangUpFailed');
    }
    this.call = null;
    logger.info(`Call hung up (${origin})`);
  }

  /** SMS sent over the last hour, and the limit. */
  usage() {
    return { used: this.limiter.used(), limit: this.config.maxSmsPerHour };
  }

  // --- Publishing to Gladys ----------------------------------------------------

  snapshot() {
    return {
      sim: this.sim,
      network: this.status?.network ?? REGISTRATION.NONE,
      operator: this.status?.operator ?? '',
      signal: this.status?.signal ?? null,
      counters: this.saved.counters,
    };
  }

  async publishDevices() {
    if (!this.modemId) {
      return; // never reached: nothing to show yet
    }
    const key = JSON.stringify([this.modemId, this.config.language, this.identity]);
    if (key === this.devicesKey) {
      return;
    }
    try {
      await this.gladys.publishDiscoveredDevices([
        buildDevice(
          this.gladys,
          { id: this.modemId, identity: this.identity },
          this.config.language,
        ),
      ]);
      this.devicesKey = key;
      this.issues.ok('devices');
    } catch (err) {
      this.issues.fail('devices', `Devices refused by Gladys: ${err.message}`);
    }
  }

  /** "Search" in the Discovery tab: read the modem, publish it again. */
  async rediscover() {
    this.devicesKey = null;
    await this.refresh({ force: true });
  }

  async publishStates() {
    if (!this.modemId || this.link !== true) {
      return;
    }
    const states = [];
    for (const { externalId, value } of featureValues(this.gladys, this.modemId, this.snapshot())) {
      if (value === null || value === undefined) {
        continue;
      }
      states.push(
        typeof value === 'object'
          ? { device_feature_external_id: externalId, text: value.text }
          : { device_feature_external_id: externalId, state: value },
      );
    }
    try {
      await this.gladys.publishChangedStates(states, { heartbeat: this.timings.heartbeatMs });
      this.issues.ok('states');
    } catch (err) {
      this.issues.fail('states', `States refused by Gladys: ${err.message}`);
    }
  }

  /** The user added the device: its states sent before were dropped by Gladys. */
  async onDeviceCreated(device) {
    if (!isModemDevice(this.gladys, device?.external_id)) {
      return;
    }
    this.gladys.forgetPublishedStates(device.external_id);
    await this.publishStates();
    this.gladys.requestWidgetRefresh(WIDGET_KEY);
  }

  async publishTransports() {
    if (!this.modemId) {
      return;
    }
    const transport = this.link === true ? DEVICE_TRANSPORTS.LOCAL : DEVICE_TRANSPORTS.UNREACHABLE;
    const externalId = deviceIds(this.gladys, this.modemId).device;
    const key = `${externalId}:${transport}`;
    if (key === this.transportKey) {
      return;
    }
    try {
      await this.gladys.publishTransports([{ external_id: externalId, transport }]);
      this.transportKey = key;
      this.issues.ok('transports');
    } catch (err) {
      this.issues.fail('transports', `Transports refused by Gladys: ${err.message}`);
    }
  }

  /** The status under the integration name, with what to do when it fails. */
  connectionStatus() {
    const config = this.config;
    if (config.addressProblem) {
      return {
        connected: false,
        message:
          config.addressProblem === 'invalid'
            ? CONNECTION_TEXT.invalidAddress
            : CONNECTION_TEXT.missingAddress,
      };
    }
    if (config.pinProblem) {
      return { connected: false, message: CONNECTION_TEXT.invalidPin };
    }
    if (this.link === null) {
      return { connected: false, message: CONNECTION_TEXT.unreachable };
    }
    if (this.link !== true) {
      return {
        connected: false,
        message:
          this.link.kind === 'no_answer' ? CONNECTION_TEXT.noAnswer : CONNECTION_TEXT.unreachable,
      };
    }
    const simMessage = {
      [SIM_STATES.MISSING]: CONNECTION_TEXT.simMissing,
      [SIM_STATES.PIN]:
        config.pin && this.pinTried(config.pin)
          ? CONNECTION_TEXT.pinRefused
          : CONNECTION_TEXT.pinRequired,
      [SIM_STATES.PUK]: CONNECTION_TEXT.pukRequired,
      [SIM_STATES.ERROR]: CONNECTION_TEXT.simError,
    }[this.sim];
    if (simMessage) {
      return { connected: false, message: simMessage };
    }
    if (this.status && ![REGISTRATION.HOME, REGISTRATION.ROAMING].includes(this.status.network)) {
      return { connected: true, message: CONNECTION_TEXT.noNetwork };
    }
    return { connected: true };
  }

  async publishConnectionStatus() {
    if (this.config.address && !this.config.pinProblem && this.link === null) {
      return; // not read yet
    }
    const status = this.connectionStatus();
    const key = JSON.stringify(status);
    if (key === this.connectionKey) {
      return;
    }
    try {
      await this.gladys.setConnectionStatus(status.connected, status.message);
      this.connectionKey = key;
      this.issues.ok('connection-status');
    } catch (err) {
      this.issues.fail('connection-status', `Connection status refused: ${err.message}`);
    }
  }
}
