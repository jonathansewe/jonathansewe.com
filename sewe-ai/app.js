import * as store from './store.js';
import { initBridge } from './bridge.js';
import * as account from './account.js';
import { STAGES, PAY_BUCKETS } from './store.js';

const $ = (sel) => document.querySelector(sel);

// Tiny DOM builder. Text always goes in via textContent, so pasted CSVs or model output can never inject HTML.
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2200);
}

function safeUrl(u) {
  try { const url = new URL(u); return /^https?:$/.test(url.protocol) ? url.href : null; } catch { return null; }
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied'); }
  catch {
    const ta = h('textarea', {}, text); document.body.append(ta); ta.select();
    try { document.execCommand('copy'); toast('Copied'); } catch { toast('Copy failed — select and copy manually'); }
    ta.remove();
  }
}

// ======================= state =======================
let jobs = store.loadJobs();
let sort = { key: 'date', dir: -1 };

let bridge = null; // Chrome extension link, set up in init()

function persist({ push = true } = {}) {
  if (!store.saveJobs(jobs)) toast('Could not save — browser storage is blocked or full');
  renderAll();
  bridge?.broadcast(jobs);
  if (push) account.onJobsChanged(jobs);
}

// ======================= tabs =======================
function showTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
  document.querySelectorAll('.panel').forEach(p => { p.hidden = p.id !== 'panel-' + name; });
  try { sessionStorage.setItem('sewe-ai:tab', name); } catch { /* ignore */ }
  if (name === 'dashboard') renderDashboard();
}

// ======================= tracker =======================
function filteredJobs() {
  const q = $('#search').value.trim().toLowerCase();
  const stage = $('#stageFilter').value;
  const list = jobs.filter(j =>
    (!stage || j.stage === stage) &&
    (!q || [j.company, j.title, j.site, j.location, j.pay, j.notes].some(v => v.toLowerCase().includes(q))));
  const { key, dir } = sort;
  const val = (j) => key === 'pay' ? (store.parsePay(j.pay) ?? -1)
    : key === 'stage' ? STAGES.indexOf(j.stage)
    : key === 'date' ? (j.date || j.createdAt.slice(0, 10))
    : j[key].toLowerCase();
  return list.sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * dir);
}

function renderTable() {
  const rows = filteredJobs();
  const tbody = $('#jobRows');
  tbody.replaceChildren(...rows.map(j => {
    const url = safeUrl(j.link);
    const stageSel = h('select', { class: 'stage', 'aria-label': 'Stage', onchange: (e) => updateJob(j.id, { stage: e.target.value }) },
      STAGES.map(s => h('option', { value: s, selected: s === j.stage }, s)));
    return h('tr', {},
      h('td', { class: 'company' }, j.company),
      h('td', {}, h('span', { class: 'title' }, url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, j.title || url) : j.title)),
      h('td', {}, j.site),
      h('td', {}, j.location),
      h('td', { class: 'nowrap' }, j.pay),
      h('td', { class: 'nowrap mono' }, j.date),
      h('td', {}, stageSel),
      h('td', { class: 'actions' },
        h('button', { class: 'btn small', onclick: () => openDialog(j) }, 'Edit'), ' ',
        h('button', { class: 'btn small danger', onclick: () => deleteJob(j) }, 'Delete')));
  }));
  $('#emptyState').hidden = jobs.length > 0;
  $('#countLine').textContent = jobs.length
    ? `Showing ${rows.length} of ${jobs.length} application${jobs.length === 1 ? '' : 's'}.` : '';
  document.querySelectorAll('th[data-sort]').forEach(th => {
    th.querySelector('.arrow')?.remove();
    if (th.dataset.sort === sort.key) th.append(h('span', { class: 'arrow' }, sort.dir > 0 ? ' ↑' : ' ↓'));
  });
}

function updateJob(id, patch) {
  const j = jobs.find(x => x.id === id);
  if (!j) return;
  Object.assign(j, patch, { updatedAt: new Date().toISOString() });
  persist();
}

function deleteJob(j) {
  if (!confirm(`Delete ${j.title || 'this job'} at ${j.company || 'this company'}?`)) return;
  jobs = jobs.filter(x => x.id !== j.id);
  persist();
  toast('Deleted');
}

function openDialog(job) {
  const form = $('#jobForm');
  form.reset();
  $('#dialogTitle').textContent = job ? 'Edit job' : 'Add job';
  const data = job || { stage: 'Applied', date: new Date().toISOString().slice(0, 10) };
  for (const el of form.elements) if (el.name && data[el.name] != null) el.value = data[el.name];
  // datalists from what's already tracked, for consistent dashboard grouping
  const uniq = (f) => [...new Set(jobs.map(j => j[f]).filter(Boolean))].sort();
  $('#siteList').replaceChildren(...uniq('site').map(v => h('option', { value: v })));
  $('#locationList').replaceChildren(...uniq('location').map(v => h('option', { value: v })));
  $('#jobDialog').returnValue = ''; // else Esc would replay the previous "save"
  $('#jobDialog').showModal();
  $('#f-company').focus();
}

function onDialogClose() {
  const dlg = $('#jobDialog');
  if (dlg.returnValue !== 'save') return;
  const fd = Object.fromEntries(new FormData($('#jobForm')));
  if (fd.id) {
    updateJob(fd.id, store.normalizeJob({ ...jobs.find(j => j.id === fd.id), ...fd }));
    toast('Saved');
  } else {
    delete fd.id;
    jobs.push(store.normalizeJob(fd));
    persist();
    toast('Added');
  }
}

function exportCsv() {
  if (!jobs.length) return toast('Nothing to export yet');
  const blob = new Blob([store.toCsv(jobs)], { type: 'text/csv;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `sewe-ai-applications-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importCsv(file) {
  try {
    const incoming = store.jobsFromCsv(await file.text());
    if (!incoming.length) return toast('No rows found in that CSV');
    const byId = new Map(jobs.map(j => [j.id, j]));
    let added = 0, updated = 0;
    for (const j of incoming) {
      if (byId.has(j.id)) { Object.assign(byId.get(j.id), j); updated++; }
      else { jobs.push(j); byId.set(j.id, j); added++; }
    }
    persist();
    toast(`Imported: ${added} added, ${updated} updated`);
  } catch (e) {
    alert('Import failed: ' + e.message);
  }
}

// ======================= dashboard =======================
function countBy(list, fn) {
  const m = new Map();
  for (const j of list) { const k = fn(j); m.set(k, (m.get(k) || 0) + 1); }
  return m;
}

// Group free-text values case-insensitively, keep the most common spelling as the label.
function countText(list, field, empty) {
  const groups = new Map();
  for (const j of list) {
    const raw = j[field].trim();
    const key = raw.toLowerCase() || '\0';
    const g = groups.get(key) || { n: 0, spellings: new Map() };
    g.n++; g.spellings.set(raw, (g.spellings.get(raw) || 0) + 1);
    groups.set(key, g);
  }
  return [...groups.entries()].map(([k, g]) => [k === '\0' ? empty : [...g.spellings].sort((a, b) => b[1] - a[1])[0][0], g.n]);
}

function topN(entries, n = 8) {
  const sorted = entries.sort((a, b) => b[1] - a[1]);
  if (sorted.length <= n) return sorted;
  const rest = sorted.slice(n - 1).reduce((s, e) => s + e[1], 0);
  return [...sorted.slice(0, n - 1), ['Other', rest]];
}

// Single-series horizontal bars: one hue (gold), value labels in text color, % share on hover/inline.
function renderBars(el, entries) {
  const total = entries.reduce((s, e) => s + e[1], 0);
  const max = Math.max(1, ...entries.map(e => e[1]));
  if (!total) { el.replaceChildren(h('span', { class: 'hint' }, 'No data yet')); return; }
  el.replaceChildren(...entries.map(([label, n]) => {
    const pct = Math.round((n / total) * 100);
    const fill = h('div', { class: n ? 'fill nz' : 'fill' });
    fill.style.width = (n / max) * 100 + '%';
    return h('div', { class: 'rowhit', title: `${label}: ${n} (${pct}%)` },
      h('span', { class: 'lbl' }, label),
      h('div', { class: 'track', role: 'img', 'aria-label': `${label}: ${n} (${pct}%)` }, fill),
      h('span', { class: 'num' }, n, h('small', {}, pct + '%')));
  }));
}

function renderDashboard() {
  const total = jobs.length;
  const applied = jobs.filter(j => j.stage !== 'Saved').length;
  const responded = jobs.filter(j => ['Screening', 'Interview', 'Offer'].includes(j.stage)).length;
  const interviews = jobs.filter(j => ['Interview', 'Offer'].includes(j.stage)).length;
  const offers = jobs.filter(j => j.stage === 'Offer').length;
  const active = jobs.filter(j => !['Rejected', 'Withdrawn'].includes(j.stage)).length;
  const rate = applied ? Math.round((responded / applied) * 100) : 0;
  const tile = (k, v, extra) => h('div', { class: 'tile' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v, extra ? h('small', {}, ' ' + extra) : null));
  $('#tiles').replaceChildren(
    tile('Tracked', total),
    tile('Active', active),
    tile('Response rate', rate + '%', `${responded}/${applied}`),
    tile('Interviews', interviews),
    tile('Offers', offers));

  const byStage = countBy(jobs, j => j.stage);
  renderBars($('#chartStage'), STAGES.map(s => [s, byStage.get(s) || 0]));
  const byPay = countBy(jobs, j => store.payBucket(j.pay));
  renderBars($('#chartPay'), [...PAY_BUCKETS.map(b => b.label), 'Not listed'].map(l => [l, byPay.get(l) || 0]).filter(([l, n]) => n || l !== 'Not listed'));
  renderBars($('#chartSite'), topN(countText(jobs, 'site', 'Not listed')));
  renderBars($('#chartLocation'), topN(countText(jobs, 'location', 'Not listed')));
}

// ======================= matcher =======================
let aiModule = null;
let controller = null;

function renderKeyState() {
  const has = !!store.get('apiKey');
  $('#keyState').textContent = has ? 'A key is saved in this browser.' : 'No key saved. Get one at console.anthropic.com → API keys.';
  $('#apiKey').value = '';
  $('#apiKey').placeholder = has ? '•••••••• saved (paste to replace)' : 'sk-ant-…';
}

function renderLinkJobOptions() {
  const sel = $('#linkJob');
  const current = sel.value;
  sel.replaceChildren(h('option', { value: '' }, '— none —'),
    ...jobs.map(j => h('option', { value: j.id, selected: j.id === current }, `${j.company} — ${j.title}`)));
}

function setStatus(text, busy) {
  $('#matchStatus').replaceChildren(...(busy ? [h('span', { class: 'dot' })] : []), text);
}

function showError(msg) {
  $('#matchError').replaceChildren(msg ? h('div', { class: 'error' }, msg) : '');
}

async function runMatch() {
  showError('');
  const apiKey = $('#apiKey').value.trim() || store.get('apiKey');
  const jobDescription = $('#jd').value.trim();
  const resume = $('#resume').value.trim();
  const questions = $('#questions').value.split('\n').map(s => s.trim()).filter(Boolean);
  if (!apiKey) return showError('Add your Anthropic API key first.');
  if (jobDescription.length < 80) return showError('Paste the full job description (it looks too short).');
  if (resume.length < 80) return showError('Paste your resume (it looks too short).');

  if ($('#rememberResume').checked) store.set('resume', resume);

  $('#runMatch').disabled = true;
  $('#cancelMatch').hidden = false;
  $('#matchResult').hidden = true;
  setStatus('Loading Claude SDK…', true);
  controller = new AbortController();
  const started = Date.now();
  try {
    aiModule ??= await import('./ai.js');
    setStatus('Claude is reading the posting and your resume…', true);
    const { result, usage, servedBy } = await aiModule.analyzeMatch({
      apiKey, model: $('#model').value, jobDescription, resume, questions,
      signal: controller.signal,
      onProgress: (n) => setStatus(`Writing… ${n.toLocaleString()} characters`, true),
    });
    const secs = Math.round((Date.now() - started) / 1000);
    setStatus(`Done in ${secs}s · ${usage.input_tokens.toLocaleString()} in / ${usage.output_tokens.toLocaleString()} out tokens · ${servedBy}`);
    renderResult(result);
  } catch (e) {
    setStatus('');
    showError(describeError(e));
  } finally {
    $('#runMatch').disabled = false;
    $('#cancelMatch').hidden = true;
    controller = null;
  }
}

function describeError(e) {
  const A = aiModule?.Anthropic;
  if (A) {
    if (e instanceof A.APIUserAbortError) return 'Cancelled.';
    if (e instanceof A.AuthenticationError) return 'Your API key was rejected (401). Check it at console.anthropic.com and paste it again.';
    if (e instanceof A.PermissionDeniedError) return 'This key does not have access to that model (403). Try another model.';
    if (e instanceof A.RateLimitError) return 'Rate limited or out of credit (429). Wait a minute, or check billing at console.anthropic.com.';
    if (e instanceof A.BadRequestError) return 'Request rejected (400): ' + e.message;
    if (e instanceof A.InternalServerError) return 'Anthropic API is having trouble (5xx). Try again shortly.';
    if (e instanceof A.APIConnectionError) return 'Could not reach api.anthropic.com. Check your connection.';
    if (e instanceof A.APIError) return `API error ${e.status ?? ''}: ${e.message}`;
  } else if (e instanceof TypeError) {
    return 'Could not load the Claude SDK file. Reload the page and try again.';
  }
  return e.message || String(e);
}

let lastResult = null;

function renderResult(r) {
  lastResult = r;
  const copyBtn = (text) => h('button', { class: 'btn small', onclick: () => copyText(text) }, 'Copy');
  const score = h('div', { class: 'score', 'aria-label': `Match score ${r.match_score} out of 100` }, h('span', {}, r.match_score));
  score.style.setProperty('--p', r.match_score);
  const linked = $('#linkJob').value;

  const allAnswers = r.answers.map(a => `${a.question}\n${a.answer}`).join('\n\n');

  $('#matchResult').replaceChildren(
    h('div', { class: 'card' },
      h('div', { class: 'scorebox' }, score,
        h('div', { class: 'verdict' }, h('div', { class: 'seclabel' }, 'Verdict'), r.verdict,
          linked ? h('div', { class: 'mt14' }, h('button', { class: 'btn small', onclick: () => saveToJob(linked) }, 'Save score to tracked job')) : null))),

    h('div', { class: 'matchgrid mt14' },
      h('div', { class: 'card' }, h('div', { class: 'seclabel' }, `Gaps (${r.gaps.length})`),
        r.gaps.length ? h('ul', { class: 'list' }, r.gaps.map(g => h('li', {},
          h('span', { class: 'sev ' + g.severity }, g.severity), g.requirement,
          h('div', { class: 'fix' }, '→ ' + g.suggestion)))) : h('p', { class: 'hint' }, 'No significant gaps found.'),
        r.missing_keywords.length ? [h('div', { class: 'seclabel' }, 'Missing keywords'),
          h('div', { class: 'chips' }, r.missing_keywords.map(k => h('span', { class: 'chip' }, k)))] : null),
      h('div', { class: 'card' }, h('div', { class: 'seclabel' }, `Strengths (${r.strengths.length})`),
        h('ul', { class: 'list' }, r.strengths.map(s => h('li', {}, s))))),

    h('div', { class: 'card mt14' },
      h('div', { class: 'toolbar' }, h('div', { class: 'seclabel' }, 'Tailored answers'), h('span', { class: 'spacer' }), copyBtn(allAnswers)),
      r.answers.map(a => h('div', { class: 'qa' },
        h('div', { class: 'q' }, h('span', {}, a.question), copyBtn(a.answer)),
        h('div', { class: 'a' }, a.answer)))),

    h('div', { class: 'card mt14' },
      h('div', { class: 'toolbar' }, h('div', { class: 'seclabel' }, 'Cover letter draft'), h('span', { class: 'spacer' }), copyBtn(r.cover_letter)),
      h('div', { class: 'letter' }, r.cover_letter)),
  );
  $('#matchResult').hidden = false;
  $('#matchResult').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function saveToJob(id) {
  const j = jobs.find(x => x.id === id);
  if (!j || !lastResult) return;
  const line = `[AI match ${lastResult.match_score}/100 · ${new Date().toISOString().slice(0, 10)}] ${lastResult.verdict}`;
  updateJob(id, { notes: j.notes ? j.notes + '\n' + line : line });
  toast('Saved to job notes');
}

// ======================= wiring =======================
function renderAll() {
  renderTable();
  renderLinkJobOptions();
  if (!$('#panel-dashboard').hidden) renderDashboard();
}

function init() {
  const stageOpts = STAGES.map(s => h('option', { value: s }, s));
  $('#stageFilter').append(...stageOpts.map(o => o.cloneNode(true)));
  $('#f-stage').append(...stageOpts);

  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => showTab(t.dataset.tab)));
  document.querySelectorAll('th[data-sort]').forEach(th => th.addEventListener('click', () => {
    const key = th.dataset.sort;
    sort = { key, dir: sort.key === key ? -sort.dir : (key === 'date' || key === 'pay' ? -1 : 1) };
    renderTable();
  }));
  $('#addJob').addEventListener('click', () => openDialog(null));
  $('#jobDialog').addEventListener('close', onDialogClose);
  $('#search').addEventListener('input', renderTable);
  $('#stageFilter').addEventListener('change', renderTable);
  $('#exportCsv').addEventListener('click', exportCsv);
  $('#importCsvBtn').addEventListener('click', () => $('#importCsv').click());
  $('#importCsv').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) importCsv(f); e.target.value = ''; });

  // matcher
  const savedModel = store.get('model');
  if (savedModel && [...$('#model').options].some(o => o.value === savedModel)) $('#model').value = savedModel;
  $('#model').addEventListener('change', (e) => store.set('model', e.target.value));
  $('#saveKey').addEventListener('click', () => {
    const k = $('#apiKey').value.trim();
    if (!k) return toast('Paste a key first');
    if (!k.startsWith('sk-ant-')) return toast('That does not look like an Anthropic key (sk-ant-…)');
    store.set('apiKey', k) ? toast('Key saved in this browser') : toast('Could not save — storage blocked');
    renderKeyState();
  });
  $('#forgetKey').addEventListener('click', () => { store.remove('apiKey'); renderKeyState(); toast('Key removed'); });
  const savedResume = store.get('resume');
  if (savedResume) { $('#resume').value = savedResume; $('#rememberResume').checked = true; }
  $('#rememberResume').addEventListener('change', (e) => {
    if (e.target.checked) store.set('resume', $('#resume').value); else store.remove('resume');
  });
  $('#runMatch').addEventListener('click', runMatch);
  $('#cancelMatch').addEventListener('click', () => controller?.abort());

  // Another tab (or the extension via another tab) changed the list: reload instead of overwriting it later.
  window.addEventListener('storage', (e) => {
    if (e.key === store.currentJobsKey()) { jobs = store.loadJobs(); renderAll(); bridge?.broadcast(jobs); }
  });

  bridge = initBridge({
    readJobs: () => (jobs = store.loadJobs()),
    writeJobs: (next) => { jobs = next; persist(); },
    onConnected: () => { $('#extStatus').hidden = false; },
    onApplied: (r) => {
      const parts = [r.added && `${r.added} added`, r.updated && `${r.updated} updated`, r.noted && `${r.noted} note${r.noted > 1 ? 's' : ''} saved`].filter(Boolean);
      if (parts.length) toast('From the Chrome extension: ' + parts.join(', '));
    },
  });

  renderKeyState();
  renderAll();
  let tab = 'tracker';
  try { tab = sessionStorage.getItem('sewe-ai:tab') || tab; } catch { /* ignore */ }
  showTab(['tracker', 'dashboard', 'matcher', 'profile'].includes(tab) ? tab : 'tracker');

  account.initAccounts({
    getJobs: () => jobs,
    setJobs: (next, opts) => { jobs = next; persist(opts); },
    toast,
    bridge: () => bridge,
    // The matcher reads the resume from the profile when its box is empty.
    onProfile: (p) => { if (p?.resumeText && !$('#resume').value.trim()) $('#resume').value = p.resumeText; },
  });
}

init();
