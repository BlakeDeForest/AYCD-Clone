# HME Studio — iCloud Hide My Email Generator

An AYCD-style bulk generator for iCloud **Hide My Email** (HME) addresses. Paste
a logged-in iCloud session, and create, label, and export hundreds of masked
`@icloud.com` addresses from a clean web UI — or headlessly from the CLI.

> Requires an active **iCloud+** subscription. Apple caps each account at **750**
> Hide My Email addresses.

![web UI: session → generate → results table with CSV export]

## Features

- **Bulk generate + reserve** real HME addresses against Apple's live API.
- **Web UI** (dark, AYCD-style): cookie session, count/label/note, live progress
  bar, results table, copy-all, and CSV export.
- **CLI** for scripted/headless generation with file output.
- **Cookie-based auth** — the same approach the official web app and the popular
  browser extension use. No password or 2FA handling.
- **Resilient**: per-request retries with backoff, and a hard stop when Apple
  reports the 750 cap or an invalid session.
- **Zero runtime dependencies** — just Node ≥ 18 (uses the built-in `http`
  server and global `fetch`).

## How it works

```
cookies ──▶ POST setup.icloud.com/setup/ws/1/validate
                 └─▶ dsid + webservices.premiummailsettings.url
                          ├─▶ POST /v1/hme/generate   → candidate address
                          ├─▶ POST /v1/hme/reserve     → persisted address
                          ├─▶ GET  /v2/hme/list        → existing addresses
                          └─▶ POST /v1/hme/deactivate  → turn one off
```

`generate` returns a candidate; `reserve` commits it with a label/note. "Create"
does both — that's what the bulk loop runs.

## Getting your iCloud cookies

1. Sign in at <https://www.icloud.com> in your browser (iCloud+ account).
2. Open **DevTools → Network**, click any request to `*.icloud.com`.
3. Under **Request Headers**, copy the entire **`Cookie`** value.
4. Paste it into the app (or save it to a file for the CLI).

Cookies expire — re-export when the session stops validating. They are sent only
to your own local server, which proxies Apple; nothing is sent anywhere else.

## Run the web app

```bash
npm start            # or: node src/server.js
# open http://localhost:3000   (PORT env var to change)
```

1. Paste cookies → **Verify session** (shows your account + remaining quota).
2. Set **count / label / note** → **Generate addresses**.
3. Watch the table fill, then **Copy all** or **Export CSV**.

## Run the CLI

```bash
# create 25 addresses, label them, append to a file
node src/cli.js --cookie-file cookies.txt -n 25 -l "shop signups" -o emails.txt

# list existing addresses
ICLOUD_COOKIE="X-APPLE-WEBAUTH-...=...; ..." node src/cli.js --list

node src/cli.js --help
```

| Flag | Description | Default |
| --- | --- | --- |
| `--cookie` / `--cookie-file` | Session cookies (or `ICLOUD_COOKIE` env) | — |
| `-n, --count` | Addresses to create | `1` |
| `-l, --label` | Label per address | `Generated` |
| `--note` | Note per address | — |
| `--delay` | ms between requests | `300` |
| `-o, --out` | Append created addresses to a file | — |
| `--list` | List existing addresses and exit | — |

## Project layout

```
src/
  icloud/client.js   ICloudClient — auth (validate), request signing, webservice URL
  icloud/hme.js      HideMyEmail ops + bulkCreate loop (retries/backoff/cap)
  server.js          Zero-dep HTTP server: static UI + JSON/NDJSON API
  cli.js             Headless bulk generator
public/              Dark web UI (index.html, styles.css, app.js)
test/smoke.test.js   Offline tests (mocked network)
```

## Tests

```bash
npm test    # 9 offline tests, no real iCloud calls
```

## Notes & limits

- **iCloud+ required**; non-subscribers get a clear "no Hide My Email service"
  error on verify.
- **750-address cap** per account — the tool stops and reports when reached.
- Chinese accounts: set the setup host to `setup.icloud.com.cn` (CLI/server
  accept a `setupUrl` override).
- Apple bumps web client build numbers over time; `clientBuildNumber` is
  overridable if a future change requires it.

## Disclaimer

Unofficial. Not affiliated with, endorsed by, or sponsored by Apple. It uses
Apple's private iCloud web endpoints, which can change without notice. Use with
your own account and in line with Apple's terms.

## License

MIT
