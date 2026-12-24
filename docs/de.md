# GSM-Modem

Sende SMS aus deinen Szenen und reagiere auf empfangene SMS und Anrufe, mit
einem USB-GSM-/3G-/4G-Modem und seiner SIM-Karte: ohne Internet, ohne Konto,
ohne Drittanbieter. Die Integration spricht die genormten AT-Befehle (3GPP TS
27.005 und 27.007) und funktioniert daher mit den meisten Modems: Huawei E3372
im seriellen Modus, SIMCom SIM800 / SIM7600, Quectel EC25, ZTE MF…

> Ohne die Hardware entwickelt: Rückmeldungen willkommen. Getestet wurde sie
> mit einem simulierten Modem, das den Normen folgt. Sag uns auf
> [GitHub](https://github.com/guim31/gladys-gsm-modem/issues), wie sie mit
> deinem funktioniert.

## Voraussetzungen

- Ein USB-Modem mit einem seriellen AT-Port (`/dev/ttyUSB0`, `/dev/ttyACM0`…).
  Ein Huawei E3372 mit HiLink-Firmware (Webseite unter 192.168.8.1) hat keinen
  AT-Port: Es braucht die „Stick“-Firmware.
- Eine SIM-Karte mit einem Tarif, der SMS enthält. Es gelten die Tarife deines
  Anbieters.
- Ein Rechner, an dem das Modem steckt und der seinen seriellen Port im
  Netzwerk freigibt (nächster Abschnitt). Das kann der Gladys-Rechner selbst
  sein.

## Den seriellen Port freigeben

Gladys-Integrationen laufen in einem abgeschotteten Container ohne Zugriff auf
die USB-Ports. Das Modem wird über eine „serielle Brücke“ erreicht: ein kleines
Programm, das den seriellen Port auf einem TCP-Port im Rohmodus freigibt. Nur
ein Programm kann das Modem gleichzeitig nutzen: Stoppe ModemManager, falls er
auf diesem Rechner läuft (`sudo systemctl disable --now ModemManager`).

### ser2net

Empfohlen: ser2net gibt es in jeder Linux-Distribution
(`sudo apt install ser2net`). In `/etc/ser2net.yaml`:

```yaml
connection: &gsm
  accepter: tcp,2000
  connector: serialdev,/dev/serial/by-id/usb-HUAWEI_Mobile-if00-port0,115200n81,local
  options:
    kickolduser: true
```

Nimm den Namen deines Modems aus `/dev/serial/by-id/` (er bleibt nach einem
Neustart gleich, anders als `/dev/ttyUSB0`), dann
`sudo systemctl restart ser2net`.

### socat

Für einen schnellen Test:

```sh
socat TCP-LISTEN:2000,reuseaddr FILE:/dev/ttyUSB0,b115200,raw,echo=0
```

## Konfiguration

- **Adresse der seriellen Brücke**: Adresse des Rechners und TCP-Port, z. B.
  `192.168.1.20:2000`. Auf dem Gladys-Rechner selbst seine Adresse im lokalen
  Netzwerk, nicht `localhost` (das ist der Container).
- **SIM-PIN (falls verlangt)**: wird einmal eingegeben, wenn die SIM sie
  verlangt. Eine von der SIM abgelehnte PIN (oder eine, deren Antwort verloren
  ging) wird nie von selbst erneut eingegeben, auch nicht nach einem Neustart,
  bis du **PIN erneut versuchen** drückst: Drei Fehler würden die SIM hinter
  ihrer PUK sperren.
- **SMS pro Stunde, höchstens**: darüber wird das Senden verweigert. Jede SMS
  zählt: Eine lange Nachricht in drei Teilen an zwei Nummern zählt als sechs.
- **Alle eingehenden Anrufe auflegen**: direkt nach dem Auslöser hört der
  Anrufer das Besetztzeichen.
- **Aktualisierungsintervall**: wie oft Signal, SIM und Netz gelesen werden.
  SMS und Anrufe kommen sofort an.
- **Sprache der Namen und Meldungen**: Namen des Geräts und seiner Funktionen,
  Meldungen der Szenenaktionen.

## Das Gerät

Sobald das Modem antwortet, erscheint im Tab Entdecken ein Gerät: „GSM-Modem“
gefolgt von seinem Modell. Seine Funktionen:

| Funktion          | Wert                                                  |
| ----------------- | ----------------------------------------------------- |
| Signal (Balken)   | 0 bis 5, wie ein Telefon sie zeigt                    |
| Signal (dBm)      | empfangene Leistung, -113 bis -51 dBm                 |
| SIM bereit        | 1, wenn die SIM entsperrt und nutzbar ist             |
| Im Mobilfunknetz  | 1, wenn eingebucht (Heimnetz oder Roaming)            |
| Netzbetreiber     | Name des Netzes, solange eingebucht                   |
| Gesendete SMS     | von der Integration gezählt (jeder Teil einer langen) |
| Empfangene SMS    | von der Integration gezählt                           |
| Empfangene Anrufe | von der Integration gezählt                           |

## Szenenaktion: SMS senden

- **Telefonnummern**: bis zu 10, durch Kommas getrennt. International
  (`+49…`), national (`0151…`) oder eine Kurzwahl deines Anbieters.
- **Text**: Tippe `{{`, um eine Information der Szene einzufügen. Ein langer
  Text wird in mehreren SMS gesendet, die das Telefon wieder zusammensetzt, bis
  zu 10 SMS: 1530 Zeichen des GSM-Alphabets, oder 670, wenn der Text Zeichen
  außerhalb davon enthält (ê, ç, œ, Emoji…).

Eine SMS, die nicht gesendet werden kann (kein Netz, Grenze erreicht, ungültige
Nummer), ist ein Fehler in den Protokollen der Szene, und die Szene läuft
weiter.

## Szenenaktion: Anruf auflegen

Legt den Anruf auf, der am Modem klingelt: Der Anrufer hört das Besetztzeichen.
Nach dem Auslöser Eingehender Anruf zu verwenden, zum Beispiel um das Tor
kostenlos zu öffnen, wenn eine bekannte Nummer anruft.

## Szenenauslöser

### SMS empfangen

Einmal pro SMS (eine lange, sobald alle Teile da sind). Filter: **Absender**,
genau wie das Netz ihn liefert (`+49151…`, oder ein Name bei einem Dienst).
Variablen: Absender, Text der SMS, empfangen um (Zeit des Anbieters). Die SMS
wird danach von der SIM gelöscht, die nie voll wird.

### Eingehender Anruf

Einmal pro Anruf, mit der Nummer des Anrufers (leer, wenn unterdrückt). Filter:
**Anrufer**. Das Modem nimmt nie ab.

## Widget

Das Widget „GSM-Modem“ zeigt das Signal, die SMS dieser Stunde, das Modem mit
seinem Betreiber, die SIM-Karte und die letzten SMS und Anrufe (Nummern
maskiert: Ein Dashboard kann öffentlich sein). Seine Einstellungen blenden die
letzten Ereignisse und die Schaltfläche **Aktualisieren** aus.

## Aktionen der Konfigurationsseite

- **Verbindung testen**: liest das Modem jetzt und zeigt Modell, SIM-Karte,
  Netz, Betreiber und Signal.
- **Test-SMS senden**: sendet eine SMS an die eingegebene Nummer, mit derselben
  Stundengrenze.
- **PIN erneut versuchen**: erlaubt einen weiteren Versuch mit der PIN der
  Konfiguration.

## Szenenbeispiele

- Alarm ausgelöst → SMS senden an dein Telefon, mit dem Namen des Sensors.
- SMS empfangen von deiner Nummer mit dem Text „Heizung an“ → Heizung
  einschalten, dann SMS senden „erledigt“ an den Absender (Variable des
  Auslösers).
- Eingehender Anruf von einer Familiennummer → Tor öffnen, dann Anruf
  auflegen.

## Fehlerbehebung

- „Keine Verbindung zur seriellen Brücke“: ser2net läuft nicht, Adresse oder
  Port ist falsch, oder eine Firewall blockiert.
- „Die Brücke antwortet, das Modem nicht“: falscher serieller Port (ein Modem
  hat mehrere: probiere die anderen), falsche Geschwindigkeit, oder ein anderes
  Programm (oft ModemManager) belegt den Port.
- „Das Modem ist nicht im Mobilfunknetz“: Antenne, Abdeckung, oder ein Tarif
  ohne das Netz, das das Modem nutzt.
- „PIN von der SIM-Karte abgelehnt“: Korrigiere die PIN falls nötig, dann
  drücke **PIN erneut versuchen**. Nach drei Fehlern verlangt die SIM ihre PUK:
  Entsperre sie zuerst in einem Telefon.

## Grenzen

- Nur SMS und Anrufe: keine mobilen Daten, keine Sprache, keine MMS.
- Ein Modem pro Integration.
- Höchstens 20 SMS pro Aktion (Teile × Empfänger): Ein Versand belegt das
  Modem einige Sekunden pro SMS.
- Die Szenen erhalten die ersten 1000 Zeichen einer empfangenen SMS.
- Bereits gelesene SMS, die vorher auf der SIM waren, werden gelöscht, ohne
  den Auslöser auszulösen.
- Auf die Teile einer langen empfangenen SMS wird 10 Minuten gewartet, dann
  wird weitergegeben, was angekommen ist, mit „…“ für einen fehlenden Teil.
- SMS werden im PDU-Modus gelesen und gesendet, dem Modus, den jedes Modem
  beherrscht.
