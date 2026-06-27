#!/usr/bin/env node
'use strict';

const fs = require('fs');
const { ICloudClient } = require('./icloud/client');
const { HideMyEmail, bulkCreate } = require('./icloud/hme');

const USAGE = `
iCloud Hide My Email — CLI bulk generator

Usage:
  node src/cli.js [options]

Auth (one required):
  --cookie "<string>"      Raw Cookie header from a logged-in icloud.com session
  --cookie-file <path>     Read the cookie string from a file
  (falls back to the ICLOUD_COOKIE env var)

Options:
  -n, --count <number>     How many addresses to create        (default 1)
  -l, --label <text>       Label stored on each address        (default "Generated")
      --note <text>        Note stored on each address
      --delay <ms>         Delay between requests               (default 300)
  -o, --out <file>         Append created addresses to a file
      --list               Just list existing addresses and exit
  -h, --help               Show this help

Examples:
  node src/cli.js --cookie-file cookies.txt -n 25 -l "shop" -o emails.txt
  ICLOUD_COOKIE="..." node src/cli.js --list
`;

function parseArgs(argv) {
  const args = { count: 1, label: 'Generated', note: '', delay: 300 };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    switch (a) {
      case '-h': case '--help': args.help = true; break;
      case '--list': args.list = true; break;
      case '--cookie': args.cookie = next(); break;
      case '--cookie-file': args.cookieFile = next(); break;
      case '-n': case '--count': args.count = parseInt(next(), 10); break;
      case '-l': case '--label': args.label = next(); break;
      case '--note': args.note = next(); break;
      case '--delay': args.delay = parseInt(next(), 10); break;
      case '-o': case '--out': args.out = next(); break;
      default:
        console.error(`Unknown option: ${a}`);
        process.exit(1);
    }
  }
  return args;
}

function resolveCookie(args) {
  if (args.cookie) return args.cookie;
  if (args.cookieFile) return fs.readFileSync(args.cookieFile, 'utf8').trim();
  if (process.env.ICLOUD_COOKIE) return process.env.ICLOUD_COOKIE;
  return null;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log(USAGE);
    return;
  }

  const cookie = resolveCookie(args);
  if (!cookie) {
    console.error('Error: no cookie provided. See --help.');
    process.exit(1);
  }

  const client = new ICloudClient(cookie);
  process.stdout.write('Authenticating… ');
  const account = await client.authenticate();
  console.log(`ok (${account.email || account.dsid})`);

  const hme = new HideMyEmail(client);

  if (args.list) {
    const list = await hme.list();
    console.log(`\n${list.length} address(es) on account (cap 750):\n`);
    for (const e of list) {
      const flag = e.isActive === false ? '✗' : '✓';
      console.log(`  ${flag} ${e.hme}  ${e.label ? '— ' + e.label : ''}`);
    }
    return;
  }

  const count = Math.max(1, Math.min(750, args.count || 1));
  console.log(`\nGenerating ${count} address(es)…\n`);

  const outStream = args.out ? fs.createWriteStream(args.out, { flags: 'a' }) : null;

  const result = await bulkCreate(hme, count, {
    label: args.label,
    note: args.note,
    delayMs: args.delay,
    onProgress: (p) => {
      if (p.ok) {
        console.log(`  [${p.index + 1}/${p.total}] ${p.record.hme}`);
        if (outStream) outStream.write(p.record.hme + '\n');
      } else {
        console.error(`  [${p.index + 1}/${p.total}] failed: ${p.error}`);
      }
    },
  });

  if (outStream) outStream.end();

  console.log(`\nDone — ${result.created.length} created, ${result.errors.length} failed.`);
  if (result.stopped) console.log(`Stopped early: ${result.stopped}`);
}

main().catch((err) => {
  console.error('\nError:', err.message);
  if (err.body) console.error(JSON.stringify(err.body, null, 2));
  process.exit(1);
});
