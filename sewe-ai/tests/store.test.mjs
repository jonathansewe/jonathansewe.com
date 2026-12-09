// Unit tests for the extension-sync logic. Run: node --test sewe-ai/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, normalizeJob } from '../store.js';

const base = () => [normalizeJob({
  id: 'j1', company: 'Acme', title: 'Engineer', link: 'https://www.linkedin.com/jobs/view/1/',
  site: 'LinkedIn', location: '', pay: '', date: '2026-12-01', stage: 'Interview', notes: 'Recruiter: Sam',
})];

test('upsert adds a new job', () => {
  const r = applyOps(base(), [{ id: 'op1', type: 'upsert', job: { company: 'Globex', title: 'SOC Analyst', link: 'https://jobs.lever.co/globex/2', stage: 'Saved', date: '2026-12-08' } }], new Set());
  assert.equal(r.jobs.length, 2);
  const g = r.jobs.find(j => j.company === 'Globex');
  assert.equal(g.stage, 'Saved');
  assert.equal(g.date, '2026-12-08');
  assert.ok(g.id && g.createdAt);
  assert.deepEqual(r.handled, ['op1']);
  assert.equal(r.added, 1);
});

test('upsert for a tracked link fills blanks only and keeps stage, notes, date', () => {
  const r = applyOps(base(), [{ id: 'op2', type: 'upsert', job: {
    company: 'Acme Corp', title: 'Senior Engineer', link: 'https://www.linkedin.com/jobs/view/1/', location: 'New York, NY',
    pay: '$150k', stage: 'Saved', date: '2026-12-08', notes: 'from extension' } }], new Set());
  assert.equal(r.jobs.length, 1);
  const j = r.jobs[0];
  assert.equal(j.company, 'Acme');            // not overwritten
  assert.equal(j.title, 'Engineer');          // not overwritten
  assert.equal(j.location, 'New York, NY');   // was blank → filled
  assert.equal(j.pay, '$150k');               // was blank → filled
  assert.equal(j.stage, 'Interview');         // kept
  assert.equal(j.notes, 'Recruiter: Sam');    // kept
  assert.equal(j.date, '2026-12-01');         // kept
  assert.equal(r.updated, 1);
});

test('upsert matches links ignoring trailing slash, case of host, and #fragment', () => {
  const r = applyOps(base(), [{ id: 'op3', type: 'upsert', job: { company: 'Acme', title: 'Engineer', link: 'https://WWW.linkedin.com/jobs/view/1#top' } }], new Set());
  assert.equal(r.jobs.length, 1);
});

test('note appends by id and by link', () => {
  let r = applyOps(base(), [{ id: 'op4', type: 'note', match: { id: 'j1' }, text: 'AI match 80/100' }], new Set());
  assert.equal(r.jobs[0].notes, 'Recruiter: Sam\nAI match 80/100');
  r = applyOps(r.jobs, [{ id: 'op5', type: 'note', match: { link: 'https://www.linkedin.com/jobs/view/1/' }, text: 'second' }], new Set());
  assert.equal(r.jobs[0].notes, 'Recruiter: Sam\nAI match 80/100\nsecond');
  assert.equal(r.noted, 1);
});

test('a repeated op id is acknowledged but not applied twice', () => {
  const seen = new Set();
  const op = { id: 'op6', type: 'note', match: { id: 'j1' }, text: 'once' };
  let r = applyOps(base(), [op], seen);
  r = applyOps(r.jobs, [op], seen);
  assert.equal(r.jobs[0].notes, 'Recruiter: Sam\nonce');
  assert.deepEqual(r.handled, ['op6']);
});

test('malformed and unknown ops are dropped without throwing', () => {
  const ops = [null, 42, { type: 'upsert' }, { id: 'a', type: 'upsert' }, { id: 'b', type: 'upsert', job: { link: 'javascript:alert(1)' } },
    { id: 'c', type: 'delete', jobId: 'j1' }, { id: 'd', type: 'note', match: { id: 'nope' }, text: 'x' }, { id: 'e', type: 'note', match: { id: 'j1' } }];
  const r = applyOps(base(), ops, new Set());
  assert.equal(r.jobs.length, 1);
  assert.equal(r.jobs[0].notes, 'Recruiter: Sam');
  assert.deepEqual(r.handled.sort(), ['a', 'b', 'c', 'd', 'e']); // ops with ids are acked so the outbox never gets stuck
  assert.equal(r.dropped, 5);
});

test('upsert with an unsafe link keeps the job but drops the link', () => {
  const r = applyOps([], [{ id: 'f', type: 'upsert', job: { company: 'X', title: 'Y', link: 'javascript:alert(1)' } }], new Set());
  assert.equal(r.jobs.length, 1);
  assert.equal(r.jobs[0].link, '');
});
