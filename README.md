# Club Penguin Game Day — online server & Wii setup

A small local reimplementation of the online services used by **Club Penguin Game Day!**
(Wii, `R59E4Q`) so the game can complete its Nintendo Wi-Fi Connection login and sync its
Club Penguin account — wired to a real **Waddle Forever** penguin account instead of a
standalone dummy backend.

It works both in **Dolphin** and on a **real Wii with a retail disc** (Homebrew Channel +
Gecko OS, using a Gecko code to redirect the game's HTTPS calls to our HTTP server).

No game files or Waddle Forever files are included in this repository.

---

## How the game connects

1. **Nintendo WFC (DWC) NAS** — the game POSTs to `naswii.nintendowifi.net/ac`:
   - `action=login` → `returncd=001`, `token`, `challenge`, …
   - `action=svcloc` → `returncd=007`, `statusdata=Y`, `servicetoken`
   - profanity check at `/pr`
2. **Club Penguin account API** — `penguin_maker.rso` POSTs to
   `console.clubpenguin.com/submit.php`:
   - `RequestID=10` **VerifyPlayer** (Username/Password + ItemData/HiScoreData/ProgressionData/AchievementData)
     → reply is a plain-text 59-integer `_`-joined string:
     `colour` + 38 owned-item flags + 20 `1`s.
   - `RequestID=1` **UploadCoin** (`Amount=…`) → reply is the amount as text;
     the amount is added to the penguin's coins in Waddle Forever.
   - `RequestID=5` (penguin data download) is not implemented yet and replies `1`.
   - Unknown request IDs reply `1`; wrong password or unknown username replies `ID_ERROR`.

The DWC URLs in `main.dol` are `https://` on the retail disc, and the retail RSO URL is
`https://console.clubpenguin.com/submit.php`. The Gecko code below rewrites the NAS URL
strings to `http://` and patches NHTTP so `https://` URLs are requested as plain HTTP on
port 80 (needed because the Wii's IOS SSL stack validates certificates and cannot be
made to trust our local server).

## Accounts = Waddle Forever penguins

Accounts are read from Waddle Forever's penguin data folder:

```
%APPDATA%\WaddleForever\data\penguins\*.json      (override with WF_DATA_DIR)
```

- The login username must match a Waddle Forever penguin name (case-insensitive).
- Waddle Forever has no passwords, so any password is accepted for its accounts.
- Coin uploads are added to that penguin's `coins` and written back to its JSON file
  (only `coins` is modified). The file is re-read before each request so coins earned in
  Waddle Forever are not overwritten by a stale copy.
- Unknown usernames are rejected with `ID_ERROR` for every request (login and coin
  uploads too). No account is created.
- Penguins created in Waddle Forever after the server started are picked up automatically
  on the next request.

## Layout

```
cpgd-server/
  server.mjs            DNS + HTTP (+ optional HTTPS) server
  console-sink.cjs      worker thread for console output (console can't stall the server)
  gecko_capture.txt     Gecko cheat code source (Dolphin format)
  set_firewall.ps1      allow UDP 53 / TCP 80 / TCP 443 through Windows Firewall
  set_hosts.ps1         Windows hosts entries for Dolphin (127.0.0.1)
  sdcard/               copy to the Wii SD card root
    README.txt
    codes/R59E4Q.gct      built cheat file for Gecko OS
    txtcodes/R59E4Q.txt   text copy for Cheat Manager / USB loaders
tools/
  make_gct.js           builds the .gct/.txt from cpgd-server/gecko_capture.txt
  gen_gecko.py          generates the https->http URL patch from an extracted main.dol
  testdns.js            offline DNS test (alternate ports, restores logs)
  testwaddle.js         offline VerifyPlayer + coin upload test (restores log + penguin json)
  dnsquery.js           query the running DNS server
  tlstest_wii.js        checks Node TLS server answers the Wii's SSLv2-format ClientHello
  dol_dis.py / xref_scan.py   PowerPC disassembly helpers for main.dol
  openssl_cpgd.cnf      config for the optional self-signed HTTPS certificate
  runtest.mjs / testsubmit*.js  small dev helpers
```

## Run the server

Requires Node.js 18+ (tested on Node 26).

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

`cpgd-server/logs/` (git-ignored — may contain session tokens):
`requests.jsonl` (HTTP requests + replies), `dns.log`, `raw.log` (TCP/TLS trace).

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
does not support Wii Remote Plus (RVL-CNT-01-TR) remotes — use the rebuild from
<https://github.com/iGlitch/GeckoOS> (`Gecko_src/boot.dol`, compiled with current devkitPro).

1. Copy `cpgd-server/sdcard/` to the SD card root:
   `SD:/codes/R59E4Q.gct` (and `SD:/data/gecko/codes/R59E4Q.gct` too if that folder exists —
   Gecko OS prefers `data/gecko` when present).
2. Copy the Gecko OS app to `SD:/apps/GeckoOS/boot.dol` (+ `meta.xml`, `icon.png`).
3. Allow the server through Windows Firewall:
   `powershell -ExecutionPolicy Bypass -File cpgd-server\set_firewall.ps1` (as admin).
4. On the Wii: Internet settings → DNS → Manual → primary = the PC's LAN IP printed by the
   server (secondary `0.0.0.0`). Give the PC a static IP / DHCP reservation — the baked-in
   hostname redirects follow the server's detected LAN IP and will break if it changes.
5. Launch Gecko OS → Config Options: Hook Type `Default`, SD Cheats `YES` → Save Config →
   Launch Game with the disc in the drive.
6. In game: online login → Waddle Forever penguin name (`Testuser`) + any password.

### The Gecko code

`cpgd-server/gecko_capture.txt` (64 lines, 528-byte `R59E4Q.gct`):

1. **59 lines — NAS URLs over HTTP.** Rewrites the six `https://naswii…` strings in
   `main.dol` (`0x80335450`–`0x80335540`) to `http://…`.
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

## Tests

```
node tools/testdns.js      # DNS answers + forwarding (uses ports 18080/15353)
node tools/testwaddle.js   # VerifyPlayer + coin upload against the Waddle Forever Testuser (101.json)
```

Both back up and restore the request log (and, for `testwaddle`, the penguin file).
`testwaddle` expects a Waddle Forever penguin named `Testuser` (id 101) in `WF_DATA_DIR`.

## Status / limitations

- `RequestID=5` (penguin data download / sync) and appearance/progression sync are not
  implemented yet; the server replies `1` to unknown requests.
- Coin upload persistence modifies the Waddle Forever penguin JSON; do not keep that
  penguin open in Waddle Forever while transferring, or Waddle Forever may overwrite it.
- The Gecko code contains game-specific addresses for `R59E4Q` (USA, rev 0) only.

## Credits

- Reply format / request IDs reference: `l700n/Club-Penguin-Game-Day-Wii-Server` (`gameday.py`).
- Gecko OS by brkirch, Nuke, Y.S, Kenobi; Wii Remote Plus rebuild: `iGlitch/GeckoOS`.
- Waddle Forever for the account data format.
- devkitPro/libogc, capstone (RE scripts).
