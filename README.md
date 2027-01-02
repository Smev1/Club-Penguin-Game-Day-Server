# Club Penguin online servers: Game Day (Wii) + Elite Penguin Force / Herbert's Revenge (DS)

Local reimplementations of the online services used by:

- **Club Penguin Game Day!** (Wii, `R59E4Q`) — Nintendo WFC login + Club Penguin account sync.
- **Club Penguin: Elite Penguin Force** (DS, `CLPE`, USA Rev 2) — Nintendo WFC login, Club Penguin
  account login, coin upload, online polls, newsletter and downloadable mission.
- **Club Penguin: Elite Penguin Force - Herbert's Revenge** (DS, `CY9E`, USA) — Nintendo WFC
  login, Club Penguin account validation, progression upload, coin upload and item sync.

All three servers are wired to your real **Waddle Forever** penguin accounts instead of a dummy
backend. They run on Node.js 18+ (tested on Node 26) and work with:

- **CPGD**: Dolphin or a real Wii with the retail disc (Gecko OS + Gecko code).
- **CPEF**: melonDS with a patched copy of the US Rev 2 ROM (one URL changed from `https://`
  to `http://`; the original ROM's WFC/NAS connection still works unpatched).
- **Herbert's Revenge**: melonDS with a patched copy of the USA `CY9E` ROM (same one-URL
  `https://` -> `http://` patch).

No game ROMs, extracted game files, saves, or Waddle Forever files are included in this
repository.

---

## Repository layout

```
cpgd-server/                  Club Penguin Game Day (Wii) server
  server.mjs                  DNS + HTTP (+ optional HTTPS) server
  console-sink.cjs            worker thread for console output
  gecko_capture.txt           Gecko cheat code source (Dolphin format)
  set_firewall.ps1            allow UDP 53 / TCP 80 / TCP 443 through Windows Firewall
  set_hosts.ps1               hosts entries for Dolphin (127.0.0.1)
  sdcard/                     copy to the Wii SD card root
    apps/Gecko1931/           Gecko OS 1.9.3.1 rebuild with Wii Remote Plus support
    codes/R59E4Q.gct          built cheat file for Gecko OS
    txtcodes/R59E4Q.txt       text copy for Cheat Manager / USB loaders
cpef-server/                  Club Penguin: Elite Penguin Force (DS) server
  server.mjs                  DNS + HTTP + SSL 3.0 server, NAS + Club Penguin API + polls
  ssl3.js                     minimal SSL 3.0 server (RC4-MD5 / RC4-SHA) for the DS
  polls.json                  active online poll (question, answers, votes) - edit freely
  newsletter.json             newsletter text + 3 icon IDs - edit freely
  newsletter-image.bin        raw RequestID 9 newsletter image (palette + 4bpp bitmap)
  newsletter.png              preview of the newsletter image
  mission.arc                 downloadable mission archive served for RequestID 7
  console-sink.cjs            worker thread for console output
cpehr-server/                 Club Penguin: Elite Penguin Force - Herbert's Revenge (DS) server
  server.mjs                  DNS + HTTP + SSL 3.0 server, NAS + Club Penguin API (8/1/2/10)
  ssl3.js                     minimal SSL 3.0 server (RC4-MD5 / RC4-SHA) for the DS
  console-sink.cjs            worker thread for console output
patches/
  Club Penguin - Elite Penguin Force (server).bps
                              BPS patch that makes the CPEF console-login URL plain HTTP
  Club Penguin - Elite Penguin Force - Herbert's Revenge (server).bps
                              BPS patch that makes the Herbert's Revenge console-login URL plain HTTP
tools/                        helper / test / extraction scripts (see below)
```

### Accounts = Waddle Forever penguins (shared by all servers)

Accounts are read from Waddle Forever's penguin data folder:

```
%APPDATA%\WaddleForever\data\penguins\*.json      (override with WF_DATA_DIR)
```

- The username must match a Waddle Forever penguin name (case-insensitive).
- Waddle Forever has no passwords, so **any password** is accepted for its accounts.
- Coin uploads are added to that penguin's `coins` and written back to its JSON file
  (only `coins` is modified). The file is re-read before each request so coins earned in
  Waddle Forever are not overwritten by a stale copy.
- Unknown usernames are rejected (CPGD replies `ID_ERROR`; CPEF replies an empty body so
  the game shows "Login failed"). No account is created.
- Penguins created in Waddle Forever after the server starts are picked up on the next request.

Do not keep the same penguin open in Waddle Forever while uploading coins from a console,
or Waddle Forever may overwrite the updated JSON.

---

# Part 1 — Club Penguin Game Day (Wii, `R59E4Q`)

## How the game connects

1. **Nintendo WFC (DWC) NAS** — the game POSTs to `naswii.nintendowifi.net/ac`:
   - `action=login` → `returncd=001`, `token`, `challenge`, ...
   - `action=svcloc` → `returncd=007`, `statusdata=Y`, `servicetoken`
   - profanity check at `/pr`
2. **Club Penguin account API** — `penguin_maker.rso` POSTs to
   `console.clubpenguin.com/submit.php`:
   - `RequestID=5` **VerifyPlayer** (`Username`, `Password`) → plain-text `1` on success,
     `ID_ERROR` for an unknown username.
   - `RequestID=10` **UploadPenguinData** (`Username`, `Password` + `ItemData`, `HiScoreData`,
     `ProgressionData`, `AchievementData`) → plain-text 59-integer `_`-joined reply:
     `colour` + 38 owned-item flags + 20 `1`s.
   - `RequestID=1` **UploadCoin** (`Amount=...`) → reply is the amount as text; the amount is
     added to the penguin's coins in Waddle Forever.
   - Unknown request IDs reply `1`; wrong password or unknown username replies `ID_ERROR`.

The DWC URLs in `main.dol` are `https://` on the retail disc, and the retail RSO URL is
`https://console.clubpenguin.com/submit.php`. The Gecko code below rewrites the NAS URL
strings to `http://` and patches NHTTP so `https://` URLs are requested as plain HTTP on
port 80 (needed because the Wii's IOS SSL stack validates certificates and cannot be made
to trust our local server).

## Run the server

```
cd cpgd-server
node server.mjs
```

On startup it prints the LAN IP it will hand out to the Wii, e.g.:

```
cpgd-server DNS listening on udp 0.0.0.0:53 (upstream 8.8.8.8)
  redirecting naswii.nintendowifi.net, ... -> 192.168.1.50
  set the Wii's primary DNS to 192.168.1.50
cpgd-server capture listening on http://0.0.0.0:80
cpgd-server HTTPS listening on tcp 0.0.0.0:443
```

### Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `80` | HTTP port |
| `HOST` | `0.0.0.0` | bind address (all interfaces, so the Wii can reach it) |
| `DNS_PORT` | `53` | DNS listen port |
| `CPGD_IP` | auto-detected LAN IPv4 | IP handed out for the redirected hostnames |
| `UPSTREAM_DNS` | `8.8.8.8` | DNS used for every other lookup |
| `WF_DATA_DIR` | `%APPDATA%\WaddleForever\data\penguins` | Waddle Forever penguin folder |

### Logs

`cpgd-server/logs/` (git-ignored — may contain session tokens): `requests.jsonl`
(HTTP requests + replies), `dns.log`, `raw.log` (TCP/TLS trace).

### Optional HTTPS listener

For TLS clients the server can also listen on 443 with a self-signed certificate placed at
`cpgd-server/certs/server.crt` and `server.key`. It is **not needed** for the Wii setup below
(NHTTP is patched to use HTTP); generate it with:

```
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout cpgd-server/certs/server.key -out cpgd-server/certs/server.crt \
  -days 3650 -config tools/openssl_cpgd.cnf -sha256
```

The certificate is not committed (git-ignored).

## Dolphin

1. `powershell -ExecutionPolicy Bypass -File cpgd-server\set_hosts.ps1` (as admin) to point
   `naswii.nintendowifi.net` and `console.clubpenguin.com` at `127.0.0.1`.
2. Enable the Gecko code in Dolphin's game properties for `R59E4Q`
   (`%APPDATA%\Dolphin Emulator\GameSettings\R59E4Q.ini`). The code text is
   `cpgd-server/gecko_capture.txt` (the 59-line NAS URL patch is enough for Dolphin; the
   5-line NHTTP patch is harmless).
3. Start the server and log in with a Waddle Forever penguin name.

## Real Wii (retail disc)

Requirements: Homebrew Channel and **Gecko OS** on the SD card. Gecko OS 1.9.3.1 from 2010
does not support Wii Remote Plus (RVL-CNT-01-TR) remotes — use the rebuild included in
`cpgd-server/sdcard/apps/Gecko1931/` (from <https://github.com/iGlitch/GeckoOS>, compiled with
current devkitPro).

1. Copy `cpgd-server/sdcard/` to the SD card root:
   `SD:/apps/Gecko1931/`, `SD:/codes/R59E4Q.gct` (and `SD:/data/gecko/codes/R59E4Q.gct` too if
   that folder exists — Gecko OS prefers `data/gecko` when present).
2. Allow the server through Windows Firewall:
   `powershell -ExecutionPolicy Bypass -File cpgd-server\set_firewall.ps1` (as admin).
3. On the Wii: Internet settings → DNS → Manual → primary = the PC's LAN IP printed by the
   server (secondary `0.0.0.0`). Give the PC a static IP / DHCP reservation — the baked-in
   hostname redirects follow the server's detected LAN IP and will break if it changes.
4. Launch Gecko OS → Config Options: Hook Type `Default`, SD Cheats `YES` → Save Config →
   Launch Game with the disc in the drive.
5. In game: online login → Waddle Forever penguin name (`Testuser`) + any password.

### The Gecko code

`cpgd-server/gecko_capture.txt` (64 lines, 528-byte `R59E4Q.gct`):

1. **59 lines — NAS URLs over HTTP.** Rewrites the six `https://naswii...` strings in
   `main.dol` (`0x80335450`-`0x80335540`) to `http://...`.
2. **5 lines — NHTTP `https://` → plain HTTP on port 80** (`main.dol`):

   | Address | Word | Meaning |
   | --- | --- | --- |
   | `0x80226808` | `38600000` | `li r3, 0` — `useSSL = 0` (was `1`) |
   | `0x8022680C` | `38000050` | `li r0, 0x50` — port 80 (was 443) |
   | `0x80226B40` | `7FA3EB78` | `mr r3, r29` — host prefix length = parsed scheme length |
   | `0x80226B44` | `60000000` | `nop` |
   | `0x80226B94` | `7FA0EB78` | `mr r0, r29` — same for the host copy |

   NHTTP stores the scheme prefix length in `r29` (7 for `http://`, 8 for `https://`) but
   recomputes it later from `isSSL` (`7 + isSSL`). Clearing `isSSL` alone would make the host
   parse as `/console.clubpenguin.com`; the last three writes keep the prefix length correct.

---

# Part 2 — Club Penguin: Elite Penguin Force (DS, `CLPE`)

## What the game's online stack is

1. **Nintendo WFC (DS DWC)** — `conntest.nintendowifi.net` over HTTP, then HTTPS (`nas.nintendowifi.net/ac`)
   with SSL 3.0 only (`RC4-MD5` / `RC4-SHA`): `action=login`, `action=SVCLOC` (upper case from the DS).
2. **Club Penguin console API** — `https://console.clubpenguin.com/submit_uk.php`, POSTed as
   `multipart/form-data`:
   - `RequestID=8` **Account validation** (`UserName`, `Password`) → `001` on success, empty on failure.
   - `RequestID=2` **Upload Coins** (`UserName`, `Password`, `Amount`) → reply is the amount as text;
     the amount is added to the Waddle Forever penguin's `coins`.
   - `RequestID=3` **Online Poll** → `question_answer1_answer2...` (see Custom polls below).
   - `RequestID=4` **Poll vote** (`PollSelection`, 0-based index) → `pct1_pct2...`.
   - `RequestID=5` **Newsletter text/icons** → `topStory_tips_joke_icon1_icon2_icon3`.
   - `RequestID=9` **Newsletter image** → raw 10592-byte BGR555 palette + 4bpp bitmap.
   - `RequestID=7` **Mission download** → raw mission archive (`mission.arc`).
   - RequestID `1` main screen / progression upload → empty (accepted).
3. **DGamer / Disney services** (friends, chat, etc.) are not implemented; requests to
   `*.disney.go.com` / `*.go.com` / `*.dgamer.com` are logged and answered empty.

## Why the DS needs a patched ROM (only for the Club Penguin login)

The DS's WFC library accepts our locally signed SSL certificate chain for
`nas.nintendowifi.net` (see Certificates below), so WFC login works on the original ROM.
But the Club Penguin console code in overlay 0 validates `console.clubpenguin.com` against
public root CAs pinned in the game (Go Daddy Secure Certification Authority / GTE CyberTrust
Global Root), which a local server cannot satisfy.

Like the CP-Chilled DS patch, we change only that one URL in overlay 0:

```
https://console.clubpenguin.com/submit_uk.php  ->  http://console.clubpenguin.com/submit_uk.php
```

The hostname stays the same and is resolved to the PC by our DNS server, so the login now
goes over plain HTTP to `cpef-server`. The original ROM is untouched.

### Option A — apply the BPS patch in the browser (no install)

1. Open <https://www.marcrobledo.com/RomPatcher.js/> (runs locally in the browser; nothing is uploaded).
2. **ROM file** → your original `Club Penguin - Elite Penguin Force (USA) (En,Fr,Es) (Rev 2).nds`.
3. **Patch file** → `patches/Club Penguin - Elite Penguin Force (server).bps`.
4. **Apply patch** and save the output ROM (e.g. `Club Penguin - Elite Penguin Force (server).nds`).

### Option B — patch with the Python script

Requires Python 3 and `pip install ndspy`:

```
python tools/patch_cpef_http.py "Club Penguin - Elite Penguin Force (USA) (En,Fr,Es) (Rev 2).nds" "Club Penguin - Elite Penguin Force (server).nds"
```

`tools/cp_make_bps.py build <original.nds> <patched.nds> <out.bps>` rebuilds the BPS patch if
you ever need to regenerate `patches/...bps` (it needs `tools/epflib.py`).

**Saves:** melonDS stores the save next to the ROM with the same base name. Copy your
original `.sav` to `<patched name>.sav` to keep your progress.

## Certificates (not committed)

The DS SSL stack only trusts a certificate chain ending in Nintendo's original
`Wii NWC Prod 1` client CA (the `clientca.pem` / `clientcakey.pem` files from a standard
Dolphin Wii NAND). Private keys and generated certificates are git-ignored in `cpef-server/certs/`.

Put these two files in `cpef-server/certs/` (from your Dolphin `Wii` folder or a clean source):

```
clientca.pem       Wii NWC Prod 1 client CA (public certificate)
clientcakey.pem    its private key (DER PKCS#1 is fine)
```

Then generate the two pre-made leaves (RSA-1024, SHA-1, valid 2000-2049, signed by the CA):

```
node tools/make_ds_leaf.js
```

This writes `nas-leaf.crt/.key` (for `*.nintendowifi.net`) and `club-leaf.crt/.key` (for
`*.clubpenguin.com`) into `cpef-server/certs/`. For any other hostname the DS resolves via our
DNS (e.g. Disney/DGamer hosts), `server.mjs` generates a matching leaf on demand in
`cpef-server/certs/hosts/` (needs OpenSSL; set `OPENSSL` if it is not in the default Git path).

## Run the server (melonDS on the same PC)

```
cd cpef-server
node server.mjs
```

Expected output:

```
cpef-server DNS listening on udp 0.0.0.0:53 (upstream 8.8.8.8)
  redirecting *.nintendowifi.net / *.disney.go.com / ... -> 192.168.x.x
cpgd-cpef capture listening on http://0.0.0.0:80
cpef-server SSL3 (RC4-MD5/RC4-SHA) listening on tcp 0.0.0.0:443 (certs: nas-leaf, club-leaf)
```

1. In melonDS: Config → Wi-Fi settings → **Direct mode off** (indirect mode gives the DS
   internet access through the PC). Configure the DS's Nintendo WFC connection so its primary
   DNS is the PC's LAN IP printed by the server. On the same PC, `192.168.68.x` is typical; the
   server auto-detects the LAN IP (override with `CPGD_IP`).
2. Open `Club Penguin - Elite Penguin Force (server).nds` in melonDS (with its matching `.sav`).
3. In game: Upload/Download → Connect to Nintendo Wi-Fi Connection. WFC logs in through our
   `/ac` endpoint; then **Select a Club Penguin Account** and type a Waddle Forever penguin
   name + any password. The server validates via `RequestID=8` and replies `001`.
4. Upload Coins sends `RequestID=2`; the amount is added to the penguin's coins in Waddle Forever.
5. Online Poll works from the same menu (see below). Download Newsletter and Download Mission
   also work once the profile is not a Guest profile (they use the same WFC connection).

### Environment variables (cpef-server)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `80` | HTTP port (also serves `/submit_uk.php` for the patched ROM) |
| `HOST` | `0.0.0.0` | bind address |
| `DNS_PORT` | `53` | DNS listen port |
| `SSL_PORT` | `443` | SSL 3.0 port (NAS login) |
| `CPGD_IP` | auto-detected LAN IPv4 | IP handed out for redirected hostnames |
| `UPSTREAM_DNS` | `8.8.8.8` | DNS used for other lookups |
| `WF_DATA_DIR` | `%APPDATA%\WaddleForever\data\penguins` | Waddle Forever penguin folder |
| `OPENSSL` | `C:\Program Files\Git\usr\bin\openssl.exe` fallback | OpenSSL binary for on-demand host certs |

### Logs

`cpef-server/logs/` (git-ignored — may contain tokens): `requests.jsonl` (HTTP requests +
replies), `dns.log`, `raw.log` (TCP/SSL3 trace lines).

## Custom polls

The game's **Online Poll** is configured entirely by `cpef-server/polls.json`. The file is
re-read on every request, so edits apply immediately without restarting the server.

```json
{
  "active": 0,
  "polls": [
    {
      "question": "What is your favourite Elite Penguin Force minigame?",
      "answers": ["Ice Fishing", "Cart Surfer", "Dance Challenge", "Jet Pack"],
      "votes": [0, 0, 0, 0]
    },
    {
      "question": "Do you want more missions?",
      "answers": ["Yes", "No"],
      "percentages": [70, 30]
    }
  ]
}
```

- `active` picks which poll in `polls` is shown (0-based index).
- Each poll has a `question` and **1-4** `answers` (the game UI shows at most 4 buttons).
- Use **either**:
  - `votes` — vote counts (one integer per answer). When a player picks an answer the
    server adds 1 to that entry, writes `polls.json` back to disk, and computes the
    percentages shown after voting (rounded so they sum to 100); or
  - `percentages` — fixed result numbers shown after voting (no votes are recorded).
  If both are present, `votes` wins.
- Keep question/answer text under 150 characters, plain ASCII, and **no underscore `_`**
  (the game protocol uses `_` as its field separator; the server replaces it with a space).
- Polls can be rotated by changing `active`; a single poll object without the wrapper or a
  bare JSON array is also accepted. If `polls.json` is missing, a default poll is created.

Protocol details (reverse engineered from the game's overlay-0 response parser):

| Request | Reply format |
| --- | --- |
| `RequestID=3` (get poll) | `<question>_<answer1>_<answer2>...` |
| `RequestID=4` (submit vote, `PollSelection` = 0-based answer index) | `<pct1>_<pct2>...` |

The game splits request 3's reply on `_` into the question + answer choices, and request 4's
reply into integer percentages displayed as `n%` next to each answer.

## Newsletter and mission download

- **Newsletter**: `cpef-server/newsletter.json` holds `topStory`, `tips`, `joke` (max 150
  chars, ASCII, no `_`) and `icons` (three `NewsIcons/<id>` indices, default `[5, 11, 16]`).
  RequestID 5 returns those joined by `_`; RequestID 9 returns `newsletter-image.bin`
  (32-byte 16-colour palette + 10,560-byte 220x96 4bpp bitmap). The default text is from
  Club Penguin Times issue #274 in Waddle Forever; `tools/build_newsletter.mjs` rebuilds the
  image from Waddle Forever's logo/penguin assets. `newsletter.png` is a preview.
- **Mission**: RequestID 7 returns `cpef-server/mission.arc` (raw `/download.arc` archive,
  must be under `0xC860` bytes). The default archive is *The Puffle Pranksters* DLC mission
  extracted from the preserved DLC save published with TASVideos movie #8393
  (`tools/extract_download_arc.mjs`).

More CPEF details (protocol notes, ROM structure, tools) are in
[`cpef-server/README.md`](cpef-server/README.md).

---

# Part 3 — Club Penguin: Elite Penguin Force - Herbert's Revenge (DS, `CY9E`)

The second DS game uses the same Nintendo WFC `/ac` login and `console.clubpenguin.com`
account endpoint, with a smaller request set found in overlay 0:

| RequestID | Fields sent | Reply expected |
| --- | --- | --- |
| `8` | `UserName`, `Password` | `atoi(reply) != 0` = account valid (`001`); empty = failure |
| `1` | `UserName`, `Password`, `ProgressionData` | `atoi(reply) != 0` = success (`1`) |
| `2` | `UserName`, `Password`, `Amount` | `atoi(reply) > 0` = success; amount added to the Waddle Forever penguin |
| `10` | `UserName`, `Password`, `Length=12`, `Items` (12 chars of `0`/`1`) | reply must be exactly 12 chars; `'1'` grants the matching item (server currently echoes the sent string) |

There are no poll/newsletter/mission-download request builders in this game's overlay 0.
Herbert's Revenge uses the same WFC SSL 3.0 certificate setup as CPEF.

## ROM patch

Apply `patches/Club Penguin - Elite Penguin Force - Herbert's Revenge (server).bps` to
your clean USA `CY9E` ROM with any BPS patcher (e.g. RomPatcher.js), or run:

```
python tools/patch_cpehr_http.py "<clean CY9E ROM>.nds" "<out ROM>.nds"
```

The patch changes only `https://console.clubpenguin.com/submit_uk.php` to `http://` in
overlay 0. Put the patched ROM in `cpehr-server/` (or anywhere) and run:

```
node cpehr-server/server.mjs
```

Stop the other DS server first: both listen on UDP 53, TCP 80 and TCP 443. Full protocol
notes are in [`cpehr-server/README.md`](cpehr-server/README.md).

## Tests

Run from the repository root:

```
node tools/testdns.js          # CPGD DNS answers + forwarding (ports 18080/15353)
node tools/testwaddle.js       # CPGD VerifyPlayer (5), penguin data sync (10), coin upload (1) against Waddle Forever Testuser
node tools/testcpef.js         # CPEF DNS + /ac smoke test (ports 18081/15354)
node tools/testssl3.js         # SSL 3.0 server test: RC4-MD5 + RC4-SHA
node tools/testcpef_ssl.js     # CPEF SSL 3.0 /ac login end-to-end
node tools/testcpef_club.js    # CPEF cert selection, login (001), coins, custom poll, newsletter, mission download
node tools/testcpehr_club.js   # Herbert's Revenge cert selection, login (001), coins, progression, item sync
```

`testcpef_club.js` requires the certs in `cpef-server/certs/` (see Certificates), a Waddle
Forever penguin folder, and temporarily edits `polls.json` while testing then restores it.
`testcpehr_club.js` requires the same certs copied to `cpehr-server/certs/`. Tests back up
and restore logs, the penguin JSON they touch, and `polls.json`.

## Status / limitations

- **CPGD**: `RequestID=5` (VerifyPlayer), `RequestID=10` (UploadPenguinData sync), and
  `RequestID=1` (UploadCoin) are implemented; unknown requests reply `1`. The Gecko code is
  for `R59E4Q` (USA, rev 0) only.
- **CPEF**: WFC/NAS login, account validation, coin upload, custom online poll, newsletter
  download (RequestID 5/9) and mission download (RequestID 7) are implemented. Progression
  upload (RequestID 1) is accepted with an empty reply. All DGamer/Disney features (accounts,
  friends, chat, gifts, unlockables) are not implemented yet.
- **Herbert's Revenge**: WFC/NAS login, account validation (8), progression upload (1), coin
  upload (2) and item sync (10) are implemented. DGamer/Disney features are not implemented.
- Both DS games require a patched ROM copy for the Club Penguin account login (the URL patch
  above); WFC login works on the original ROM as well. The certificate chain uses Nintendo's
  original `Wii NWC Prod 1` client CA; private keys are never committed.

## Credits

- CPGD reply format / request IDs reference: `l700n/Club-Penguin-Game-Day-Wii-Server` (`gameday.py`).
- CPEF account/poll protocol reference: `rocketprogrammer/epf-server`; BLZ overlay decompression
  and CPEF URL patch approach inspired by `ericfox5/CP-Chilled-DS-Patch` (BPS tooling/`epflib.py`).
- Gecko OS by brkirch, Nuke, Y.S, Kenobi; Wii Remote Plus rebuild: `iGlitch/GeckoOS`.
- `dwc-server-advanced` (WiiListZ) for the DS/Wii SSL 3.0 and certificate-chain reference.
- Waddle Forever for the account data format, newspaper issue text and website artwork.
- Preserved CPEF DLC save published with TASVideos movie #8393 (The Puffle Pranksters mission).
- Herbert's Revenge (CY9E) ROM and protocol analysis; BPS patch generated with `tools/make_bps_hr.py`.
- devkitPro/libogc, capstone (RE scripts), ndspy.
