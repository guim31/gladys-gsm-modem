# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- First version: a USB GSM / 3G / 4G modem reached through a serial bridge
  (ser2net, socat) with the standard AT commands, in PDU mode.
- Scene action "Send an SMS": up to 10 numbers, long texts in up to 10 SMS,
  accents and emoji, hourly limit.
- Scene trigger "SMS received", long messages joined, filterable by sender;
  SMS deleted from the SIM once read.
- Scene trigger "Incoming call" with the number of the caller, scene action
  "Hang up the call", and an option to hang up every call.
- The modem as a device: signal (bars and dBm), SIM ready, on the mobile
  network, operator, SMS sent and received, calls received.
- SIM PIN typed once when asked, never retried once refused.
- Dashboard widget "GSM modem", and the "Test the connection" and "Send a test
  SMS" actions.
- Interface and documentation in English, French, German and Spanish.
