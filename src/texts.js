// -----------------------------------------------------------------------------
// Texts the integration sends to Gladys outside the widget (src/widgets.js):
// connection status, the errors of the scene actions and of the
// Configuration screen actions, their reports. Four languages, the four of
// the Gladys interface; German says "du", Spanish "usted".
// test/i18n.test.js checks every table.
// -----------------------------------------------------------------------------

export const LANGUAGES = ['en', 'fr', 'de', 'es'];
export const LANGUAGE_FALLBACK = 'en';

export const pick = (text, language) => text[language] ?? text[LANGUAGE_FALLBACK];

/** "Label: text", with the space French puts before a colon. */
export const labelled = (label, text, language) =>
  `${label}${language === 'fr' ? ' : ' : ': '}${text}`;

/** One multi-language object from a function of the language. */
export const allLanguages = (render) =>
  Object.fromEntries(LANGUAGES.map((language) => [language, render(language)]));

/**
 * A failure shown in red by Gladys: the message is the multi-language object
 * (Gladys shows the user's language), `Error.message` stays English for the
 * logs until it is replaced.
 */
export class ActionFailure extends Error {
  constructor(text) {
    super(text.en);
    this.name = 'ActionFailure';
    this.text = text;
    this.message = text;
  }
}

export const INIT_FAILED = {
  en: 'Initialization failed, check the integration logs.',
  fr: "L'initialisation a échoué, consultez les logs de l'intégration.",
  de: 'Initialisierung fehlgeschlagen, sieh dir die Protokolle der Integration an.',
  es: 'La inicialización ha fallado, consulte los registros de la integración.',
};

// Status under the integration name, and reason of a refused action.
export const CONNECTION_TEXT = {
  missingAddress: {
    en: 'Enter the address of the serial bridge of the modem (host:port).',
    fr: "Saisissez l'adresse de la passerelle série du modem (hôte:port).",
    de: 'Gib die Adresse der seriellen Brücke des Modems ein (Host:Port).',
    es: 'Introduzca la dirección del puente serie del módem (host:puerto).',
  },
  invalidAddress: {
    en: 'The modem address is not understood: type host:port, e.g. 192.168.1.20:2000.',
    fr: "L'adresse du modem n'est pas comprise : tapez hôte:port, ex. 192.168.1.20:2000.",
    de: 'Die Adresse des Modems ist unverständlich: Gib Host:Port ein, z. B. 192.168.1.20:2000.',
    es: 'La dirección del módem no se entiende: escriba host:puerto, p. ej. 192.168.1.20:2000.',
  },
  invalidPin: {
    en: 'The PIN must have 4 to 8 digits.',
    fr: 'Le code PIN doit comporter 4 à 8 chiffres.',
    de: 'Die PIN muss 4 bis 8 Ziffern haben.',
    es: 'El PIN debe tener de 4 a 8 cifras.',
  },
  unreachable: {
    en: 'No connection to the serial bridge: check its address, and that it runs.',
    fr: 'Pas de connexion à la passerelle série : vérifiez son adresse et qu’elle tourne.',
    de: 'Keine Verbindung zur seriellen Brücke: Prüfe ihre Adresse und ob sie läuft.',
    es: 'Sin conexión con el puente serie: compruebe su dirección y que esté en marcha.',
  },
  noAnswer: {
    en: 'The bridge answers, the modem does not: check its serial port and speed.',
    fr: 'La passerelle répond, pas le modem : vérifiez son port série et sa vitesse.',
    de: 'Die Brücke antwortet, das Modem nicht: Prüfe seinen seriellen Port und die Geschwindigkeit.',
    es: 'El puente responde, el módem no: compruebe su puerto serie y su velocidad.',
  },
  simMissing: {
    en: 'No SIM card in the modem.',
    fr: 'Pas de carte SIM dans le modem.',
    de: 'Keine SIM-Karte im Modem.',
    es: 'No hay tarjeta SIM en el módem.',
  },
  pinRequired: {
    en: 'The SIM card asks for its PIN: enter it in the configuration.',
    fr: 'La carte SIM demande son code PIN : saisissez-le dans la configuration.',
    de: 'Die SIM-Karte verlangt ihre PIN: Gib sie in der Konfiguration ein.',
    es: 'La tarjeta SIM pide su PIN: introdúzcalo en la configuración.',
  },
  pinRefused: {
    en: 'PIN refused by the SIM card. Not tried again: correct it, failures lock the SIM.',
    fr: 'Code PIN refusé par la SIM. Pas de nouvel essai : corrigez-le, les échecs bloquent la SIM.',
    de: 'PIN von der SIM-Karte abgelehnt. Kein neuer Versuch: Korrigiere sie, Fehler sperren die SIM.',
    es: 'PIN rechazado por la SIM. No se reintenta: corríjalo, los fallos bloquean la SIM.',
  },
  pukRequired: {
    en: 'The SIM card is locked (PUK): unlock it in a phone.',
    fr: 'La carte SIM est bloquée (PUK) : débloquez-la dans un téléphone.',
    de: 'Die SIM-Karte ist gesperrt (PUK): Entsperre sie in einem Telefon.',
    es: 'La tarjeta SIM está bloqueada (PUK): desbloquéela en un teléfono.',
  },
  simError: {
    en: 'The SIM card does not answer properly: check it in a phone.',
    fr: 'La carte SIM ne répond pas correctement : vérifiez-la dans un téléphone.',
    de: 'Die SIM-Karte antwortet nicht richtig: Prüfe sie in einem Telefon.',
    es: 'La tarjeta SIM no responde correctamente: compruébela en un teléfono.',
  },
  noNetwork: {
    en: 'The modem is not on the mobile network: check the antenna and the SIM plan.',
    fr: "Le modem n'est pas sur le réseau mobile : vérifiez l'antenne et le forfait.",
    de: 'Das Modem ist nicht im Mobilfunknetz: Prüfe die Antenne und den SIM-Tarif.',
    es: 'El módem no está en la red móvil: compruebe la antena y la tarifa de la SIM.',
  },
};

// Refused sends and hang-ups (scene actions, Configuration screen).
export const SEND_TEXT = {
  en: {
    noRecipient: 'No recipient: type a phone number.',
    invalid: (entries) => `Not a phone number: ${entries}.`,
    tooManyRecipients: (max) => `Too many recipients: ${max} at most.`,
    emptyText: 'The text of the SMS is empty.',
    tooLong: (max) => `Text too long: ${max} SMS at most.`,
    tooMany: (max) => `Too many SMS for one action: ${max} at most (parts × recipients).`,
    limit: (limit, when) =>
      when
        ? `Limit of ${limit} SMS per hour reached, next possible at ${when}.`
        : `Limit of ${limit} SMS per hour reached.`,
    failed: (reason) => `The modem did not send the SMS (${reason}).`,
    noCall: 'No incoming call to hang up.',
    hangUpFailed: 'The modem did not hang up.',
  },
  fr: {
    noRecipient: 'Aucun destinataire : saisissez un numéro de téléphone.',
    invalid: (entries) => `Pas un numéro de téléphone : ${entries}.`,
    tooManyRecipients: (max) => `Trop de destinataires : ${max} au plus.`,
    emptyText: 'Le texte du SMS est vide.',
    tooLong: (max) => `Texte trop long : ${max} SMS au plus.`,
    tooMany: (max) => `Trop de SMS pour une action : ${max} au plus (parties × destinataires).`,
    limit: (limit, when) =>
      when
        ? `Limite de ${limit} SMS par heure atteinte, prochain envoi possible à ${when}.`
        : `Limite de ${limit} SMS par heure atteinte.`,
    failed: (reason) => `Le modem n'a pas envoyé le SMS (${reason}).`,
    noCall: 'Aucun appel entrant à raccrocher.',
    hangUpFailed: "Le modem n'a pas raccroché.",
  },
  de: {
    noRecipient: 'Kein Empfänger: Gib eine Telefonnummer ein.',
    invalid: (entries) => `Keine Telefonnummer: ${entries}.`,
    tooManyRecipients: (max) => `Zu viele Empfänger: höchstens ${max}.`,
    emptyText: 'Der Text der SMS ist leer.',
    tooLong: (max) => `Text zu lang: höchstens ${max} SMS.`,
    tooMany: (max) => `Zu viele SMS für eine Aktion: höchstens ${max} (Teile × Empfänger).`,
    limit: (limit, when) =>
      when
        ? `Grenze von ${limit} SMS pro Stunde erreicht, nächster Versand um ${when}.`
        : `Grenze von ${limit} SMS pro Stunde erreicht.`,
    failed: (reason) => `Das Modem hat die SMS nicht gesendet (${reason}).`,
    noCall: 'Kein eingehender Anruf zum Auflegen.',
    hangUpFailed: 'Das Modem hat nicht aufgelegt.',
  },
  es: {
    noRecipient: 'Ningún destinatario: introduzca un número de teléfono.',
    invalid: (entries) => `No es un número de teléfono: ${entries}.`,
    tooManyRecipients: (max) => `Demasiados destinatarios: ${max} como máximo.`,
    emptyText: 'El texto del SMS está vacío.',
    tooLong: (max) => `Texto demasiado largo: ${max} SMS como máximo.`,
    tooMany: (max) =>
      `Demasiados SMS para una acción: ${max} como máximo (partes × destinatarios).`,
    limit: (limit, when) =>
      when
        ? `Límite de ${limit} SMS por hora alcanzado, próximo envío posible a las ${when}.`
        : `Límite de ${limit} SMS por hora alcanzado.`,
    failed: (reason) => `El módem no ha enviado el SMS (${reason}).`,
    noCall: 'Ninguna llamada entrante que colgar.',
    hangUpFailed: 'El módem no ha colgado.',
  },
};

// Network states, as the reports and the widget say them.
export const NETWORK_TEXT = {
  home: { en: 'Home network', fr: 'Réseau national', de: 'Heimnetz', es: 'Red nacional' },
  roaming: { en: 'Roaming', fr: 'Itinérance', de: 'Roaming', es: 'Itinerancia' },
  searching: { en: 'Searching', fr: 'Recherche', de: 'Suche', es: 'Buscando' },
  denied: { en: 'Refused', fr: 'Refusé', de: 'Abgelehnt', es: 'Rechazado' },
  none: { en: 'No network', fr: 'Pas de réseau', de: 'Kein Netz', es: 'Sin red' },
};

// Reports of the Configuration screen actions.
export const REPORT_TEXT = {
  en: {
    modem: (model, imei) => `Modem: ${model} (IMEI ${imei}).`,
    sim: 'SIM card ready.',
    network: (state, operator) => `Network: ${state}${operator ? `, ${operator}` : ''}.`,
    signal: (bars, dbm) => `Signal: ${bars}/5${dbm === null ? '' : ` (${dbm} dBm)`}.`,
    callerIdOff: 'Caller id not available on this modem.',
    usage: (used, limit) => `SMS sent this hour: ${used} of ${limit}.`,
    testText: 'Test SMS from Gladys Assistant.',
    sent: (recipients, parts) => `SMS sent to ${recipients} recipient(s), ${parts} part(s) each.`,
  },
  fr: {
    modem: (model, imei) => `Modem : ${model} (IMEI ${imei}).`,
    sim: 'Carte SIM prête.',
    network: (state, operator) => `Réseau : ${state}${operator ? `, ${operator}` : ''}.`,
    signal: (bars, dbm) => `Signal : ${bars}/5${dbm === null ? '' : ` (${dbm} dBm)`}.`,
    callerIdOff: 'Présentation du numéro indisponible sur ce modem.',
    usage: (used, limit) => `SMS envoyés cette heure : ${used} sur ${limit}.`,
    testText: 'SMS de test envoyé par Gladys Assistant.',
    sent: (recipients, parts) =>
      `SMS envoyé à ${recipients} destinataire(s), en ${parts} partie(s) chacun.`,
  },
  de: {
    modem: (model, imei) => `Modem: ${model} (IMEI ${imei}).`,
    sim: 'SIM-Karte bereit.',
    network: (state, operator) => `Netz: ${state}${operator ? `, ${operator}` : ''}.`,
    signal: (bars, dbm) => `Signal: ${bars}/5${dbm === null ? '' : ` (${dbm} dBm)`}.`,
    callerIdOff: 'Rufnummernanzeige auf diesem Modem nicht verfügbar.',
    usage: (used, limit) => `SMS in dieser Stunde: ${used} von ${limit}.`,
    testText: 'Test-SMS von Gladys Assistant.',
    sent: (recipients, parts) => `SMS an ${recipients} Empfänger gesendet, je ${parts} Teil(e).`,
  },
  es: {
    modem: (model, imei) => `Módem: ${model} (IMEI ${imei}).`,
    sim: 'Tarjeta SIM lista.',
    network: (state, operator) => `Red: ${state}${operator ? `, ${operator}` : ''}.`,
    signal: (bars, dbm) => `Señal: ${bars}/5${dbm === null ? '' : ` (${dbm} dBm)`}.`,
    callerIdOff: 'Identificación de llamada no disponible en este módem.',
    usage: (used, limit) => `SMS enviados esta hora: ${used} de ${limit}.`,
    testText: 'SMS de prueba de Gladys Assistant.',
    sent: (recipients, parts) =>
      `SMS enviado a ${recipients} destinatario(s), en ${parts} parte(s) cada uno.`,
  },
};

/** Hours and minutes of a moment, in the language and time zone of Gladys (TZ). */
export function timeOf(time, language) {
  return new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit' }).format(
    new Date(time),
  );
}
