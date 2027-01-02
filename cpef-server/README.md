# cpef-server

Local server work for **Club Penguin: Elite Penguin Force** (Nintendo DS, game code `CLPE`,
USA Rev 2 ROM, 64 MB).

## ROM / extraction

The ROM is parsed without external tools by the scripts in `../tools`:

| Tool | What it does |
| --- | --- |
| `nds_extract.js` | reads the NDS header, dumps `arm9.bin`, `arm7.bin`, banner and the NitroFS (`FNT`/`FAT`) into `extract-cpef/files/` |
| `arc_split.js` | splits the game's `.arc` archives (`fs.arc`, `chunks.arc`) into blobs |
| `ds_lz.js` | Nitro LZ77 decompressor (type bytes 0x10/0x11), used on every `chunks.arc` blob and `.lzc` files |
| `lua51_strings.js` | Lua 5.1 bytecode string-constant dumper |
| `decompile_lua.js` | runs `unluac` (built from source with javac) on all Lua chunks |

Results are in `extract-cpef/`:

- `files/` – NitroFS: `chunks.arc`, `fs.arc`, `DGamer/` (GameData + `dgamer.xml`),
  `DGamerArchive.fun`, `dwc/utility.bin`, `Game.rdt`, `WifiLogos.rdt`, `sound/`, `multiboot/`
- `arm/` – `arm9.bin`, `arm7.bin`, `overlay_0000.bin` … `overlay_0143.bin`
- `chunks_out/` – 646 decompressed Lua chunks (`\x1bLuaQ`), `lua/` – their decompiled source
- `fs_arc/` – 1406 blobs from `fs.arc` (models/textures/audio)

Notes:
- The 144 ARM9 overlays are stored as FAT file ids 0..143 (the overlay table's last
  `file_id` field); each overlay file ends with an 8-byte footer:
  `[u32 (flags<<24)|fileSize][u32 (ramSize - fileSize)]`.
- Overlay code is Thumb and disassembles normally, but their data/string regions are in a
  compressed/encoded form that is not decoded yet (plain ASCII runs with control bytes
  interleaved, e.g. `WIFI_FIR 00 ST`, `x-ww 04 w-form-u 00 r...`). The ARM9 `DWC` string
  tables look the same. The Lua scripts are only mission/room logic; all online code is
  native (ARM9 + overlays).

## What the game's online stack is

1. **Nintendo WFC (DWC)** – DS DWC-Auth against `nas.nintendowifi.net/ac` over HTTP,
   same DWC-base64 form protocol as the Wii NAS: `action=login`, `action=acctcreate`,
   `action=svcloc` (`returncd`, `token`, `challenge`, `datetime` …), plus the
   `conntest` host. Readable strings in the ARM9 confirm the same field names
   (`returncd`, `svcloc`, `svchost`, `token`, `statusdata`, `conntest`, `nas.…/ac`).
2. **Disney DGamer** – the game's actual online features (account, friends, chat, gifts,
   unlockables, etc.) are done by Disney's DGamer middleware (overlays 0…8 + DGamer
   archive, plus an embedded SSL library: `[SDK+UBIQUITOUS:SSL]`). The DGamer config in
   `extract-cpef/files/DGamer/GameData/dgamer.xml` points at
   `https://home.disney.go.com/dgamer/dynamic/config?id=153577`; readable fragments in
   overlay 3 show DGamer HTTP query syntax such as `func=LBG`, `&unspecified=1`,
   `field=`, `cookie:`, etc.

## What the server does today

`server.mjs` (Node 18+):

- **DNS (UDP 53)**: answers queries for the WFC / Disney hostnames with this PC's LAN IP
  and forwards everything else to `UPSTREAM_DNS` (default `8.8.8.8`).
  Redirected: `*.nintendowifi.net`, `*.disney.go.com`, `*.go.com`, `*.disney.com`,
  `*.dgamer.com`, `*.clubpenguin.com`.
- **HTTP (TCP 80)** and **SSL 3.0 (TCP 443)** (custom `ssl3.js`, RC4-MD5/RC4-SHA):
  - `/ac` – DWC NAS: handles `login`, `acctcreate`, `svcloc` with DWC-base64 replies
  - `/pr` – DWC profanity endpoint
  - `/submit_uk.php` – Club Penguin console API (`console.clubpenguin.com`, original
    CPEF protocol as in `rocketprogrammer/epf-server`): RequestID 8 = account
    validation (`UserName`, `Password` → `001` on success, empty on failure; shown as
    "Login failed"), 2 = upload coins (`Amount` is added to the Waddle Forever penguin
    JSON), 3 = online poll, 4 = poll select, 5 = newsletter text/icons, 7 = mission
    download, 9 = newsletter image. Accounts are the Waddle Forever penguins
    (`%APPDATA%\WaddleForever\data\penguins\*.json`); any
    password is accepted for a Waddle Forever penguin name (same rule as cpgd-server).
  - `conntest` hosts – replies `ok`
  - everything else – logged (host, headers, body) to `logs/requests.jsonl` and answered
    with an empty 200, so the DGamer requests can be captured and implemented next.
- **SSL 3.0 certificates**: the DS DWC SSL stack accepts the certificate chain
  `[leaf, clientca]` signed by the original "Wii NWC Prod 1" client CA
  (`certs/clientca.pem`, its key `certs/clientcakey.pem`). `nas-leaf` is used for
  `*.nintendowifi.net`, `club-leaf` for `*.clubpenguin.com`, and a host-specific leaf
  is generated on demand (`certs/hosts/`) for any other hostname (the DS sends no SNI,
  so the leaf is chosen from the last DNS query of the console's IP).
  `tools/make_ds_leaf.js` regenerates the pre-made leaves.
- **Patched ROM for the Club Penguin console login**: the game validates
  `https://console.clubpenguin.com/submit_uk.php` against public root CAs pinned in
  overlay 0 (Go Daddy Secure Certification Authority / GTE CyberTrust Global Root),
  which a local server cannot satisfy. Like the CP-Chilled patch, `tools/patch_cpef_http.py`
  rewrites that one URL in a *copy* of the user's ROM to plain `http://` (same host,
  which our DNS points at this server): the result is
  `Club Penguin - Elite Penguin Force (server).nds`. The copy of the save file
  `Club Penguin - Elite Penguin Force (server).sav` keeps the original progress.
- A worker thread prints log lines so a stalled Windows console cannot freeze the server.

## Custom polls

The game's **Online Poll** (Upload/Download → Online Poll) is served from
`cpef-server/polls.json`. The file is re-read on every request, so editing it takes
effect immediately, without restarting the server. Example:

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

- `active` selects which entry in `polls` is live (0-based).
- Each poll has a `question` and **1–4** `answers` (the game shows at most 4).
- Use **either**:
  - `votes`: an array of vote counts (one per answer). When a player picks an
    answer, the server adds 1 to that entry, saves `polls.json`, and computes the
    displayed percentages (rounded so they add up to 100); or
  - `percentages`: fixed result numbers shown after voting (no votes are stored).
  If both are present, `votes` is used.
- Keep each question/answer under 150 characters, plain ASCII, and **no `_`**
  (the underscore is the protocol's field separator; the server replaces it with a space).
- Multiple polls can sit in `polls` at once — change `active` to switch between
  them. A single poll object without the `{ "polls": [...] }` wrapper, or a bare
  JSON array, is also accepted.
- `polls.json` is created with a default poll on first start if it is missing.

How the game talks to it (RequestID values in `/submit_uk.php`):

| Request | Fields sent | Reply expected by the game |
| --- | --- | --- |
| `RequestID=3` | standard fields + `Language` | `<question>_<answer1>_<answer2>...` |
| `RequestID=4` | standard fields + `Language` + `PollSelection` | `<pct1>_<pct2>...` |

`PollSelection` is the **0-based** answer index (`0` = first answer, up to `3`).
Percentages are plain integers displayed with a `%` sign by the game. (Reverse
engineered from the game's overlay 0 response parser: RequestID 3 splits the reply
on `_` into question + answer list, RequestID 4 parses `_`-separated integers.)

## Newsletter download

The Upload/Download menu's **Download Newsletter** uses two requests:

| Request | Reply |
| --- | --- |
| `RequestID=5` | `topStory_tips_joke_icon1_icon2_icon3` (three strings, each max 150 chars, then three `NewsIcons/<id>` icon numbers) |
| `RequestID=9` | raw 10592-byte image: 32-byte BGR555 palette (16 colours) + 10,560-byte 220x96 4bpp bitmap (low nibble = left pixel) |

The game stores these in the save as one `0x2CF0`-byte block at `0xC960` (text as
UTF-16LE, icon IDs, palette, then image at `0xCD10`). Text and icon IDs live in
`cpef-server/newsletter.json` and are re-read on every request:

```json
{
  "topStory": "The Director needs YOU. ...",
  "tips": "Red puffles love to get in on all the action of Catchin' Waves.",
  "joke": "Q. What is a skunk's favorite sandwich? A. Peanut butter and smelly!",
  "icons": [5, 11, 16]
}
```

The default content comes from Club Penguin Times issue #274 in the Waddle Forever
archives; `newsletter.png` is a preview and `newsletter-image.bin` is the raw RequestID 9
payload. `tools/build_newsletter.mjs` rebuilds both from Waddle Forever's newspaper text
and its website logo/penguin artwork (needs the `Waddle Forever/` folder).

The menu icons stay greyed out until the in-game profile is a non-Guest profile; this is
local game state (a `2D` flag in the profile/WifiContent state), not a server response.

## Mission download

**Download Mission** uses `RequestID=7`. The reply is the raw downloadable-mission archive
(same format as `/download.arc`, ending in a CRC32, max `0xC85F` bytes). The game writes it
to `/download.arc` and copies it into the save at `0x100`. `cpef-server/mission.arc` is
served as-is and re-read when it changes; the default is *The Puffle Pranksters* mission
extracted from the preserved DLC save published with TASVideos movie #8393
(`tools/extract_download_arc.mjs` extracts it from a `.sav`).

Environment: `PORT` (80), `HOST` (0.0.0.0), `DNS_PORT` (53), `CPGD_IP` (auto LAN IP),
`UPSTREAM_DNS` (8.8.8.8).

Run:

```
node cpef-server/server.mjs
```

Smoke test (alternate ports, restores logs):

```
node tools/testcpef.js
```

## TODO

1. Decode the overlay/ARM9 string-table encoding (or reverse the DGamer functions around
   the readable anchors) to recover the DGamer endpoints and request formats.
2. Implement the DGamer server side: dynamic config / `dsconfig.xml`, account
   registration/login, friend list, gifts/chat, unlockables/honors.
3. Test on a DS / melonDS / DeSmuME with the console's DNS pointed at the PC
   (`nas.nintendowifi.net` etc. resolve to the PC via the DNS server).
