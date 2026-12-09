// Browser checks for the extension bridge. Run from anywhere:  node sewe-ai/tests/bridge.browser.cjs
// Needs Playwright (npm i -g playwright) and Chromium. No server needed: requests to
// https://jonathansewe.com/ are answered from this checkout, so the page runs at its real origin.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = 'https://jonathansewe.com';
const ROOT = path.resolve(__dirname, '..', '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
async function serveSite(target) {
  await target.route('https://fonts.googleapis.com/**', r => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await target.route(BASE + '/**', r => {
    let p = decodeURIComponent(new URL(r.request().url()).pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) return r.fulfill({ status: 404, body: '' });
    r.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
}
let failed = 0;
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (!ok && detail ? `  (${detail})` : '')); if (!ok) failed++; };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext(); // one profile: both tabs share localStorage, like real Chrome tabs
  await serveSite(ctx);
  const page = await ctx.newPage();
  const csp = [];
  page.on('console', m => { if (/Content Security Policy/i.test(m.text())) csp.push(m.text()); });

  const replies = [];
  await page.exposeFunction('__reply', (m) => replies.push(m));
  await page.addInitScript(() => window.addEventListener('message', (e) => { if (e.data?.source === 'sewe-ai-app') window.__reply(e.data); }));
  await page.goto(BASE + '/sewe-ai/');
  await page.waitForTimeout(200);
  check('app announces ready on load', replies.some(m => m.type === 'ready' && m.protocol === 1));
  check('status chip hidden before the extension talks', await page.locator('#extStatus').isHidden());

  // 1. A page on another origin frames the tracker and posts fake ops into it → ignored
  const evil = await ctx.newPage();
  await evil.route('https://evil.example/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: `<iframe id="t" src="${BASE}/sewe-ai/"></iframe>` }));
  await evil.goto('https://evil.example/');
  let tf;
  for (let i = 0; i < 50 && !tf; i++) { tf = evil.frames().find(f => f.url().startsWith(BASE)); if (!tf) await evil.waitForTimeout(100); }
  if (!tf) throw new Error('tracker frame never loaded: ' + evil.frames().map(f => f.url()).join(', '));
  await tf.waitForSelector('#jobRows', { state: 'attached' });
  await evil.evaluate(() => document.getElementById('t').contentWindow.postMessage({ source: 'sewe-ai-extension', protocol: 1, type: 'ops', ops: [{ id: 'x1', type: 'upsert', job: { company: 'Evil', title: 'Spoof' } }] }, '*'));
  await evil.waitForTimeout(300);
  const framed = await tf.evaluate(() => JSON.parse(localStorage.getItem('sewe-ai:jobs:v1') || '[]'));
  check('framed by another origin: fake ops ignored', framed.length === 0, JSON.stringify(framed));
  await evil.close();
  // 2. Same window but no/wrong source tag → ignored
  await page.evaluate(() => window.postMessage({ type: 'ops', protocol: 1, ops: [{ id: 'x2', type: 'upsert', job: { company: 'NoTag', title: 'T' } }] }, location.origin));
  await page.evaluate(() => window.postMessage({ source: 'sewe-ai-extension', protocol: 2, type: 'ops', ops: [{ id: 'x3', type: 'upsert', job: { company: 'WrongProto', title: 'T' } }] }, location.origin));
  await page.waitForTimeout(200);
  let stored = await page.evaluate(() => JSON.parse(localStorage.getItem('sewe-ai:jobs:v1') || '[]'));
  check('spoofed / untagged messages ignored', stored.length === 0, JSON.stringify(stored));
  check('status chip still hidden', await page.locator('#extStatus').isHidden());

  // 3. Real extension messages
  replies.length = 0;
  await page.evaluate(() => window.postMessage({ source: 'sewe-ai-extension', protocol: 1, type: 'hello' }, location.origin));
  await page.waitForTimeout(100);
  check('hello → ready', replies.some(m => m.type === 'ready'));
  check('status chip shown', await page.locator('#extStatus').isVisible());
  const ops = [
    { id: 'op-a', type: 'upsert', job: { company: 'Acme', title: 'Security Engineer', link: 'https://www.linkedin.com/jobs/view/1/', site: 'LinkedIn', stage: 'Saved', date: '2026-12-08' } },
    { id: 'op-b', type: 'note', match: { link: 'https://www.linkedin.com/jobs/view/1' }, text: 'AI match 81/100' },
  ];
  await page.evaluate((ops) => window.postMessage({ source: 'sewe-ai-extension', protocol: 1, type: 'ops', ops }, location.origin), ops);
  await page.waitForTimeout(200);
  stored = await page.evaluate(() => JSON.parse(localStorage.getItem('sewe-ai:jobs:v1') || '[]'));
  check('ops applied to localStorage', stored.length === 1 && stored[0].company === 'Acme' && stored[0].notes === 'AI match 81/100', JSON.stringify(stored));
  check('row rendered', (await page.locator('#jobRows tr').count()) === 1);
  const applied = replies.find(m => m.type === 'applied');
  check('applied reply has op ids + snapshot', applied && applied.opIds.join() === 'op-a,op-b' && applied.jobs[0].company === 'Acme' && !('notes' in applied.jobs[0]), JSON.stringify(applied));
  check('toast reports what arrived', /From the Chrome extension: 1 added, 1 note saved/.test(await page.textContent('#toast')), await page.textContent('#toast'));

  // 4. Same ops again (e.g. a second tab or a resend) → no duplicate note
  await page.evaluate((ops) => window.postMessage({ source: 'sewe-ai-extension', protocol: 1, type: 'ops', ops }, location.origin), ops);
  await page.waitForTimeout(200);
  stored = await page.evaluate(() => JSON.parse(localStorage.getItem('sewe-ai:jobs:v1') || '[]'));
  check('resent ops not applied twice', stored.length === 1 && stored[0].notes === 'AI match 81/100', JSON.stringify(stored));

  // 5. Edits in the web app are broadcast to the extension
  replies.length = 0;
  await page.locator('#jobRows tr select.stage').selectOption('Applied');
  await page.waitForTimeout(100);
  const b = replies.find(m => m.type === 'jobs');
  check('stage edit broadcast to extension', b && b.jobs[0].stage === 'Applied', JSON.stringify(replies));

  // 6. Another tab writes → this tab reloads its list
  const page2 = await ctx.newPage();
  await page2.goto(BASE + '/sewe-ai/');
  await page2.evaluate(() => window.postMessage({ source: 'sewe-ai-extension', protocol: 1, type: 'ops', ops: [{ id: 'op-c', type: 'upsert', job: { company: 'Globex', title: 'SOC Analyst' } }] }, location.origin));
  await page.waitForTimeout(300);
  check('other tab sees the new job without reload', (await page.locator('#jobRows tr').count()) === 2);
  await page.locator('#jobRows tr').first().locator('select.stage').selectOption('Interview');
  await page.waitForTimeout(200);
  stored = await page.evaluate(() => JSON.parse(localStorage.getItem('sewe-ai:jobs:v1')));
  check('edit in tab 1 keeps tab 2’s job', stored.length === 2, JSON.stringify(stored.map(j => j.company)));

  check('0 CSP violations', csp.length === 0, csp.join(' | '));
  await browser.close();
  console.log(failed ? `\n${failed} failed` : '\nall passed');
  process.exit(failed ? 1 : 0);
})();
