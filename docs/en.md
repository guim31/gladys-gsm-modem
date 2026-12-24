# GSM Modem

Send SMS from your scenes, and react to the SMS and calls received, with a USB
GSM / 3G / 4G modem and its SIM card: no Internet, no account, no third-party
service. The integration speaks the standard AT commands (3GPP TS 27.005 and
27.007), so it works with most modems: Huawei E3372 in serial mode, SIMCom
SIM800 / SIM7600, Quectel EC25, ZTE MF…

> Developed without the hardware: feedback welcome. It was tested against a
> simulated modem that follows the standards. Tell us how it works with yours
> on [GitHub](https://github.com/guim31/gladys-gsm-modem/issues).

## Requirements

- A USB modem that exposes an AT serial port (`/dev/ttyUSB0`, `/dev/ttyACM0`…).
  A Huawei E3372 with the HiLink firmware (web page at 192.168.8.1) has no AT
  port: it needs the "stick" firmware.
- A SIM card with a plan that includes SMS. Your operator's prices apply.
- A machine where the modem is plugged in that shares its serial port on the
  network (next section). It can be the Gladys machine itself.

## Sharing the serial port

Gladys integrations run in a sandboxed container without access to the USB
ports. The modem is reached through a "serial bridge": a small program that
shares the serial port on a TCP port, in raw mode. Only one program at a time
can use the modem: stop ModemManager if it runs on that machine
(`sudo systemctl disable --now ModemManager`).

### ser2net

Recommended: ser2net is packaged by every Linux distribution
(`sudo apt install ser2net`). In `/etc/ser2net.yaml`:

```yaml
connection: &gsm
  accepter: tcp,2000
  connector: serialdev,/dev/serial/by-id/usb-HUAWEI_Mobile-if00-port0,115200n81,local
  options:
    kickolduser: true
```

Take the name of your modem in `/dev/serial/by-id/` (it stays the same after
a reboot, unlike `/dev/ttyUSB0`), then `sudo systemctl restart ser2net`.

### socat

For a quick test:

```sh
socat TCP-LISTEN:2000,reuseaddr FILE:/dev/ttyUSB0,b115200,raw,echo=0
```

## Configuration

- **Serial bridge address**: the address of the machine and the TCP port, e.g.
  `192.168.1.20:2000`. On the Gladys machine itself, use its address on the
  local network, not `localhost` (which is the container).
- **SIM PIN (if asked)**: typed once when the SIM asks for it. A PIN refused
  by the SIM (or whose answer was lost) is never typed again on its own, even
  after a restart, until you press **Try the PIN again**: three failures would
  lock the SIM behind its PUK.
- **SMS per hour, at most**: beyond it, sending is refused. Every SMS counts:
  a long message in three parts to two numbers counts as six.
- **Hang up every incoming call**: right after the trigger, the caller hears
  a busy tone.
- **Refresh interval**: how often the signal, the SIM and the network are
  read. SMS and calls arrive as they come.
- **Language of names and messages**: names of the device and its features,
  messages of the scene actions.

## The device

Once the modem answers, a device appears in the Discovery tab: "GSM modem"
followed by its model. Its features:

| Feature               | Value                                                |
| --------------------- | ---------------------------------------------------- |
| Signal (bars)         | 0 to 5, as a phone shows them                        |
| Signal (dBm)          | received power, -113 to -51 dBm                      |
| SIM ready             | 1 when the SIM is unlocked and usable                |
| On the mobile network | 1 when registered (home network or roaming)          |
| Operator              | name of the network, while registered                |
| SMS sent              | counted by the integration (each part of a long SMS) |
| SMS received          | counted by the integration                           |
| Calls received        | counted by the integration                           |

## Scene action: Send an SMS

- **Phone numbers**: up to 10, separated by commas. International (`+33…`),
  national (`06…`) or a short code of your operator.
- **Text**: type `{{` to insert information from the scene. A long text is
  sent in several SMS joined again by the phone, up to 10 SMS: 1530
  characters of the GSM alphabet, or 670 when the text has characters outside
  it (ê, ç, œ, emoji…).

An SMS that cannot be sent (no network, limit reached, invalid number) is an
error shown in the scene logs, and the scene goes on.

## Scene action: Hang up the call

Hangs up the call ringing on the modem: the caller hears a busy tone. Use it
after the Incoming call trigger, e.g. to open the gate when a known number
calls, for free.

## Scene triggers

### SMS received

Fired once per SMS (a long one once all its parts are there). Filter:
**Sender**, exactly as the network gives it (`+33639980012`, or a name like
`AMELI` for a service). Variables: sender, text of the SMS, received at (time
of the operator). The SMS is then deleted from the SIM, which never fills up.

### Incoming call

Fired once per call, with the number of the caller (empty when hidden).
Filter: **Caller**. The modem never answers.

## Widget

The "GSM modem" widget shows the signal, the SMS sent this hour, the modem
with its operator, the SIM card, and the last SMS and calls (numbers masked:
a dashboard can be public). Its settings hide the last events and the
**Refresh** button.

## Configuration screen actions

- **Test the connection**: reads the modem now and shows its model, the SIM
  card, the network, the operator and the signal.
- **Send a test SMS**: sends one SMS to the number typed, under the same
  hourly limit.
- **Try the PIN again**: allows the PIN of the configuration to be typed once
  more.

## Scene examples

- Alarm triggered → Send an SMS to your phone, with the name of the sensor.
- SMS received from your number with the text "heating on" → turn the heating
  on, then Send an SMS "done" to the sender (a variable of the trigger).
- Incoming call from a family number → open the gate, then Hang up the call.

## Troubleshooting

- "No connection to the serial bridge": ser2net is not running, or the address
  or port is wrong, or a firewall blocks it.
- "The bridge answers, the modem does not": wrong serial port (a modem
  exposes several: try the others), wrong speed, or another program (often
  ModemManager) holds the port.
- "The modem is not on the mobile network": antenna, coverage, or a plan
  without the network the modem uses.
- "PIN refused by the SIM card": correct the PIN if needed, then press **Try
  the PIN again**. After three failures, the SIM needs its PUK: unlock it in a
  phone first.

## Limits

- SMS and calls only: no mobile data, no voice, no MMS.
- One modem per integration.
- At most 20 SMS per action (parts × recipients): a send blocks the modem for
  a few seconds per SMS.
- The scenes receive the first 1000 characters of an SMS received.
- The SMS already read that were on the SIM before are deleted without firing
  the trigger.
- The parts of a long SMS received are waited for 10 minutes, then what came
  is delivered, with "…" for a missing part.
- SMS are read and sent in PDU mode, the mode every modem implements.
