// Profile form: everything application forms ask for, saved to the user's account (cloud.js).
// Built from the lists below; text goes in through .value / textContent only (never innerHTML).

const SECTIONS = [
  ['About you', [
    ['firstName', 'First name', { autocomplete: 'given-name' }], ['lastName', 'Last name', { autocomplete: 'family-name' }],
    ['preferredName', 'Preferred name'], ['pronouns', 'Pronouns'],
  ]],
  ['Contact', [
    ['email', 'Email', { type: 'email', autocomplete: 'email' }], ['phone', 'Phone', { type: 'tel', autocomplete: 'tel' }],
    ['address', 'Street address', { autocomplete: 'address-line1', full: true }], ['address2', 'Apartment, suite', { autocomplete: 'address-line2' }],
    ['city', 'City', { autocomplete: 'address-level2' }], ['state', 'State', { autocomplete: 'address-level1' }],
    ['zip', 'ZIP code', { autocomplete: 'postal-code' }], ['country', 'Country', { autocomplete: 'country-name' }],
  ]],
  ['Links', [
    ['linkedin', 'LinkedIn URL', { type: 'url' }], ['github', 'GitHub URL', { type: 'url' }], ['website', 'Website or portfolio', { type: 'url' }],
  ]],
  ['Education', [
    ['school', 'School'], ['degree', 'Degree'], ['major', 'Major'], ['gradDate', 'Graduation (e.g. May 2027)'], ['gpa', 'GPA (optional)'],
  ]],
  ['Work eligibility', [
    ['workAuth', 'Authorized to work in the US?', { choices: ['', 'Yes', 'No'] }],
    ['sponsorship', 'Need visa sponsorship now or later?', { choices: ['', 'No', 'Yes'] }],
    ['currentCompany', 'Current or most recent employer'], ['currentTitle', 'Current or most recent title'],
  ]],
];

let form;

function el(tag, { dataset, ...props } = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  if (dataset) Object.assign(n.dataset, dataset);
  n.append(...kids.filter(k => k != null));
  return n;
}

function input(key, label, o = {}) {
  const id = 'p-' + key;
  const ctl = o.choices
    ? el('select', { id, name: key }, ...o.choices.map(c => el('option', { value: c, textContent: c || 'Select…' })))
    : el('input', { id, name: key, type: o.type || 'text', autocomplete: o.autocomplete || 'off', spellcheck: false });
  return el('div', { className: 'field' + (o.full ? ' full' : '') }, el('label', { htmlFor: id, textContent: label }), ctl);
}

function textarea(key, label, hint, rows = 6) {
  return el('div', { className: 'field full' },
    el('label', { htmlFor: 'p-' + key, textContent: label }, hint ? el('span', { className: 'hint', textContent: ' ' + hint }) : null),
    el('textarea', { id: 'p-' + key, name: key, rows }));
}

// Repeatable rows (work history, saved answers).
function list(kind, title, addLabel, fields) {
  const box = el('div', { className: 'rows', dataset: { list: kind } });
  const add = el('button', { type: 'button', className: 'btn small', textContent: addLabel });
  add.addEventListener('click', () => box.append(row(kind, fields, {})));
  return el('div', { className: 'card mb14' }, el('h3', { textContent: title }), box, add);
}
function row(kind, fields, data) {
  const r = el('div', { className: 'listrow', dataset: { row: kind } });
  for (const [k, label, o = {}] of fields) {
    const ctl = o.area ? el('textarea', { rows: o.rows || 3 }) : o.check ? el('input', { type: 'checkbox' }) : el('input', { type: 'text', placeholder: o.ph || '' });
    ctl.dataset.k = k;
    if (o.check) ctl.checked = !!data[k]; else ctl.value = data[k] ?? '';
    r.append(el('label', { className: 'field' + (o.area ? ' full' : '') + (o.check ? ' checkrow' : '') }, o.check ? ctl : el('span', { textContent: label }), o.check ? label : ctl));
  }
  const del = el('button', { type: 'button', className: 'btn small danger', textContent: 'Remove' });
  del.addEventListener('click', () => r.remove());
  r.append(del);
  return r;
}
const WORK = [['company', 'Company'], ['title', 'Title'], ['location', 'Location'], ['start', 'Start', { ph: '2025-06' }],
  ['end', 'End', { ph: '2026-08 or blank' }], ['current', 'I work here now', { check: true }], ['description', 'What you did', { area: true }]];
const ANSWERS = [['keywords', 'Question keywords', { ph: 'why, company' }], ['answer', 'Your answer', { area: true, rows: 4 }]];

export function buildProfileForm(target, { onSave }) {
  form = target;
  form.replaceChildren(
    ...SECTIONS.map(([title, fields]) => el('div', { className: 'card mb14' }, el('h3', { textContent: title }),
      el('div', { className: 'pgrid' }, ...fields.map(f => input(...f))))),
    list('workHistory', 'Work history', '+ Add a job', WORK),
    list('answers', 'Saved answers to common questions', '+ Add an answer', ANSWERS),
    el('div', { className: 'card mb14' }, el('h3', { textContent: 'Resume and what you want' }),
      textarea('resumeText', 'Resume (plain text)', '(the AI matcher and grading read this)', 12),
      textarea('preferences', 'What jobs you want', '(roles, locations, remote, minimum pay; used to grade jobs)', 4)),
    el('div', { className: 'toolbar' }, el('button', { type: 'submit', className: 'btn solid', textContent: 'Save profile' }),
      el('span', { className: 'status', id: 'profileStatus' })),
  );
  form.addEventListener('submit', (e) => { e.preventDefault(); onSave(readProfileForm()); });
}

export function fillProfileForm(p) {
  for (const [, fields] of SECTIONS) for (const [k] of fields) form.elements[k].value = p[k] ?? '';
  form.elements.resumeText.value = p.resumeText ?? '';
  form.elements.preferences.value = p.preferences ?? '';
  for (const [kind, fields] of [['workHistory', WORK], ['answers', ANSWERS]]) {
    const box = form.querySelector(`[data-list="${kind}"]`);
    const items = Array.isArray(p[kind]) && p[kind].length ? p[kind] : kind === 'answers' ? [{ keywords: 'why, company' }] : [{}];
    box.replaceChildren(...items.map(d => row(kind, fields, d)));
  }
}

export function readProfileForm() {
  const p = {};
  for (const [, fields] of SECTIONS) for (const [k] of fields) p[k] = form.elements[k].value.trim();
  p.resumeText = form.elements.resumeText.value.trim();
  p.preferences = form.elements.preferences.value.trim();
  const rows = (kind) => [...form.querySelectorAll(`[data-row="${kind}"]`)].map(r =>
    Object.fromEntries([...r.querySelectorAll('[data-k]')].map(c => [c.dataset.k, c.type === 'checkbox' ? c.checked : c.value.trim()])));
  p.workHistory = rows('workHistory').filter(w => w.company || w.title);
  p.answers = rows('answers').filter(a => a.keywords && a.answer);
  return p;
}

export function profileStatus(text, kind = '') {
  const s = form.querySelector('#profileStatus');
  s.textContent = text;
  s.className = 'status ' + kind;
}
