// Storage, CSV and pay parsing. Pure functions + localStorage; no DOM.

export const STAGES = ['Saved', 'Applied', 'Screening', 'Interview', 'Offer', 'Rejected', 'Withdrawn'];
export const FIELDS = ['id', 'company', 'title', 'link', 'site', 'location', 'pay', 'date', 'stage', 'notes', 'createdAt', 'updatedAt'];

const KEY = {
  jobs: 'sewe-ai:jobs:v1',
  apiKey: 'sewe-ai:anthropic-key',
  resume: 'sewe-ai:resume',
  model: 'sewe-ai:model',
};

// localStorage can throw (private mode, blocked storage, quota). Never let that crash the app.
export function get(name, fallback = null) {
  try { const v = localStorage.getItem(KEY[name]); return v === null ? fallback : v; } catch { return fallback; }
}
export function set(name, value) {
  try { localStorage.setItem(KEY[name], value); return true; } catch { return false; }
}
export function remove(name) {
  try { localStorage.removeItem(KEY[name]); } catch { /* ignore */ }
}

export function uid() {
  return (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
}

export function normalizeJob(raw) {
  const j = {};
  for (const f of FIELDS) j[f] = raw[f] == null ? '' : String(raw[f]).trim();
  if (!j.id) j.id = uid();
  if (!STAGES.includes(j.stage)) {
    const match = STAGES.find(s => s.toLowerCase() === j.stage.toLowerCase());
    j.stage = match || (j.stage ? j.stage : 'Applied');
    if (!STAGES.includes(j.stage)) j.stage = 'Applied';
  }
  const now = new Date().toISOString();
  if (!j.createdAt) j.createdAt = now;
  if (!j.updatedAt) j.updatedAt = j.createdAt;
  return j;
}

export function loadJobs() {
  try {
    const arr = JSON.parse(get('jobs', '[]'));
    return Array.isArray(arr) ? arr.map(normalizeJob) : [];
  } catch { return []; }
}
export function saveJobs(jobs) { return set('jobs', JSON.stringify(jobs)); }

// ---------- CSV (RFC 4180) ----------
// Spreadsheet apps execute cells starting with = + - @ as formulas ("CSV injection").
// We prefix those with an apostrophe on export and strip it again on import.
const FORMULA = /^[=+\-@\t\r]/;

function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (FORMULA.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function toCsv(jobs) {
  const lines = [FIELDS.join(',')];
  for (const j of jobs) lines.push(FIELDS.map(f => csvCell(j[f])).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n'; // BOM so Excel reads UTF-8
}

export function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const rows = [];
  let row = [], cell = '', i = 0, quoted = false;
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      cell += c; i++; continue;
    }
    if (c === '"') { quoted = true; i++; continue; }
    if (c === ',') { row.push(cell); cell = ''; i++; continue; }
    if (c === '\r' || c === '\n') {
      row.push(cell); rows.push(row); row = []; cell = '';
      i += (c === '\r' && text[i + 1] === '\n') ? 2 : 1; continue;
    }
    cell += c; i++;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

// Header aliases so CSVs from other trackers / spreadsheets import cleanly.
const ALIASES = {
  company: ['company', 'employer', 'organization', 'org'],
  title: ['title', 'job title', 'position', 'role'],
  link: ['link', 'url', 'job link', 'posting'],
  site: ['site', 'source', 'board', 'job board', 'platform'],
  location: ['location', 'city', 'where'],
  pay: ['pay', 'salary', 'compensation', 'comp', 'pay range'],
  date: ['date', 'date applied', 'applied', 'applied on', 'applied date'],
  stage: ['stage', 'status'],
  notes: ['notes', 'note', 'comments'],
  id: ['id'], createdAt: ['createdat', 'created'], updatedAt: ['updatedat', 'updated'],
};

export function jobsFromCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const header = rows[0].map(h => h.trim().toLowerCase());
  const map = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    const idx = header.findIndex(h => names.includes(h));
    if (idx >= 0) map[field] = idx;
  }
  if (map.company == null && map.title == null) throw new Error('CSV needs at least a "company" or "title" column.');
  return rows.slice(1).map(r => {
    const raw = {};
    for (const [field, idx] of Object.entries(map)) {
      let v = (r[idx] ?? '').trim();
      if (v.startsWith("'") && FORMULA.test(v.slice(1))) v = v.slice(1);
      raw[field] = v;
    }
    if (raw.date) raw.date = normalizeDate(raw.date);
    return normalizeJob(raw);
  });
}

function normalizeDate(s) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return isNaN(d) ? s : d.toISOString().slice(0, 10);
}

// ---------- pay ----------
// Returns an annualized number (midpoint of a range) or null.
export function parsePay(input) {
  if (!input) return null;
  const s = String(input).toLowerCase().replace(/,/g, '');
  const hourly = /(\/\s*h(ou)?r|per\s*hour|hourly|\/h\b|an hour)/.test(s);
  const monthly = !hourly && /(\/\s*mo|per\s*month|monthly)/.test(s);
  const nums = [...s.matchAll(/(\d+(?:\.\d+)?)\s*(k|m)?/g)].map(m => {
    let n = parseFloat(m[1]);
    if (m[2] === 'k') n *= 1e3;
    if (m[2] === 'm') n *= 1e6;
    return n;
  }).filter(n => n > 0);
  if (!nums.length) return null;
  const vals = nums.slice(0, 2);
  let mid = vals.reduce((a, b) => a + b, 0) / vals.length;
  if (hourly) mid *= 2080;
  else if (monthly) mid *= 12;
  else if (mid < 1000) mid *= 1000; // "120-140" almost always means $k
  return Math.round(mid);
}

export const PAY_BUCKETS = [
  { label: 'Under $50k', max: 50e3 },
  { label: '$50k–$75k', max: 75e3 },
  { label: '$75k–$100k', max: 100e3 },
  { label: '$100k–$150k', max: 150e3 },
  { label: '$150k–$200k', max: 200e3 },
  { label: '$200k+', max: Infinity },
];
export function payBucket(pay) {
  const n = parsePay(pay);
  if (n == null) return 'Not listed';
  return PAY_BUCKETS.find(b => n < b.max).label;
}
