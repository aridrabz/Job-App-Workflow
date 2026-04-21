#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const CSV_PATH = path.join(ROOT, 'applications.csv');

const DEFAULT_COLUMNS = [
  'id',
  'company',
  'role',
  'url',
  'platform',
  'status',
  'priority',
  'fit_score',
  'comp_confidence',
  'visa_confidence',
  'location',
  'source',
  'date_found',
  'date_applied',
  'last_updated',
  'duplicate_key',
  'duplicate_of',
  'notes'
];

function today() {
  return new Date().toISOString().slice(0, 10);
}

function slug(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(senior|sr|lead|principal|manager|associate|the|and)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeDuplicateKey(record) {
  return slug(`${normalizeText(record.company)} ${normalizeText(record.role)}`);
}

function parseCsv(content) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const char = content[i];
    const next = content[i + 1];

    if (inQuotes) {
      if (char === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        cell += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (char !== '\r') {
      cell += char;
    }
  }

  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => c !== ''));
}

function formatCsv(rows) {
  return rows.map((row) => row.map(escapeCsv).join(',')).join('\n') + '\n';
}

function escapeCsv(value) {
  const text = String(value ?? '');
  if (/[",\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
  return text;
}

function readRecords() {
  if (!fs.existsSync(CSV_PATH)) return [];
  const raw = fs.readFileSync(CSV_PATH, 'utf8').trim();
  if (!raw) return [];
  const rows = parseCsv(raw);
  const header = rows.shift() || [];
  return rows.map((values) => {
    const record = {};
    for (let i = 0; i < header.length; i++) record[header[i]] = values[i] || '';
    return normalizeRecord(record);
  });
}

function normalizeRecord(record) {
  const next = {};
  for (const key of DEFAULT_COLUMNS) next[key] = record[key] || '';

  next.company = next.company || record.Company || '';
  next.role = next.role || record.Role || '';
  next.url = next.url || '';
  next.platform = next.platform || '';
  next.status = next.status || 'target';
  next.priority = next.priority || inferPriority(next.fit_score);
  next.fit_score = sanitizeScore(next.fit_score);
  next.comp_confidence = sanitizeConfidence(next.comp_confidence);
  next.visa_confidence = sanitizeConfidence(next.visa_confidence);
  next.date_found = next.date_found || today();
  next.last_updated = next.last_updated || next.date_applied || next.date_found || today();
  next.id = next.id || buildId(next);
  next.duplicate_key = next.duplicate_key || computeDuplicateKey(next);
  next.duplicate_of = next.duplicate_of || '';
  return next;
}

function sanitizeScore(value) {
  if (value === '') return '';
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return String(Math.max(0, Math.min(100, Math.round(n))));
}

function sanitizeConfidence(value) {
  const allowed = new Set(['low', 'medium', 'high', '']);
  const normalized = String(value || '').toLowerCase();
  return allowed.has(normalized) ? normalized : '';
}

function inferPriority(fitScore) {
  if (fitScore === undefined || fitScore === null || fitScore === '') return 'medium';
  const n = Number(fitScore);
  if (!Number.isFinite(n)) return 'medium';
  if (n >= 80) return 'high';
  if (n >= 60) return 'medium';
  return 'low';
}

function buildId(record) {
  return `${slug(record.company)}-${slug(record.role).slice(0, 20)}-${Date.now().toString().slice(-6)}`;
}

function writeRecords(records) {
  const rows = [DEFAULT_COLUMNS, ...records.map((record) => DEFAULT_COLUMNS.map((column) => record[column] || ''))];
  fs.writeFileSync(CSV_PATH, formatCsv(rows));
}

function parseArgs(argv) {
  const result = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      result._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      result[key] = true;
    } else {
      result[key] = next;
      i++;
    }
  }
  return result;
}

function findDuplicates(records, candidate) {
  const normalizedUrl = String(candidate.url || '').trim();
  const duplicateKey = computeDuplicateKey(candidate);
  return records.filter((record) => {
    if (normalizedUrl && record.url === normalizedUrl) return true;
    return record.duplicate_key === duplicateKey;
  });
}

function matchesQuery(record, query) {
  const haystack = [
    record.id,
    record.company,
    record.role,
    record.url,
    record.platform,
    record.status,
    record.location,
    record.notes,
    record.priority
  ].join(' ').toLowerCase();
  return haystack.includes(query.toLowerCase());
}

function printRecords(records) {
  if (!records.length) {
    console.log('No matching records.');
    return;
  }
  for (const record of records) {
    console.log([
      `${record.id}`,
      `[${record.status}]`,
      `${record.company} — ${record.role}`,
      record.priority ? `priority=${record.priority}` : '',
      record.fit_score ? `fit=${record.fit_score}` : '',
      record.comp_confidence ? `comp=${record.comp_confidence}` : '',
      record.visa_confidence ? `visa=${record.visa_confidence}` : '',
      record.duplicate_of ? `duplicate_of=${record.duplicate_of}` : '',
      record.url
    ].filter(Boolean).join(' | '));
  }
}

function printHelp() {
  console.log(`Usage:
  node tracker.js migrate
  node tracker.js add --company "Monzo" --role "Senior Finance Business Partner" --url "https://..."
      [--platform Greenhouse] [--status target] [--priority high] [--fit-score 88]
      [--comp-confidence high] [--visa-confidence medium] [--location London]
      [--source linkedin] [--notes "..."] [--allow-duplicate] [--duplicate-of <id>]
  node tracker.js search <query>
  node tracker.js update --id <id> [--status applied] [--date-applied 2026-03-17] [--notes "..."]
  node tracker.js list [--status target]

Confidence values: low | medium | high`);
}

function commandMigrate() {
  const records = readRecords().map((record) => normalizeRecord(record));
  records.sort((a, b) => (a.last_updated < b.last_updated ? 1 : -1));
  writeRecords(records);
  console.log(`Migrated ${records.length} records to enriched schema.`);
}

function commandAdd(args) {
  if (!args.company || !args.role || !args.url) {
    throw new Error('add requires --company, --role, and --url');
  }
  const records = readRecords();
  const record = normalizeRecord({
    company: args.company,
    role: args.role,
    url: args.url,
    platform: args.platform || '',
    status: args.status || 'target',
    priority: args.priority || '',
    fit_score: args['fit-score'] || '',
    comp_confidence: args['comp-confidence'] || '',
    visa_confidence: args['visa-confidence'] || '',
    location: args.location || '',
    source: args.source || '',
    date_found: args['date-found'] || today(),
    date_applied: args['date-applied'] || '',
    last_updated: today(),
    notes: args.notes || '',
    duplicate_of: args['duplicate-of'] || ''
  });

  const duplicates = findDuplicates(records, record);
  if (duplicates.length && !args['allow-duplicate'] && !record.duplicate_of) {
    console.error('Potential duplicate found. Re-run with --allow-duplicate or --duplicate-of <id> if intentional.');
    printRecords(duplicates);
    process.exit(2);
  }

  if (!record.duplicate_of && duplicates.length) {
    const exact = duplicates.find((entry) => entry.url === record.url) || duplicates[0];
    record.duplicate_of = exact.id;
    if (!args.status) record.status = 'duplicate';
  }

  records.unshift(record);
  writeRecords(records);
  console.log(`Added ${record.id}`);
  printRecords([record]);
}

function commandSearch(args) {
  const query = args._.join(' ').trim();
  if (!query) throw new Error('search requires a query');
  const records = readRecords().filter((record) => matchesQuery(record, query));
  printRecords(records);
}

function commandList(args) {
  let records = readRecords();
  if (args.status) records = records.filter((record) => record.status === args.status);
  if (args.priority) records = records.filter((record) => record.priority === args.priority);
  printRecords(records);
}

function commandUpdate(args) {
  if (!args.id) throw new Error('update requires --id');
  const records = readRecords();
  const record = records.find((entry) => entry.id === args.id);
  if (!record) throw new Error(`No record found for id=${args.id}`);

  const editableFields = {
    company: args.company,
    role: args.role,
    url: args.url,
    platform: args.platform,
    status: args.status,
    priority: args.priority,
    fit_score: args['fit-score'],
    comp_confidence: args['comp-confidence'],
    visa_confidence: args['visa-confidence'],
    location: args.location,
    source: args.source,
    date_found: args['date-found'],
    date_applied: args['date-applied'],
    duplicate_of: args['duplicate-of']
  };

  for (const [key, value] of Object.entries(editableFields)) {
    if (value !== undefined) record[key] = value;
  }

  if (args.notes !== undefined) {
    record.notes = record.notes ? `${record.notes} | ${args.notes}` : args.notes;
  }

  if (record.status === 'applied' && !record.date_applied) record.date_applied = today();
  record.fit_score = sanitizeScore(record.fit_score);
  record.comp_confidence = sanitizeConfidence(record.comp_confidence);
  record.visa_confidence = sanitizeConfidence(record.visa_confidence);
  record.priority = record.priority || inferPriority(record.fit_score);
  record.duplicate_key = computeDuplicateKey(record);
  record.last_updated = today();

  writeRecords(records);
  console.log(`Updated ${record.id}`);
  printRecords([record]);
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);

  switch (command) {
    case 'migrate':
      return commandMigrate();
    case 'add':
      return commandAdd(args);
    case 'search':
      return commandSearch(args);
    case 'update':
      return commandUpdate(args);
    case 'list':
      return commandList(args);
    case 'help':
    case '--help':
    case '-h':
    case undefined:
      return printHelp();
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

main();
