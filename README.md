# 📱💺 UCL Seats QRcode Viewer 💺📱   [![Create and publish a Docker image to GitHub Packages](https://github.com/ucl-casa-ce/ucl-seats-qrcode-viewer/actions/workflows/docker-image.yml/badge.svg)](https://github.com/ucl-casa-ce/ucl-seats-qrcode-viewer/actions/workflows/docker-image.yml)
A small webapp to show the UCL Seats code for the Lab on a shared screen automatically. Pairs to a Google Spreadsheet source to link and display the QRCode automatically.

## Endpoints
- Manual: Loads from provided classname and seats number
  - ```https://seats.cetools.org/CASA0017/999999```
- Manual:  Loads from provided seats number
  - ```https://seats.cetools.org/999999```
- Schedule:  Loads from Shared Google Spreadsheet 
  - ```https://seats.cetools.org/schedule```

## Fetching Lectures & QR Codes from SEAtS

Use `fetch-lectures.js` to query SEAtS for one or more modules between two dates, sort sessions chronologically, fetch each lecture's 6-digit QR code, and output rows formatted for the Google Sheet (`Start time of Lecture`, `Module Number`, `QRCode Number`, `URL LINK`).

### Quick Start

```bash
# Show all available scripts and examples
npm run help

# Single module (opens Chrome for UCL Microsoft SSO on first run, outputs TSV)
node fetch-lectures.js -m CASA0017 -s 2026-11-01 -e 2026-12-31 --login

# Multiple modules (reuses saved .seats-auth.json), exported as CSV
node fetch-lectures.js -m CASA0017,CASA0014 -s 01/11/2026 -e 31/12/2026 -f csv -o lectures.csv
```

### Authentication Options
1. **Interactive Chrome SSO (`--login`)**: Opens Chrome to sign in via UCL Microsoft SSO and saves the session to `.seats-auth.json` (git-ignored) for subsequent runs. Use `--logout` to remove the saved session.
2. **Environment / CLI Cookie or Token**: Set `SEATS_COOKIE` and/or `SEATS_ACCESS_TOKEN` in `.env` (or pass `--cookie` / `--token`).

Run `node fetch-lectures.js --help` for all options (`--format tsv|csv|json`, `--out`, `--no-header`, `--full-module-code`, `--concurrency`).
