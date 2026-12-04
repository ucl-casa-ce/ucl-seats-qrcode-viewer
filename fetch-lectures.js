#!/usr/bin/env node
'use strict';

require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

const BASE_URL = 'https://ucl.seats.cloud';
const LECTURES_URL = `${BASE_URL}/angular/#/lectures`;
const GET_BY_DATE_URL = `${BASE_URL}/api/TimetableApi/GetByDate`;
const GET_CHECKIN_CODE_URL = `${BASE_URL}/api/QrProxy/GetCheckInCode`;
const DEFAULT_SESSION_FILE = path.resolve(process.cwd(), '.seats-auth.json');
const DEFAULT_TIMEZONE = process.env.SEATS_TIMEZONE || 'Europe/London';
const VIEWER_BASE_URL = 'https://seats.cetools.org';

function printHelp() {
  console.log(`Usage:
  node fetch-lectures.js --modules CASA0017 --start 2026-11-01 --end 2026-12-31 [options]
  node fetch-lectures.js -m CASA0017,CASA0014 -s 01/11/2026 -e 31/12/2026 [options]

Options:
  -m, --modules <codes>       Module code(s), comma-separated or repeated (e.g. -m CASA0017,CASA0014)
  -s, --start <date>          Start date (YYYY-MM-DD or DD/MM/YYYY)
  -e, --end <date>            End date (YYYY-MM-DD or DD/MM/YYYY)
  -f, --format <type>         Output format: tsv (default), csv, or json
  -o, --out <file>            Write output to a file instead of stdout
      --no-header             Omit header row in tsv/csv output
      --full-module-code      Keep full SEAtS moduleCode (e.g. CASA0017-F7P-T1) instead of CASA0017
      --concurrency <n>       Max concurrent QR code requests (default: 5)

Authentication options (choose either):
  1. Env / CLI Cookie or Token:
      --cookie <string>       Cookie header string (or set SEATS_COOKIE in .env)
      --token <string>        Bearer access token (or set SEATS_ACCESS_TOKEN in .env)
  2. Interactive Browser SSO (Playwright + Chrome):
      --login                 Open Chrome to sign in via UCL Microsoft SSO & save session
      --session-file <path>   Path to saved session JSON (default: .seats-auth.json)
      --logout                Delete saved session file and exit

  -h, --help                  Show this help message

Examples:
  # First-time interactive Chrome SSO login (single module, TSV to stdout):
  node fetch-lectures.js -m CASA0017 -s 2026-11-01 -e 2026-12-31 --login

  # Multiple modules (reusing saved .seats-auth.json), exported as CSV:
  node fetch-lectures.js -m CASA0017,CASA0014 -s 01/11/2026 -e 31/12/2026 -f csv -o lectures.csv

  # Using SEATS_COOKIE / SEATS_ACCESS_TOKEN from .env:
  node fetch-lectures.js -m CASA0017 -s 2026-11-01 -e 2026-12-31
`);
}

/**
 * Parse YYYY-MM-DD or DD/MM/YYYY into { year, month, day } (1-indexed month/day).
 */
function parseDateInput(input) {
  const trimmed = String(input || '').trim();
  let match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (match) {
    return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  }
  match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(trimmed);
  if (match) {
    return { year: Number(match[3]), month: Number(match[2]), day: Number(match[1]) };
  }
  throw new Error(`Invalid date "${input}". Use YYYY-MM-DD or DD/MM/YYYY.`);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toDisplayDate(d) {
  return `${pad2(d.day)}/${pad2(d.month)}/${d.year}`;
}

function toIsoDate(d) {
  return `${d.year}-${pad2(d.month)}-${pad2(d.day)}`;
}

/**
 * Format SEAtS allocationStartDateTime ("2026-11-05T10:00:00") -> "05/11/2026 10:00:00".
 */
function formatLectureStartTime(item) {
  const raw = item.allocationStartDateTime || '';
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(raw);
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]} ${match[4]}:${match[5]}:${match[6]}`;
  }
  if (item.date && item.startTime) {
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(item.date);
    if (dateMatch) {
      const time = item.startTime.length === 5 ? `${item.startTime}:00` : item.startTime;
      return `${dateMatch[3]}/${dateMatch[2]}/${dateMatch[1]} ${time}`;
    }
  }
  return raw;
}

function getSortTimestamp(item) {
  if (item.allocationStartDateTime) {
    const ts = Date.parse(item.allocationStartDateTime);
    if (!Number.isNaN(ts)) return ts;
  }
  if (item.date && item.startTime) {
    const datePart = item.date.slice(0, 10);
    const ts = Date.parse(`${datePart}T${item.startTime}`);
    if (!Number.isNaN(ts)) return ts;
  }
  return 0;
}

function normalizeModuleCode(item, fallbackModule, fullModuleCode) {
  const code = item.moduleCode || fallbackModule || '';
  if (fullModuleCode || !code) return code;
  return code.split('-')[0].trim();
}

function loadSavedSession(sessionFile) {
  if (!fs.existsSync(sessionFile)) return null;
  const raw = fs.readFileSync(sessionFile, 'utf8');
  const data = JSON.parse(raw);
  const cookies = Array.isArray(data.cookies)
    ? data.cookies
        .filter((c) => c.domain && c.domain.includes('seats.cloud'))
        .map((c) => `${c.name}=${c.value}`)
        .join('; ')
    : '';
  return {
    cookie: cookies || data.cookie || '',
    token: data.accessToken || '',
    timezone: data.timezone || DEFAULT_TIMEZONE,
  };
}

/**
 * Launch Google Chrome via playwright-core so the user can complete UCL SSO + MFA,
 * then persist cookies + sessionStorage access-token to sessionFile.
 */
async function interactiveBrowserLogin(sessionFile) {
  let chromium;
  try {
    ({ chromium } = require('playwright-core'));
  } catch (err) {
    throw new Error(
      'playwright-core is required for --login. Run "npm install" first, or use SEATS_COOKIE / --cookie instead.'
    );
  }

  console.error('Launching Chrome for UCL SEAtS sign-in...');
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: false,
  });

  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(LECTURES_URL, { waitUntil: 'domcontentloaded' });

    console.error('Please complete UCL Microsoft sign-in in the Chrome window.');
    console.error('Waiting for SEAtS Teaching Events page to load...');

    // Wait until redirected back to ucl.seats.cloud/angular and the lectures API is usable
    await page.waitForFunction(
      () => {
        if (!window.location.href.startsWith('https://ucl.seats.cloud/angular')) {
          return false;
        }
        // Once Angular renders the shell or lectures page, login is complete
        return Boolean(
          document.querySelector('app-root') &&
            !window.location.href.includes('login.microsoftonline.com') &&
            document.body &&
            document.body.innerText.trim().length > 0
        );
      },
      null,
      { timeout: 5 * 60 * 1000 }
    );

    // Give Angular a moment to finish any initial /Account token fetch
    await page.waitForTimeout(2500);

    const sessionData = await page.evaluate(() => ({
      accessToken: window.sessionStorage.getItem('access-token') || '',
      timezone: window.sessionStorage.getItem('x-time-zone') || '',
    }));

    const cookies = await context.cookies(BASE_URL);
    const payload = {
      savedAt: new Date().toISOString(),
      accessToken: sessionData.accessToken,
      timezone: sessionData.timezone || DEFAULT_TIMEZONE,
      cookies,
    };

    fs.writeFileSync(sessionFile, JSON.stringify(payload, null, 2), { mode: 0o600 });
    console.error(`Session saved to ${sessionFile}`);

    return {
      cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      token: payload.accessToken,
      timezone: payload.timezone,
    };
  } finally {
    await browser.close();
  }
}

function buildAuthHeaders(auth) {
  const headers = {
    Accept: 'application/json, text/plain, */*',
    'Access-Control-Allow-Origin': BASE_URL,
    'X-time-zone': auth.timezone || DEFAULT_TIMEZONE,
    Referer: `${BASE_URL}/angular/`,
  };
  if (auth.cookie) {
    headers.Cookie = auth.cookie;
  }
  if (auth.token) {
    headers.Authorization = auth.token.startsWith('Bearer ')
      ? auth.token
      : `Bearer ${auth.token}`;
  }
  return headers;
}

async function fetchLecturesForModule(moduleCode, start, end, auth) {
  const pageSize = 100;
  let pageNumber = 0;
  const allItems = [];
  let totalRowCount = Infinity;

  while (allItems.length < totalRowCount) {
    const body = {
      searchFilter: moduleCode,
      moduleIds: [],
      groupIds: [],
      schoolIds: [],
      courseIds: [],
      lecturerIds: [],
      siteIds: [],
      buildingIds: [],
      roomIds: [],
      studentIds: [],
      studentPresentIds: [],
      moduleGroupIds: [],
      dayOfWeek: [],
      startDateTime: `${toIsoDate(start)}T00:00:00`,
      endDateTime: `${toIsoDate(end)}T23:59:59`,
      startDate: toDisplayDate(start),
      endDate: toDisplayDate(end),
      time: '',
      timeFromEnd: '',
      quickDate: null,
      isCalendar: false,
      isMonth: false,
      isMandatory: null,
      hasAttendance: null,
      fromAttendance: 0,
      toAttendance: 100,
      customView: null,
      qrOpened: null,
      pageSize,
      pageNumber,
      sortCol: 'startTime',
      sortDir: 'asc',
      totalCount: 0,
    };

    const res = await fetch(GET_BY_DATE_URL, {
      method: 'POST',
      headers: {
        ...buildAuthHeaders(auth),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `Authentication failed (HTTP ${res.status}) calling GetByDate. Refresh SEATS_COOKIE / SEATS_ACCESS_TOKEN or run with --login.`
      );
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`GetByDate failed (HTTP ${res.status}): ${text.slice(0, 300)}`);
    }

    const data = await res.json();
    const items = Array.isArray(data.items) ? data.items : [];
    totalRowCount = typeof data.totalRowCount === 'number' ? data.totalRowCount : items.length;
    allItems.push(...items);

    if (items.length === 0 || items.length < pageSize) {
      break;
    }
    pageNumber += 1;
  }

  return allItems;
}

async function fetchCheckInCode(timetableId, auth) {
  const url = `${GET_CHECKIN_CODE_URL}?id=${encodeURIComponent(timetableId)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: buildAuthHeaders(auth),
  });

  if (res.status === 401 || res.status === 403) {
    throw new Error(
      `Authentication failed (HTTP ${res.status}) calling GetCheckInCode. Refresh credentials or run with --login.`
    );
  }
  if (!res.ok) {
    throw new Error(`GetCheckInCode(${timetableId}) failed with HTTP ${res.status}`);
  }

  const text = (await res.text()).trim();
  try {
    const parsed = JSON.parse(text);
    return parsed == null ? '' : String(parsed).trim();
  } catch {
    return text.replace(/^"|"$/g, '').trim();
  }
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await fn(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatRows(rows, format, includeHeader) {
  if (format === 'json') {
    return JSON.stringify(rows, null, 2);
  }

  const sep = format === 'csv' ? ',' : '\t';
  const formatCell = format === 'csv' ? escapeCsvCell : (v) => String(v ?? '');
  const lines = [];

  if (includeHeader) {
    lines.push(
      ['Start time of Lecture', 'Module Number', 'QRCode Number', 'URL LINK']
        .map(formatCell)
        .join(sep)
    );
  }

  for (const row of rows) {
    lines.push(
      [row.startTime, row.moduleNumber, row.qrCode, row.urlLink].map(formatCell).join(sep)
    );
  }

  return lines.join('\n');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      modules: { type: 'string', short: 'm', multiple: true },
      start: { type: 'string', short: 's' },
      end: { type: 'string', short: 'e' },
      format: { type: 'string', short: 'f', default: 'tsv' },
      out: { type: 'string', short: 'o' },
      'no-header': { type: 'boolean', default: false },
      'full-module-code': { type: 'boolean', default: false },
      concurrency: { type: 'string', default: '5' },
      cookie: { type: 'string' },
      token: { type: 'string' },
      login: { type: 'boolean', default: false },
      'session-file': { type: 'string', default: DEFAULT_SESSION_FILE },
      logout: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help || process.argv.slice(2).length === 0) {
    printHelp();
    return;
  }

  const sessionFile = path.resolve(values['session-file']);

  if (values.logout) {
    if (fs.existsSync(sessionFile)) {
      fs.unlinkSync(sessionFile);
      console.error(`Removed saved session: ${sessionFile}`);
    } else {
      console.error(`No saved session found at: ${sessionFile}`);
    }
    return;
  }

  const rawModules = [...(values.modules || []), ...positionals];
  const modules = Array.from(
    new Set(
      rawModules
        .flatMap((m) => m.split(','))
        .map((m) => m.trim().toUpperCase())
        .filter(Boolean)
    )
  );

  if (modules.length === 0) {
    throw new Error('At least one module code is required (e.g. --modules CASA0017). Run with --help for usage.');
  }
  if (!values.start || !values.end) {
    throw new Error('Both --start and --end dates are required (e.g. --start 2026-11-01 --end 2026-12-31).');
  }

  const start = parseDateInput(values.start);
  const end = parseDateInput(values.end);
  const format = values.format.toLowerCase();
  if (!['tsv', 'csv', 'json'].includes(format)) {
    throw new Error(`Unsupported --format "${values.format}". Use tsv, csv, or json.`);
  }
  const concurrency = Math.max(1, Number.parseInt(values.concurrency, 10) || 5);

  console.error('\n🎓 UCL SEAtS Lecture & QR Code Exporter');
  console.error('========================================');
  console.error(`📅 Date range: ${toDisplayDate(start)} - ${toDisplayDate(end)}`);
  console.error(`📚 Modules:    ${modules.join(', ')}`);

  let auth = {
    cookie: values.cookie || process.env.SEATS_COOKIE || '',
    token: values.token || process.env.SEATS_ACCESS_TOKEN || '',
    timezone: DEFAULT_TIMEZONE,
  };

  if (values.login) {
    console.error('🔐 Auth:       Interactive Chrome SSO');
    auth = await interactiveBrowserLogin(sessionFile);
  } else if (auth.cookie || auth.token) {
    console.error('🔐 Auth:       Cookie / Token');
  } else {
    const saved = loadSavedSession(sessionFile);
    if (saved && (saved.cookie || saved.token)) {
      console.error(`🔐 Auth:       Saved session (${path.basename(sessionFile)})`);
      auth = saved;
    } else {
      throw new Error(
        'No authentication found. Either pass --login to sign in with Chrome, or set SEATS_COOKIE / SEATS_ACCESS_TOKEN in .env (or --cookie / --token).'
      );
    }
  }

  console.error('\n📡 Fetching Lectures');
  console.error('--------------------');
  const byId = new Map();
  const moduleCounts = [];
  for (const moduleCode of modules) {
    process.stderr.write(`🔍 ${moduleCode} (${toDisplayDate(start)} - ${toDisplayDate(end)})... `);
    const items = await fetchLecturesForModule(moduleCode, start, end, auth);
    moduleCounts.push({ moduleCode, count: items.length });
    console.error(`✅ ${items.length} lecture(s)`);
    for (const item of items) {
      if (!byId.has(item.id)) {
        byId.set(item.id, { item, searchedModule: moduleCode });
      }
    }
  }

  const sortedLectures = Array.from(byId.values()).sort(
    (a, b) => getSortTimestamp(a.item) - getSortTimestamp(b.item)
  );

  console.error('\n📊 Module Summary');
  console.error('-----------------');
  for (const { moduleCode, count } of moduleCounts) {
    console.error(`  • ${moduleCode}: ${count} lecture(s)`);
  }
  console.error(`  • Total unique sessions (chronological): ${sortedLectures.length}`);

  console.error('\n📱 Fetching QR Codes');
  console.error('--------------------');
  console.error(`⏳ Fetching check-in codes for ${sortedLectures.length} lecture(s)...`);

  const rows = await mapWithConcurrency(sortedLectures, concurrency, async ({ item, searchedModule }) => {
    let qrCode = '';
    try {
      qrCode = await fetchCheckInCode(item.id, auth);
    } catch (err) {
      console.error(`⚠️  Warning: could not fetch QR code for lecture ${item.id}: ${err.message}`);
    }

    return {
      id: item.id,
      startTime: formatLectureStartTime(item),
      moduleNumber: normalizeModuleCode(item, searchedModule, values['full-module-code']),
      qrCode,
      urlLink: qrCode ? `${VIEWER_BASE_URL}/${qrCode}` : '',
      moduleName: item.module || '',
      room: item.room || '',
    };
  });

  const qrSuccessCount = rows.filter((r) => Boolean(r.qrCode)).length;
  console.error(`✅ Retrieved ${qrSuccessCount}/${rows.length} QR code(s).`);

  const output = formatRows(rows, format, !values['no-header']);

  console.error(`\n📄 Output (${format.toUpperCase()})`);
  console.error('---------------');

  if (values.out) {
    const outPath = path.resolve(values.out);
    fs.writeFileSync(outPath, `${output}\n`, 'utf8');
    console.error(`💾 Wrote ${rows.length} row(s) to ${outPath}`);
  } else if (output) {
    console.log(output);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  parseDateInput,
  formatLectureStartTime,
  getSortTimestamp,
  normalizeModuleCode,
  formatRows,
};
