#!/bin/sh
# -----------------------------------------------------------------------------
# The "modem machine" of the Docker test: the fake modem on a pseudo-terminal
# (/tmp/ttyGSM, as /dev/ttyUSB0 would be), shared on TCP port 2000 in raw mode
# by a second socat, as ser2net does. Run in a node image with socat.
#
# A pty dies with its last open slave (unlike a real serial port): a holder
# keeps one open, so a client that disconnects does not kill the modem.
# -----------------------------------------------------------------------------
set -e
socat PTY,link=/tmp/ttyGSM,rawer EXEC:"node /repo/e2e/fake-modem-cli.mjs" &
while [ ! -e /tmp/ttyGSM ]; do sleep 0.1; done
sleep 86400 < /tmp/ttyGSM &
exec socat TCP-LISTEN:2000,reuseaddr,fork FILE:/tmp/ttyGSM,rawer
