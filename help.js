#!/usr/bin/env node
'use strict';

console.log(`UCL SEAtS QR Code Viewer — Available Scripts
=============================================

1. Start the QR Code Viewer web server:
   npm start
   (Runs server.js; requires GOOGLE_API_KEY and GOOGLE_SHEETS_KEY in .env)

2. Fetch lectures & QR codes from SEAtS (chronologically ordered):
   npm run fetch-lectures -- -m CASA0017 -s 2026-11-01 -e 2026-12-31 --login
   npm run fetch-lectures -- -m CASA0017,CASA0014 -s 01/11/2026 -e 31/12/2026 -f csv -o lectures.csv

   Or run directly with Node:
   node fetch-lectures.js --help

3. Show this help:
   npm run help
`);
