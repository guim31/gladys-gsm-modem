// -----------------------------------------------------------------------------
// Actions of the Configuration screen (manifest `actions`): reports shown
// under their button, in every language (Gladys picks the user's). A failure
// throws an ActionFailure, shown in red.
//
//   - test_connection: read the modem now, say what answers;
//   - send_test_sms:   send one SMS to the number typed, through the same
//                      checks and the same hourly limit as the scenes;
//   - retry_pin:       allow the PIN of the configuration to be typed again.
//
// Gladys applies no `default` to action fields and refuses a missing
// `required` one (GladysAssistant/Gladys#3155): every field is optional, and
// the handlers say what is missing.
// -----------------------------------------------------------------------------

import { modelName } from './devices.js';
import {
  NETWORK_TEXT,
  REPORT_TEXT,
  ActionFailure,
  CONNECTION_TEXT,
  allLanguages,
  pick,
} from './texts.js';

/** "Test the connection": read now, then the modem, the SIM, the network. */
async function testConnection(hub) {
  await hub.refresh({ force: true });
  const status = hub.connectionStatus();
  if (!status.connected) {
    throw new ActionFailure(status.message ?? CONNECTION_TEXT.unreachable);
  }
  const { signal, network, operator } = hub.status ?? {};
  return allLanguages((language) => {
    const text = pick(REPORT_TEXT, language);
    const lines = [
      text.modem(modelName(hub.identity) || '?', hub.identity?.imei ?? '?'),
      text.sim,
      text.network(pick(NETWORK_TEXT[network] ?? NETWORK_TEXT.none, language), operator),
      text.signal(signal?.bars ?? 0, signal?.dbm ?? null),
    ];
    if (!hub.callerId) {
      lines.push(text.callerIdOff);
    }
    const { used, limit } = hub.usage();
    lines.push(text.usage(used, limit));
    return lines.join('\n');
  });
}

/** "Send a test SMS": the number typed, a fixed text unless one is typed. */
async function sendTestSms(hub, fields = {}) {
  const language = hub.config?.language ?? 'en';
  const typed = typeof fields.message === 'string' ? fields.message.trim() : '';
  const result = await hub.send({
    recipients: fields.phone_number,
    text: typed || pick(REPORT_TEXT, language).testText,
    origin: 'test',
  });
  return allLanguages((lang) => pick(REPORT_TEXT, lang).sent(result.recipients, result.parts));
}

/**
 * "Try the PIN again": a PIN typed once is never typed again on its own
 * (three refusals lock the SIM). Gladys never sends a secret field back, so
 * saving the configuration again cannot say "try it": this button does.
 */
async function retryPin(hub) {
  if (!hub.config.pin) {
    throw new ActionFailure(CONNECTION_TEXT.pinRequired);
  }
  await hub.retryPin();
  const status = hub.connectionStatus();
  if (!status.connected) {
    throw new ActionFailure(status.message ?? CONNECTION_TEXT.unreachable);
  }
  return allLanguages((language) => pick(REPORT_TEXT, language).sim);
}

export const ACTIONS = {
  test_connection: testConnection,
  send_test_sms: sendTestSms,
  retry_pin: retryPin,
};
