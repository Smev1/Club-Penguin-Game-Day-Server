# Club Penguin Game Day server

Phase 1: capture server. It runs an HTTP listener and writes every request
from the game to `logs/requests.jsonl`.

## What the extract shows

- `extract/sys/main.dol` contains the Nintendo DWC library
  (`DWC_LOGIN`, `DWC_MATCH_GT2`, `DWC_QR2_REQ`, `DWC_SB_UPDATE`,
  `DWC_UPDATE_SV`, `DWC_GAMESPY`). The game uses Nintendo Wi-Fi Connection.
- DWC account endpoints in the binary:
  `https://naswii.nintendowifi.net/ac` and `.../pr` (test/dev copies too).
- `extract/files/localize/message.en.csv` (lines 173-236) shows the flow:
  1. Connect to Nintendo Wi-Fi Connection.
  2. Verify Club Penguin online account (username/password).
  3. Upload coins.
  4. Sync the penguin with the online account.
- Game scripts live in `.arc` files. `tools/arc_extract.py` unpacks them
  into `extract_scripts/`. They are lightly obfuscated; online logic is
  native code in `main.dol`.

## Run

    node cpgd-server/server.mjs

The server now also runs a DNS server on UDP 53 and listens on all interfaces
(HTTP 80, diagnostic HTTPS 443), so a real Wii on the same network can use it.

### Real Wii

1. Start the server (if port 53 is taken, stop the conflicting service, e.g.
   Internet Connection Sharing / Hyper-V DNS proxy).
2. Allow it through Windows Firewall (run PowerShell as administrator):
   `powershell -ExecutionPolicy Bypass -File cpgd-server\set_firewall.ps1`
3. On the Wii: Internet settings -> DNS server -> set primary DNS to the PC's
   LAN IP printed by the server (e.g. `192.168.68.50`). If the wrong adapter was
   detected, set `CPGD_IP=<pc ip>` before starting the server.
   Other domains are forwarded to `UPSTREAM_DNS` (default `8.8.8.8`).
4. Enable the `CPGD capture: NAS over HTTP` Gecko code in your USB loader /
   Riivolution / Ocarina cheat manager. Without it the game uses HTTPS and
   cannot be served by this HTTP server.
5. In the game's online login use a Waddle Forever penguin name (`Testuser`)
   and any password.

Redirected hostnames: `naswii.nintendowifi.net`,
`naswii.test.nintendowifi.net`, `naswii.dev.nintendowifi.net`,
`console.clubpenguin.com`.

Each HTTP request lands in `logs/requests.jsonl`; DNS lookups land in
`logs/dns.log`.

Environment overrides: `PORT` (80), `HOST` (0.0.0.0), `DNS_PORT` (53),
`CPGD_IP` (auto-detected LAN IP), `UPSTREAM_DNS` (8.8.8.8).

## Club Penguin API (`/submit.php`)

Handlers implemented in `server.mjs` (accounts are Waddle Forever penguins):

| RequestID | Function | Fields | Reply |
| --- | --- | --- | --- |
| `5` | VerifyPlayer (login) | `Username`, `Password` | `1` on success; `ID_ERROR` for unknown username |
| `10` | UploadPenguinData (sync) | `Username`, `Password`, `ItemData`, `HiScoreData`, `ProgressionData`, `AchievementData` | `colour_owned1_..._owned38_1_...` (59 ints) |
| `1` | UploadCoin | `Username`, `Password`, `Amount` | uploaded amount text; added to Waddle Forever `coins` |

## Next steps

1. Add the GameSpy TCP/UDP services (`gp`/`gs`) if the game opens them.
2. Map any remaining online features (e.g. polls) to Waddle Forever.

## Notes on REA

REA (the reverse engineering MCP) was requested. It was not usable here:
no binary tool (`open_binary`) is exposed, and its Rizin command is not
installed (`ERR_REA_WINDOWS_NATIVE`). Analysis used Python string/format
parsing instead.
