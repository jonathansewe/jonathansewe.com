// Browser checks for accounts (login, profile, jobs in Supabase). Run:  node sewe-ai/tests/accounts.browser.cjs
// Supabase is replaced by a small fake (auth + the two tables) that keeps each user's rows apart the way
// row-level security does. The real policies are tested against Postgres in tests/rls.test.sh.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = 'https://jonathansewe.com';
const SB = 'https://testproj.supabase.co';
const ROOT = path.resolve(__dirname, '..', '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
let configured = true;
const TEST_CONFIG = `export const SUPABASE_URL = '${SB}';\nexport const SUPABASE_ANON_KEY = 'test-anon-key-0123456789abcdef';\n`;

async function serveSite(ctx) {
  await ctx.route('https://fonts.googleapis.com/**', r => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await ctx.route(BASE + '/**', r => {
    let p = decodeURIComponent(new URL(r.request().url()).pathname);
    if (p === '/sewe-ai/config.js' && configured) return r.fulfill({ status: 200, contentType: 'text/javascript', body: TEST_CONFIG });
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) return r.fulfill({ status: 404, body: '' });
    r.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
}

// ---------- fake Supabase ----------
const db = { users: new Map(), profiles: [], jobs: [] };
const sbLog = [];
let failJobWrites = 0;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function session(u) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const access_token = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: u.id, email: u.email, role: 'authenticated', aud: 'authenticated', exp })}.sig`;
  const user = { id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: new Date().toISOString(), app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
  return { access_token, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'rt-' + u.id, user };
}
function whoFrom(req) {
  const tok = (req.headers()['authorization'] || '').replace(/^Bearer /, '');
  try { const p = JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString()); return p.role === 'authenticated' ? p.sub : null; } catch { return null; }
}
function filters(url) {
  const out = [];
  for (const [k, v] of url.searchParams) {
    if (['select', 'order', 'limit', 'on_conflict', 'columns'].includes(k)) continue;
    if (v.startsWith('eq.')) out.push((r) => String(r[k]) === v.slice(3));
    else if (v.startsWith('in.(')) { const set = v.slice(4, -1).split(',').map(s => s.replace(/^"|"$/g, '')); out.push((r) => set.includes(String(r[k]))); }
  }
  return out;
}
async function fakeSupabase(ctx) {
  await ctx.route(SB + '/**', async (r) => {
    const req = r.request();
    const url = new URL(req.url());
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    sbLog.push({ method: req.method(), path: url.pathname + url.search, body: req.postData() || '', headers: JSON.stringify(req.headers()) });
    const json = (status, data) => r.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: data === undefined ? '' : JSON.stringify(data) });
    const p = url.pathname;
    if (p === '/auth/v1/signup') {
      if ([...db.users.values()].some(u => u.email === body.email)) return json(422, { code: 'user_already_exists', msg: 'User already registered' });
      const u = { id: crypto.randomUUID(), email: body.email, password: body.password };
      db.users.set(u.id, u);
      return json(200, session(u));
    }
    if (p === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'refresh_token') { const u = db.users.get(String(body.refresh_token).slice(3)); return u ? json(200, session(u)) : json(400, { code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }); }
      const u = [...db.users.values()].find(x => x.email === body.email && x.password === body.password);
      return u ? json(200, session(u)) : json(400, { code: 'invalid_credentials', error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials' });
    }
    if (p === '/auth/v1/user') { const id = whoFrom(req); const u = id && db.users.get(id); return u ? json(200, session(u).user) : json(401, { msg: 'invalid JWT' }); }
    if (p === '/auth/v1/logout') return r.fulfill({ status: 204, headers: cors });
    if (p === '/auth/v1/recover') return json(200, {});
    if (p === '/rest/v1/rpc/delete_my_account' && req.method() === 'POST') {
      const id = whoFrom(req);
      if (!id) return json(401, { message: 'permission denied for function delete_my_account' });
      db.users.delete(id); // on delete cascade:
      for (const t of [db.profiles, db.jobs]) for (let i = t.length - 1; i >= 0; i--) if (t[i].user_id === id) t.splice(i, 1);
      return json(204, undefined);
    }
    const m = p.match(/^\/rest\/v1\/(profiles|jobs)$/);
    if (!m) return json(404, { message: 'not found' });
    const table = db[m[1]];
    const uid = whoFrom(req);
    if (!uid) return json(401, { message: 'permission denied' }); // anon: no grants at all
    const mine = (row) => row.user_id === uid; // what row-level security does
    const fs_ = filters(url);
    if (req.method() === 'GET') {
      let rows = table.filter(mine).filter(row => fs_.every(f => f(row)));
      if (/vnd\.pgrst\.object/.test(req.headers()['accept'] || '')) return rows.length ? json(200, rows[0]) : json(406, { code: 'PGRST116', message: 'no rows' });
      return json(200, rows);
    }
    if (req.method() === 'POST') {
      if (m[1] === 'jobs' && failJobWrites > 0) { failJobWrites--; return json(503, { message: 'Service unavailable' }); }
      const rows = [].concat(body);
      const key = m[1] === 'profiles' ? ['user_id'] : ['user_id', 'id'];
      for (const row of rows) {
        if (m[1] === 'jobs' && !row.user_id) row.user_id = uid;
        if (!mine(row)) return json(403, { code: '42501', message: 'new row violates row-level security policy' });
        const i = table.findIndex(x => key.every(k => x[k] === row[k]));
        if (i >= 0) table[i] = { ...table[i], ...row }; else table.push(row);
      }
      return json(201, undefined);
    }
    if (req.method() === 'DELETE') {
      for (let i = table.length - 1; i >= 0; i--) if (mine(table[i]) && fs_.every(f => f(table[i]))) table.splice(i, 1);
      return json(204, undefined);
    }
    return json(405, { message: 'method' });
  });
}

let failed = 0;
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (!ok && detail ? `  (${detail})` : '')); if (!ok) failed++; };
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } return null; };
const localJobs = (pg) => pg.evaluate(() => JSON.parse(localStorage.getItem('sewe-ai:jobs:v1') || '[]'));

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  await serveSite(ctx);
  await fakeSupabase(ctx);
  const csp = [];
  const pageErrors = [];
  const watch = (pg) => {
    pg.on('console', m => { if (/Content Security Policy/i.test(m.text())) csp.push(m.text()); });
    pg.on('pageerror', e => { pageErrors.push(e.message); if (process.env.DEBUG) console.log('PAGE ERROR', e.message); });
  };

  // ---- accounts not configured yet (config.js empty, as committed) ----
  configured = false;
  let page = await ctx.newPage(); watch(page);
  await page.goto(BASE + '/sewe-ai/');
  await page.waitForTimeout(300);
  check('not configured: no Sign in button', await page.locator('#signInBtn').isHidden());
  await page.click('[data-tab="profile"]');
  check('not configured: Profile tab says accounts are not on yet', /not switched on/.test(await page.textContent('#profileGate')));
  await page.close();
  configured = true;

  // ---- signed out, with jobs saved in this browser before accounts existed ----
  page = await ctx.newPage(); watch(page);
  const fromApp = [];
  await page.exposeFunction('__fromApp', (m) => fromApp.push(m));
  await page.addInitScript(() => window.addEventListener('message', (e) => { if (e.data?.source === 'sewe-ai-app') window.__fromApp(e.data); }));
  await page.goto(BASE + '/sewe-ai/');
  await page.evaluate(() => {
    localStorage.setItem('sewe-ai:jobs:v1', JSON.stringify([
      { id: 'l1', company: 'Acme', title: 'Analyst', link: 'https://acme.example/jobs/1', stage: 'Applied', date: '2026-12-01' },
      { id: 'l2', company: 'Globex', title: 'Engineer', link: 'https://globex.example/jobs/2', stage: 'Saved', date: '2026-12-02' }]));
    localStorage.setItem('sewe-ai:anthropic-key', 'sk-ant-test-SECRET');
  });
  await page.reload();
  await page.waitForSelector('#signInBtn:not([hidden])');
  check('signed out: Sign in button shown, tracker works from this browser', (await page.locator('#jobRows tr').count()) === 2);

  // wrong password, then create an account
  const shot = async (name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name + '.png'), fullPage: name === 'profile' }); };
  await page.click('#signInBtn');
  await page.fill('#authEmail', 'jonathan@example.com');
  await page.fill('#authPassword', 'correct-horse-1');
  await page.click('#authSubmit');
  await page.waitForSelector('#authStatus.err');
  await shot('signin');
  check('unknown account: clear error', (await page.textContent('#authStatus')) === 'Wrong email or password.', await page.textContent('#authStatus'));
  await page.fill('#authPassword', 'short');
  await page.click('#authSignUp');
  check('short password refused before any request', /at least 8/.test(await page.textContent('#authStatus')));
  await page.fill('#authPassword', 'correct-horse-1');
  await page.click('#authSignUp');
  await page.waitForSelector('#whoami:not([hidden])');
  check('sign up signs you in and shows your email', (await page.textContent('#whoami')) === 'jonathan@example.com');
  check('tracker says it saves to your account', /Saved to your SEWE AI account/.test(await page.textContent('#trackerSub')));

  // jobs from before signing in: offered once, then moved into the account
  await page.waitForSelector('#importBanner:not([hidden])');
  check('offers to add the 2 browser jobs', /2 jobs are saved in this browser/.test(await page.textContent('#importText')));
  await page.click('#importYes');
  const A = [...db.users.values()][0].id;
  await until(() => db.jobs.filter(j => j.user_id === A).length === 2);
  check('browser jobs uploaded to the account', db.jobs.filter(j => j.user_id === A).map(j => j.company).sort().join() === 'Acme,Globex', JSON.stringify(db.jobs));
  check('signed-out browser list emptied after the move', (await localJobs(page)).length === 0);

  // add, edit and delete jobs → pushed
  await page.click('#addJob');
  await page.fill('#f-company', 'Initech');
  await page.fill('#f-title', 'Data Engineer');
  await page.click('#jobForm button[value="save"]');
  await until(() => db.jobs.some(j => j.company === 'Initech' && j.user_id === A));
  check('new job saved to the account', db.jobs.some(j => j.company === 'Initech' && j.user_id === A));
  page.once('dialog', d => d.accept());
  await page.locator('#jobRows tr', { hasText: 'Globex' }).locator('button.danger').click();
  await until(() => !db.jobs.some(j => j.company === 'Globex'));
  check('deleted job removed from the account', !db.jobs.some(j => j.company === 'Globex'));

  // server hiccup: the change is kept and pushed with the next one
  failJobWrites = 1;
  await page.locator('#jobRows tr', { hasText: 'Acme' }).locator('select.stage').selectOption('Interview');
  await page.waitForSelector('#whoami.err');
  check('failed save is shown, not hidden', /Not saved to your account yet/.test(await page.getAttribute('#whoami', 'title')));
  await page.locator('#jobRows tr', { hasText: 'Initech' }).locator('select.stage').selectOption('Screening');
  await until(() => db.jobs.find(j => j.company === 'Acme')?.stage === 'Interview' && db.jobs.find(j => j.company === 'Initech')?.stage === 'Screening');
  check('after the hiccup both changes reach the account', db.jobs.find(j => j.company === 'Acme')?.stage === 'Interview' && db.jobs.find(j => j.company === 'Initech')?.stage === 'Screening',
    JSON.stringify(db.jobs.map(j => [j.company, j.stage])));
  check('sync error clears once saved', await until(async () => !(await page.getAttribute('#whoami', 'class') || '').includes('err')));

  // profile
  await page.click('[data-tab="profile"]');
  await page.waitForSelector('#profileForm:not([hidden])');
  check('profile email prefilled from the account', (await page.inputValue('#p-email')) === 'jonathan@example.com');
  const vals = { firstName: 'Jonathan', lastName: 'Sewe', phone: '555-0100', address: '1 Main St', city: 'Jersey City', state: 'NJ', zip: '07302',
    linkedin: 'https://linkedin.com/in/test', school: 'NJCU', major: 'Computer Science', gradDate: 'May 2027' };
  for (const [k, v] of Object.entries(vals)) await page.fill('#p-' + k, v);
  await page.selectOption('#p-workAuth', 'Yes');
  await page.selectOption('#p-sponsorship', 'No');
  const w = page.locator('[data-row="workHistory"]').first();
  await w.locator('[data-k="company"]').fill('Fisher Labs');
  await w.locator('[data-k="title"]').fill('Intern');
  await w.locator('[data-k="current"]').check();
  await page.locator('[data-row="answers"] [data-k="answer"]').first().fill('Because the mission fits my work.');
  await page.fill('#p-resumeText', 'Jonathan Sewe. Python, SQL, React. Built a SIEM.');
  await page.click('#profileForm button[type=submit]');
  await page.waitForSelector('#profileStatus.ok');
  await shot('profile');
  const row = db.profiles.find(p => p.user_id === A) || {};
  check('profile saved to the account (columns)', row.first_name === 'Jonathan' && row.last_name === 'Sewe' && row.address === '1 Main St' && row.zip === '07302'
    && row.work_auth === 'Yes' && row.sponsorship === 'No', JSON.stringify(row));
  check('work history and answers saved as lists', row.work_history?.[0]?.company === 'Fisher Labs' && row.work_history[0].current === true
    && row.answers?.[0]?.keywords === 'why, company', JSON.stringify([row.work_history, row.answers]));

  // the extension gets the profile for autofill over the bridge
  fromApp.length = 0;
  await page.evaluate(() => window.postMessage({ source: 'sewe-ai-extension', protocol: 1, type: 'hello' }, location.origin));
  const prof = await until(() => fromApp.find(m => m.type === 'profile'));
  check('extension receives the profile (same names as its autofill)', prof && prof.profile.firstName === 'Jonathan' && prof.profile.city === 'Jersey City'
    && prof.profile.workHistory[0].company === 'Fisher Labs', JSON.stringify(prof || fromApp.map(m => m.type)));

  // reload: still signed in, data comes back from the account
  await page.reload();
  await page.waitForSelector('#whoami:not([hidden])');
  await page.click('[data-tab="profile"]');
  await until(async () => (await page.inputValue('#p-firstName')) === 'Jonathan');
  check('after reload: still signed in, profile loaded', (await page.inputValue('#p-city')) === 'Jersey City');
  check('after reload: work history row restored', (await page.locator('[data-row="workHistory"] [data-k="company"]').first().inputValue()) === 'Fisher Labs');
  check('matcher resume filled from the profile', /Built a SIEM/.test(await page.inputValue('#resume')));
  check('after reload: 2 jobs from the account', (await page.locator('#jobRows tr').count()) === 2);

  // the Anthropic key never goes to Supabase
  check('Anthropic API key never sent to Supabase', !sbLog.some(l => (l.body + l.headers).includes('sk-ant-test-SECRET')));

  // sign out: nothing of the account is left in this browser
  await page.click('#signOutBtn');
  await page.waitForSelector('#signInBtn:not([hidden])');
  const left = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('sewe-ai:jobs:u:') || k === 'sewe-ai:auth'));
  check('sign out removes the account copy and session from this browser', left.length === 0, left.join());
  check('signed out: tracker empty, profile form hidden', (await page.locator('#jobRows tr').count()) === 0 && await page.locator('#profileForm').isHidden());

  // a second user sees none of the first user's data
  await page.click('#signInBtn');
  await page.fill('#authEmail', 'other@example.com');
  await page.fill('#authPassword', 'another-pass-2');
  await page.click('#authSignUp');
  await page.waitForSelector('#whoami:not([hidden])');
  await page.waitForTimeout(500);
  await page.click('[data-tab="profile"]');
  check('second user: no jobs and an empty profile', (await page.locator('#jobRows tr').count()) === 0 && (await page.inputValue('#p-firstName')) === '');
  check('second user: no offer to import (nothing left in the browser)', await page.locator('#importBanner').isHidden());

  // the second user deletes their account
  const B = [...db.users.values()].find(u => u.email === 'other@example.com').id;
  await page.click('[data-tab="tracker"]');
  await page.click('#addJob');
  await page.fill('#f-company', 'Hooli');
  await page.fill('#f-title', 'Analyst');
  await page.click('#jobForm button[value="save"]');
  await until(() => db.jobs.some(j => j.user_id === B));
  await page.click('[data-tab="profile"]');
  page.once('dialog', d => d.dismiss());
  await page.click('#deleteAccountBtn');
  await page.waitForTimeout(300);
  check('delete account: Cancel keeps everything', db.users.has(B) && db.jobs.some(j => j.user_id === B));
  page.once('dialog', d => d.accept());
  await page.click('#deleteAccountBtn');
  await page.waitForSelector('#signInBtn:not([hidden])');
  const leftB = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('sewe-ai:jobs:u:') || k === 'sewe-ai:auth'));
  check('delete account: login and jobs gone from the server, first user untouched',
    !db.users.has(B) && !db.jobs.some(j => j.user_id === B) && db.jobs.filter(j => j.user_id === A).length === 2, JSON.stringify(db.jobs));
  check('delete account: nothing of it left in this browser', leftB.length === 0 && (await page.locator('#jobRows tr').count()) === 0, leftB.join());

  // sign in again as the first user
  await page.click('#signInBtn');
  await page.fill('#authEmail', 'jonathan@example.com');
  await page.fill('#authPassword', 'correct-horse-1');
  await page.click('#authSubmit');
  await page.waitForSelector('#whoami:not([hidden])');
  await until(async () => (await page.locator('#jobRows tr').count()) === 2);
  check('signing back in brings the jobs back', (await page.locator('#jobRows tr').count()) === 2);

  check('0 CSP violations', csp.length === 0, csp.join(' | '));
  check('0 JavaScript errors on the page', pageErrors.length === 0, pageErrors.join(' | '));
  await browser.close();
  console.log(failed ? `\n${failed} failed` : '\nall passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
