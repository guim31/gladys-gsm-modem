# GSM Modem for Gladys Assistant

A [Gladys Assistant](https://gladysassistant.com) integration that sends SMS
from scenes, and turns the SMS and calls received into scene triggers, with a
USB GSM / 3G / 4G modem and its SIM card. No Internet, no account, no
third-party service: the integration speaks the standard AT commands (3GPP TS
27.005 for SMS, TS 27.007 for the modem, the SIM, the network and the caller
id), so it drives most modems: Huawei E3372 in serial mode, SIMCom SIM800 /
SIM7600, Quectel EC25…

> **Developed without the hardware: feedback welcome.** This integration was
> written and tested against a simulated modem that follows the standards
> (`test/helpers/fakeModem.js`), on a pseudo-terminal behind socat, not
> against a real modem. Please report what works and what does not in the
> [issues](https://github.com/guim31/gladys-gsm-modem/issues).

This integration is not affiliated with Huawei, SIMCom, Quectel or any modem
maker or operator.

## What it does

- **Send an SMS** (scene action): up to 10 numbers (international, national or
  short codes), long texts split in up to 10 SMS, accents and emoji in UCS2,
  under an hourly limit.
- **SMS received** (scene trigger): sender and text, long messages joined,
  filterable by sender. The SMS are deleted from the SIM once read.
- **Incoming call** (scene trigger): the number of the caller (empty when
  hidden), filterable; **Hang up the call** (scene action), or every call hung
  up automatically.
- **The modem as a device**: signal (bars and dBm), SIM ready, on the mobile
  network, operator, SMS sent and received, calls received.
- **A dashboard widget**, and two actions on the Configuration screen: test
  the connection, send a test SMS.

## Requirements

- Gladys Assistant 5.1.0 or later.
- A USB modem with an AT serial port, a SIM card with SMS.
- A serial bridge: Gladys integrations run in a sandboxed container that has
  no access to the USB ports (the main container gets no devices, and the
  hardware classes of the manifest do not include serial ports). The modem is
  plugged into a machine (the Gladys one or another) that shares its serial
  port on the network in raw TCP.

## Sharing the serial port

With [ser2net](https://github.com/cminyard/ser2net) (`/etc/ser2net.yaml`):

```yaml
connection: &gsm
  accepter: tcp,2000
  connector: serialdev,/dev/serial/by-id/usb-HUAWEI_Mobile-if00-port0,115200n81,local
  options:
    kickolduser: true
```

Or, for a quick test, with socat:

```sh
socat TCP-LISTEN:2000,reuseaddr FILE:/dev/ttyUSB0,b115200,raw,echo=0
```

Stop ModemManager on that machine if it runs: it would hold the modem. Then
enter `<address of the machine>:2000` in the configuration (on the Gladys
machine itself, its LAN address, not `localhost`).

## Installation

In Gladys: **Integrations → Install from GitHub**, then
`https://github.com/guim31/gladys-gsm-modem`. Open the integration's
Configuration screen and enter the address of the serial bridge, and the PIN
of the SIM if it asks for one. The modem appears in the Discovery tab.

The user documentation is in [English](docs/en.md), [French](docs/fr.md),
[German](docs/de.md) and [Spanish](docs/es.md); Gladys shows it from the
Configuration screen.

## Limits

- Developed without a modem: tested against a simulated one (see above).
- SMS and calls only: no mobile data, no voice, no MMS, no USSD.
- One modem per integration; the modem must expose an AT port (a Huawei
  E3372 with the HiLink firmware does not).
- A PIN refused by the SIM (or whose answer was lost) is never typed again
  until "Try the PIN again" is pressed (three failures lock the SIM).
- At most 20 SMS per action (parts × recipients); scenes receive the first
  1000 characters of an SMS received; SMS already read on the SIM are deleted
  without firing.
- The parts of a long SMS received are waited for 10 minutes, in memory: a
  restart of the integration in between loses the parts already read.
- The core's "Send a message" action does not go out by SMS: this is a device
  integration, the scene action does the sending.

## Development

```bash
npm install
npm test               # node --test, against the SDK's fake Gladys and the fake AT modem
npm run lint
npm run format:check
```

The fake modem also runs on a real pseudo-terminal, behind socat as a serial
bridge, for an end-to-end test of the Docker image under the Gladys sandbox
constraints: `sh e2e/run.sh` (needs Docker; see the header of the script).

See [`CLAUDE.md`](CLAUDE.md) for the architecture and the rules of the
repository.

## Credits

- The Home Assistant [SMS notifications via GSM-modem](https://www.home-assistant.io/integrations/sms/)
  integration (Apache-2.0) and [python-gammu](https://github.com/gammu/python-gammu)
  (GPL-2.0), read for the features and the modems used in practice; no code is
  copied.
- 3GPP TS 23.038, 23.040, 27.005 and 27.007, and the AT command manuals of
  Huawei, SIMCom and Quectel, for the formats of the answers. The PDU
  reference vectors of the tests are those of the GSM 03.40 tutorials.
- [Gladys Assistant](https://github.com/GladysAssistant/Gladys) and its
  [integration SDK](https://github.com/GladysAssistant/integration-sdk-js) by
  Pierre-Gilles Leymarie and the contributors.

## License

[Apache-2.0](LICENSE).
