# cpgd-server

Local server for Club Penguin Game Day (Wii, R59E4Q).

It runs:

- **DNS on UDP 53** — answers `naswii.nintendowifi.net`,
  `naswii.test.nintendowifi.net`, `naswii.dev.nintendowifi.net` and
  `console.clubpenguin.com` with this PC's LAN IP, forwards everything else to
  `UPSTREAM_DNS` (default `8.8.8.8`). Logs to `logs/dns.log`.
- **HTTP on TCP 80** — Nintendo WFC NAS endpoints `/ac` and `/pr`, and the Club
  Penguin account API `/submit.php`.
- **HTTPS on TCP 443** (optional) — answers TLS with `certs/server.crt` if that
  file exists (self-signed; see the root README for the openssl command).
- **TCP trace** — every connection on 80/443 is logged to `logs/raw.log`
  (`TCP80 OPEN/CLOSE`, `TLS-OK`, `TLS-ERR`).

## Accounts

Accounts are Waddle Forever penguins, read from
`%APPDATA%\WaddleForever\data\penguins\*.json` (override with `WF_DATA_DIR`).
The login username is the penguin name (case-insensitive); any password is
accepted. `RequestID=1` coin uploads add to `coins` and write the penguin JSON
back. Other fields are never modified.

## /submit.php behaviour

| RequestID | Meaning | Reply |
| --- | --- | --- |
| `10` | VerifyPlayer (merges ItemData/HiScoreData/ProgressionData/AchievementData) | 59 ints joined by `_`: colour, 38 owned flags (item or grant), 20 × `1` |
| `1` | UploadCoin (`Amount`) | the amount as text; adds to the penguin's coins |
| other | — | `1` |
| wrong password | — | `ID_ERROR` |
| unknown username (not a Waddle Forever penguin) | — | `ID_ERROR`, no account created |

## Gecko code

`gecko_capture.txt` is the Dolphin-format Gecko code list. `node ../tools/make_gct.js`
builds `sdcard/codes/R59E4Q.gct` and `sdcard/txtcodes/R59E4Q.txt` from it.
The code patches the six NAS URL strings in `main.dol` from `https://` to
`http://`, and patches NHTTP so an `https://` URL is requested as plain HTTP on
port 80 (for the retail `penguin_maker.rso` submit URL). See the root README for
the address table.

## Scripts

- `set_firewall.ps1` — add/remove Windows Firewall rules for UDP 53, TCP 80, TCP 443 (run as admin; `-Remove` to undo).
- `set_hosts.ps1` — add/remove the hosts-file entries for Dolphin (`127.0.0.1`; run as admin; `-Remove` to undo).
- `console-sink.cjs` — worker thread that prints log lines, so a stalled console (QuickEdit selection) cannot freeze the server.

## Environment variables

`PORT` (80), `HOST` (0.0.0.0), `DNS_PORT` (53), `CPGD_IP` (auto-detected LAN IP),
`UPSTREAM_DNS` (8.8.8.8), `WF_DATA_DIR` (Waddle Forever penguin folder).
