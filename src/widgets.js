// -----------------------------------------------------------------------------
// Dashboard widget (manifest `widgets`, Gladys 5.1+): `gsm_modem`.
//
// The use case: "can the alarm still send its SMS?" at a glance. So the
// widget shows the modem (SIM, network, operator), the signal, how much of
// the hourly limit is used, and the last events (SMS received and sent,
// calls; numbers masked: a dashboard can be public), plus a Refresh button
// that reads the modem now instead of at the next cycle.
//
// Budget (8 components, 6 tiles, 1 status, 4 buttons): two tiles, one status
// list, one button, at most one caption. Settings hide the events and the
// button.
// -----------------------------------------------------------------------------

import { WIDGET_COLORS } from '@gladysassistant/integration-sdk';
import { EVENT_KINDS, WIDGET_KEY } from './hub.js';
import { SIM_STATES } from './modem/modem.js';
import { NETWORK_TEXT, allLanguages, pick, timeOf } from './texts.js';
import { names } from './devices.js';

// Action key of the button: permanent once published.
export const ACTIONS = Object.freeze({ REFRESH: 'refresh' });

const RECENT_ROWS = 5;

export const TEXT = {
  signal: { en: 'Signal', fr: 'Signal', de: 'Signal', es: 'Señal' },
  thisHour: {
    en: 'SMS this hour',
    fr: 'SMS cette heure',
    de: 'SMS diese Stunde',
    es: 'SMS esta hora',
  },
  sim: { en: 'SIM card', fr: 'Carte SIM', de: 'SIM-Karte', es: 'Tarjeta SIM' },
  simReady: { en: 'Ready', fr: 'Prête', de: 'Bereit', es: 'Lista' },
  simNotReady: { en: 'Not ready', fr: 'Pas prête', de: 'Nicht bereit', es: 'No lista' },
  offline: { en: 'Unreachable', fr: 'Injoignable', de: 'Nicht erreichbar', es: 'Inaccesible' },
  received: { en: 'SMS received', fr: 'SMS reçu', de: 'SMS empfangen', es: 'SMS recibido' },
  sent: { en: 'SMS sent', fr: 'SMS envoyé', de: 'SMS gesendet', es: 'SMS enviado' },
  call: { en: 'Call', fr: 'Appel', de: 'Anruf', es: 'Llamada' },
  hidden: { en: 'Hidden number', fr: 'Numéro masqué', de: 'Unterdrückt', es: 'Número oculto' },
  noEvent: {
    en: 'Nothing yet',
    fr: 'Rien pour l’instant',
    de: 'Noch nichts',
    es: 'Nada por ahora',
  },
  refresh: { en: 'Refresh', fr: 'Actualiser', de: 'Aktualisieren', es: 'Actualizar' },
  refreshed: { en: 'Updated.', fr: 'Mis à jour.', de: 'Aktualisiert.', es: 'Actualizado.' },
};

const EVENT_STYLE = {
  [EVENT_KINDS.RECEIVED]: { icon: 'message-square', text: TEXT.received },
  [EVENT_KINDS.SENT]: { icon: 'send', text: TEXT.sent },
  [EVENT_KINDS.CALL]: { icon: 'phone-incoming', text: TEXT.call },
};

const t = (text, language) => pick(text, language);
const fit = (text, max) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const shown = (value) => value !== false && value !== 'false';

/** The name the user gave the modem in Gladys, else the default one. */
function modemName(hub, language) {
  const device = (hub.gladys.devices ?? []).find((entry) =>
    hub.modemId ? entry.external_id === hub.gladys.externalIds('modem', hub.modemId).device : false,
  );
  return fit(device?.name || names(language).device, 40);
}

/** One past event: when, what, who (masked). */
export function eventRow(event, language) {
  const style = EVENT_STYLE[event.kind];
  const who = event.who || (event.kind === EVENT_KINDS.CALL ? t(TEXT.hidden, language) : '—');
  return {
    label: fit(`${timeOf(event.at, language)} · ${t(style.text, language)}`, 40),
    icon: style.icon,
    value: fit(event.parts > 1 ? `${who} (${event.parts})` : who, 40),
    color: WIDGET_COLORS.NEUTRAL,
  };
}

async function get(hub, { settings = {}, language = 'en' }) {
  const components = [];
  const status = hub.connectionStatus();
  if (status.message) {
    components.push({
      type: 'text',
      variant: 'caption',
      text: fit(t(status.message, language), 80),
    });
  }
  const online = hub.link === true;
  const signal = online ? hub.status?.signal : null;
  // The dBm as the value (a unit holds 6 characters at most), the bars in the label.
  components.push({
    type: 'value',
    value: signal?.dbm ?? '—',
    unit: signal?.dbm != null ? 'dBm' : undefined,
    label: signal ? `${t(TEXT.signal, language)} · ${signal.bars}/5` : t(TEXT.signal, language),
    icon: 'radio',
    color: !signal || signal.bars <= 1 ? WIDGET_COLORS.WARNING : WIDGET_COLORS.NEUTRAL,
  });
  const { used, limit } = hub.usage();
  components.push({
    type: 'value',
    value: `${used}/${limit}`,
    label: t(TEXT.thisHour, language),
    icon: 'send',
    color: used >= limit ? WIDGET_COLORS.WARNING : WIDGET_COLORS.PRIMARY,
  });

  const network = hub.status?.network ?? 'none';
  const registered = online && ['home', 'roaming'].includes(network);
  const items = [
    {
      label: modemName(hub, language),
      icon: online ? 'cpu' : 'alert-triangle',
      value: fit(
        !online
          ? t(TEXT.offline, language)
          : registered && hub.status.operator
            ? `${hub.status.operator} · ${t(NETWORK_TEXT[network], language)}`
            : t(NETWORK_TEXT[network] ?? NETWORK_TEXT.none, language),
        40,
      ),
      color: registered ? WIDGET_COLORS.SUCCESS : WIDGET_COLORS.DANGER,
    },
    {
      label: t(TEXT.sim, language),
      icon: 'credit-card',
      value: t(online && hub.sim === SIM_STATES.READY ? TEXT.simReady : TEXT.simNotReady, language),
      color: online && hub.sim === SIM_STATES.READY ? WIDGET_COLORS.SUCCESS : WIDGET_COLORS.WARNING,
    },
  ];
  if (shown(settings.show_events)) {
    const recent = hub.saved.recent.slice(0, RECENT_ROWS);
    items.push(...recent.map((event) => eventRow(event, language)));
    if (recent.length === 0) {
      items.push({
        label: t(TEXT.noEvent, language),
        icon: 'inbox',
        value: '—',
        color: WIDGET_COLORS.NEUTRAL,
      });
    }
  }
  components.push({ type: 'status', items });
  if (shown(settings.show_refresh)) {
    components.push({
      type: 'button',
      label: t(TEXT.refresh, language),
      icon: 'refresh-cw',
      style: 'secondary',
      action: { key: ACTIONS.REFRESH },
    });
  }
  return { ttl_seconds: 120, components };
}

async function action(hub, { actionKey }) {
  if (actionKey !== ACTIONS.REFRESH) {
    throw new Error(`Unknown action ${actionKey}`);
  }
  await hub.refresh({ force: true });
  return { message: allLanguages((language) => t(TEXT.refreshed, language)) };
}

export const WIDGETS = {
  [WIDGET_KEY]: { get, action },
};
