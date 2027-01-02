# Club Penguin combined server

One Node.js server for all three Club Penguin titles:

- **Club Penguin Game Day!** (Wii, `R59E4Q`) — Nintendo WFC NAS + Club Penguin account sync (`/submit.php`)
- **Club Penguin: Elite Penguin Force** (DS, `CLPE`) — WFC NAS, account validation, coin upload, online poll, newsletter and mission download (`/submit_uk.php`)
- **Club Penguin: Elite Penguin Force - Herbert's Revenge** (DS, `CY9E`) — WFC NAS, account validation, progression upload, coin upload and item sync (`/submit_uk.php`)

All three share the same Waddle Forever account folder and the same DNS / HTTP / SSL 3.0 listeners.

## Run

Stop any other server using TCP 80/443 or UDP 53, then from the repository root:

```
node server/server.mjs
```

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `80` | HTTP port |
| `HOST` | `0.0.0.0` | bind address |
| `DNS_PORT` | `53` | DNS port |
| `SSL_PORT` | `443` | SSL 3.0 port for DS DWC |
| `CPGD_IP` | auto-detected LAN IPv4 | IP returned for redirected hostnames |
| `UPSTREAM_DNS` | `8.8.8.8` | DNS used for other lookups |
| `WF_DATA_DIR` | `%APPDATA%\WaddleForever\data\penguins` | Waddle Forever penguin folder |
| `OPENSSL` | Git/OpenSSL default path | OpenSSL for on-demand DS host certificates |

## Listeners and routing

- **DNS (UDP 53)**: redirects `*.nintendowifi.net`, `*.clubpenguin.com`, `*.disney.go.com`, `*.go.com`, `*.disney.com`, `*.dgamer.com` to this PC; forwards other domains upstream.
- **HTTP (TCP 80)**:
  - `/ac`, `/pr` — Nintendo WFC (DWC) NAS, base64 form encoding
  - `/submit.php` — Club Penguin Game Day (Wii), url-encoded form, plain-text replies
  - `/submit_uk.php` — Club Penguin DS (CPEF and Herbert's Revenge), multipart or url-encoded, plain-text replies
  - `conntest` hosts — `ok`
  - everything else — logged and answered with an empty 200 (DGamer/Disney endpoints are not implemented)
- **SSL 3.0 (TCP 443)**: RC4-MD5 / RC4-SHA DWC listener for the DS games (`ssl3.js`). It presents a leaf for `*.nintendowifi.net` (`nas-leaf`) or `*.clubpenguin.com` (`club-leaf`), chosen from the last DNS lookup of the console, plus on-demand host certificates.

## Accounts

Accounts are Waddle Forever penguins read from `WF_DATA_DIR` (`<id>.json` files):

- The username matches the Waddle Forever penguin name (case-insensitive); unknown names get `ID_ERROR` (CPGD) or an empty reply (DS validation).
- Any password is accepted for a Waddle Forever penguin.
- Coin uploads add the uploaded amount to that penguin's `coins` and write the JSON back (only `coins` changes).
- Do not keep the same penguin open in Waddle Forever while uploading coins.

## Club Penguin Game Day (Wii, `/submit.php`)

Reverse engineered from `penguin_maker.rso` (`WifiRoom::CPCOMAccess`):

| RequestID | Function | Fields | Reply |
| --- | --- | --- | --- |
| `5` | VerifyPlayer | `Username`, `Password` | `1` on success; `ID_ERROR` on unknown user |
| `10` | UploadPenguinData | `Username`, `Password`, `ItemData`, `HiScoreData`, `ProgressionData`, `AchievementData` | 59 underscore-joined integers: `colour` + 38 owned-item flags + 20 `1`s |
| `1` | UploadCoin | `Username`, `Password`, `Amount` | amount text; added to Waddle Forever `coins` |

Unknown request IDs reply `1`.

The Wii's WFC/NAS URLs are rewritten to HTTP by the Gecko code in `server/wii/gecko_capture.txt` (`sdcard/` has the Gecko OS files). For Dolphin, run `server/wii/set_hosts.ps1`; for a real Wii, run `server/wii/set_firewall.ps1` and set the Wii DNS to the PC.

## Club Penguin DS (`/submit_uk.php`)

Both DS games use this endpoint. Fields are `SessionID`, `SVLToken`, `ProductID`, `RequestID`, `UserName`, `Password`, plus per-request fields. Replies are plain text.

### Elite Penguin Force (`CLPE`)

| RequestID | Function | Fields / reply |
| --- | --- | --- |
| `8` | Account validation | `001` on success, empty on failure |
| `2` | Upload coins | `Amount` -> amount text; added to Waddle Forever `coins` |
| `1` | Progression upload | reply `1`; accepted (CPEF ignores body) |
| `3` | Online poll | `<question>_<answer1>_<answer2>...` |
| `4` | Poll vote | `PollSelection` (0-based) -> `<pct1>_<pct2>...` |
| `5` | Newsletter text | `topStory_tips_joke_icon1_icon2_icon3` |
| `9` | Newsletter image | raw 10,592-byte payload: 32-byte BGR555 palette + 10,560-byte 220x96 4bpp bitmap |
| `7` | Mission download | raw mission archive (`mission.arc`, under `0xC860` bytes, ending in CRC32) |

### Herbert's Revenge (`CY9E`)

| RequestID | Function | Fields / reply |
| --- | --- | --- |
| `8` | Account validation | `001` on success (game checks `atoi(reply) != 0`), empty on failure |
| `1` | Progression upload | `ProgressionData` -> `1` on success |
| `2` | Upload coins | `Amount` -> amount text; added to Waddle Forever `coins` |
| `10` | Item sync | `Length=12`, `Items` 12 chars of `0`/`1` -> echoed 12-char string |

## Configurable content

- `server/polls.json` — active online poll (`active`, `polls[]` with `question`, 1-4 `answers`, and `votes` or `percentages`). Re-read on every request; no `_` in text, max 150 chars.
- `server/newsletter.json` — `topStory`, `tips`, `joke` (max 150 chars, ASCII, no `_`) and `icons` (default `[5, 11, 16]`). Re-read on every request.
- `server/newsletter-image.bin` — raw RequestID 9 image (10,592 bytes); `newsletter.png` is a preview. Rebuild with `node tools/build_newsletter.mjs`.
- `server/mission.arc` — mission archive served for RequestID 7. Default is *The Puffle Pranksters* extracted from the preserved DLC save from TASVideos movie #8393.

## Certificates (not committed)

For the DS games' SSL 3.0 WFC login, place these in `server/certs/`:

```
clientca.pem       Wii NWC Prod 1 client CA (public certificate)
clientcakey.pem    its private key
```

Then generate the leaves:

```
node tools/make_ds_leaf.js
```

This creates `nas-leaf.crt/.key` and `club-leaf.crt/.key` (RSA-1024, SHA-1, valid 2000-2049). On-demand certificates for other redirected hostnames are written to `server/certs/hosts/` (requires OpenSSL).

## ROM patches

- **CPEF (`CLPE`):** `patches/Club Penguin - Elite Penguin Force (server).bps` or `python tools/patch_cpef_http.py <clean.nds> <out.nds>`
- **Herbert's Revenge (`CY9E`):** `patches/Club Penguin - Elite Penguin Force - Herbert's Revenge (server).bps` or `python tools/patch_cpehr_http.py <clean.nds> <out.nds>`

Both patches change only `https://console.clubpenguin.com/submit_uk.php` to `http://`.

## Logs

`server/logs/` (git-ignored): `requests.jsonl`, `dns.log`, `raw.log` (TCP/SSL3 trace).
