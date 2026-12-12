// Storage, CSV and pay parsing. Pure functions + localStorage; no DOM.

export const STAGES = ['Saved', 'Applied', 'Screening', 'Interview', 'Offer', 'Rejected', 'Withdrawn'];
export const FIELDS = ['id', 'company', 'title', 'link', 'site', 'location', 'pay', 'date', 'stage', 'notes', 'createdAt', 'updatedAt'];

const KEY = {
  jobs: 'sewe-ai:jobs:v1',
  apiKey: 'sewe-ai:anthropic-key',
  resume: 'sewe-ai:resume',
  model: 'sewe-ai:model',
  appliedOps: 'sewe-ai:applied-ops',
};
export const JOBS_KEY = KEY.jobs;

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

// Signed out, jobs live under KEY.jobs. Signed in, under a per-user key (a cache of the account's jobs),
// so one person's account data never mixes with the jobs saved in this browser before signing in.
let jobsKey = KEY.jobs;
export function setScope(userId) { jobsKey = userId ? `sewe-ai:jobs:u:${userId}` : KEY.jobs; }
export const currentJobsKey = () => jobsKey;

function readJobs(key) {
  try {
    const arr = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(arr) ? arr.map(normalizeJob) : [];
  } catch { return []; }
}
export function loadJobs() { return readJobs(jobsKey); }
export function saveJobs(jobs) {
  try { localStorage.setItem(jobsKey, JSON.stringify(jobs)); return true; } catch { return false; }
}
export const loadLocalJobs = () => readJobs(KEY.jobs);
export function clearLocalJobs() { try { localStorage.removeItem(KEY.jobs); } catch { /* ignore */ } }
export function dropUserCache(userId) { try { localStorage.removeItem(`sewe-ai:jobs:u:${userId}`); } catch { /* ignore */ } }
export function getFlag(name) { try { return localStorage.getItem('sewe-ai:flag:' + name); } catch { return null; } }
export function setFlag(name, v) { try { localStorage.setItem('sewe-ai:flag:' + name, v); } catch { /* ignore */ } }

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

// ---------- extension sync ----------
// The Chrome extension queues changes ("ops") and hands them to this page; see bridge.js.
// applyOps is pure: same input, same output, no storage or DOM access.

// Same posting, same key: lowercase host, no #fragment, no trailing slash.
export function linkKey(link) {
  try {
    const u = new URL(link);
    if (!/^https?:$/.test(u.protocol)) return '';
    return (u.protocol + '//' + u.host.toLowerCase() + u.pathname.replace(/\/+$/, '') + u.search);
  } catch { return ''; }
}

function safeLink(link) {
  try { const u = new URL(link); return /^https?:$/.test(u.protocol) ? u.href : ''; } catch { return ''; }
}

const FILLABLE = ['company', 'title', 'link', 'site', 'location', 'pay', 'date', 'notes'];
const str = (v, max = 5000) => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim().slice(0, max);

/**
 * Apply extension ops to a job list.
 * @param {object[]} jobs   current jobs (not mutated)
 * @param {unknown[]} ops   [{id, type:'upsert', job}] | [{id, type:'note', match:{id?, link?}, text}]
 * @param {Set<string>} seen op ids already applied (updated in place)
 * @returns {{jobs, handled: string[], added, updated, noted, dropped}}
 *   handled lists every op id the extension may delete from its outbox, including dropped and repeated ones.
 */
export function applyOps(jobs, ops, seen) {
  const out = jobs.map(j => ({ ...j }));
  const res = { jobs: out, handled: [], added: 0, updated: 0, noted: 0, dropped: 0 };
  const now = new Date().toISOString();
  for (const op of Array.isArray(ops) ? ops : []) {
    if (!op || typeof op !== 'object' || typeof op.id !== 'string' || !op.id || op.id.length > 100) continue;
    res.handled.push(op.id);
    if (seen.has(op.id)) continue;
    let ok = false;
    if (op.type === 'upsert' && op.job && typeof op.job === 'object') {
      const inc = {};
      for (const f of [...FILLABLE, 'stage']) inc[f] = str(op.job[f], f === 'notes' ? 5000 : 500);
      inc.link = safeLink(inc.link);
      if (inc.company || inc.title) {
        const key = linkKey(inc.link);
        const existing = key && out.find(j => linkKey(j.link) === key);
        if (existing) {
          let changed = false;
          for (const f of FILLABLE) if (!existing[f] && inc[f]) { existing[f] = inc[f]; changed = true; }
          if (changed) existing.updatedAt = now;
          res.updated++;
        } else {
          out.push(normalizeJob({ ...inc, stage: inc.stage || 'Saved' }));
          res.added++;
        }
        ok = true;
      }
    } else if (op.type === 'note' && op.match && typeof op.match === 'object') {
      const text = str(op.text, 2000);
      const key = linkKey(str(op.match.link));
      const target = text && (out.find(j => op.match.id && j.id === op.match.id) || (key && out.find(j => linkKey(j.link) === key)));
      if (target) {
        target.notes = target.notes ? target.notes + '\n' + text : text;
        target.updatedAt = now;
        res.noted++;
        ok = true;
      }
    }
    if (ok) seen.add(op.id); else res.dropped++;
  }
  return res;
}

// What the extension gets back: enough to list jobs and match links, nothing more.
export function snapshot(jobs) {
  return jobs.slice(0, 2000).map(j => ({ id: j.id, company: j.company, title: j.title, link: j.link, site: j.site, stage: j.stage, date: j.date, updatedAt: j.updatedAt }));
}
