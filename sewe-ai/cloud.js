// SEWE AI accounts: login, profile and jobs in Supabase. Everything a signed-in user reads or writes
// is limited to their own rows by row-level security (supabase/schema.sql), not by this code.
// The Supabase library loads only when accounts are configured, so the signed-out app stays light.
import * as cfg from './config.js';

const SDK = './vendor/supabase-js-2.120.0.min.mjs';

// Same names as the Chrome extension's profile, so the extension can use it for autofill as is.
export const PROFILE_FIELDS = [
  ['firstName', 'first_name'], ['lastName', 'last_name'], ['preferredName', 'preferred_name'], ['pronouns', 'pronouns'],
  ['email', 'email'], ['phone', 'phone'], ['address', 'address'], ['address2', 'address2'], ['city', 'city'],
  ['state', 'state'], ['zip', 'zip'], ['country', 'country'], ['linkedin', 'linkedin'], ['github', 'github'],
  ['website', 'website'], ['school', 'school'], ['degree', 'degree'], ['major', 'major'], ['gradDate', 'grad_date'],
  ['gpa', 'gpa'], ['currentCompany', 'current_company'], ['currentTitle', 'current_title'], ['workAuth', 'work_auth'],
  ['sponsorship', 'sponsorship'], ['resumeText', 'resume_text'], ['preferences', 'preferences'],
];
const JSON_FIELDS = [['workHistory', 'work_history', []], ['answers', 'answers', []], ['models', 'models', {}]];
const JOB_FIELDS = ['id', 'company', 'title', 'link', 'site', 'location', 'pay', 'date', 'stage', 'notes'];

export const configured = () => /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(cfg.SUPABASE_URL) && cfg.SUPABASE_ANON_KEY.length > 20;

let clientPromise = null;
export function client() {
  if (!configured()) return Promise.reject(new Error('Accounts are not set up yet.'));
  clientPromise ||= import(SDK).then(({ createClient }) => createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'sewe-ai:auth' },
  }));
  return clientPromise;
}

// Readable messages for the few errors people actually hit.
export function explain(error) {
  const m = String(error?.message || error || '');
  if (/invalid login credentials/i.test(m)) return 'Wrong email or password.';
  if (/email not confirmed/i.test(m)) return 'Confirm your email first: open the link Supabase sent you.';
  if (/already registered|already been registered/i.test(m)) return 'That email already has an account. Sign in instead.';
  if (/password should be at least|weak password/i.test(m)) return 'Use a longer password (at least 8 characters).';
  if (/failed to fetch|network/i.test(m)) return 'Could not reach the account server. Check your connection and try again.';
  if (/rate limit/i.test(m)) return 'Too many tries. Wait a minute and try again.';
  return m || 'Something went wrong.';
}

const must = ({ data, error }) => { if (error) throw error; return data; };

export async function currentUser() {
  const sb = await client();
  const { data } = await sb.auth.getSession();
  return data.session?.user || null;
}
export async function onAuthChange(cb) {
  const sb = await client();
  sb.auth.onAuthStateChange((event, session) => cb(event, session?.user || null));
}
export async function signIn(email, password) {
  return must(await (await client()).auth.signInWithPassword({ email, password })).user;
}
export async function signUp(email, password) {
  const data = must(await (await client()).auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } }));
  return { user: data.user, needsConfirm: !data.session };
}
export async function signOut() { await (await client()).auth.signOut(); }
export async function sendReset(email) {
  must(await (await client()).auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }));
}
export async function setPassword(password) { must(await (await client()).auth.updateUser({ password })); }
// Deletes the login, profile and jobs on the server (see delete_my_account in schema.sql).
export async function deleteAccount() {
  const c = await client();
  must(await c.rpc('delete_my_account'));
  await c.auth.signOut({ scope: 'local' }).catch(() => {});
}

// ---------- profile ----------
export function emptyProfile() {
  const p = Object.fromEntries(PROFILE_FIELDS.map(([k]) => [k, '']));
  for (const [k, , d] of JSON_FIELDS) p[k] = structuredClone(d);
  return p;
}
function profileFromRow(row) {
  const p = emptyProfile();
  if (!row) return p;
  for (const [k, col] of PROFILE_FIELDS) p[k] = row[col] ?? '';
  for (const [k, col, d] of JSON_FIELDS) p[k] = row[col] ?? structuredClone(d);
  return p;
}
function profileToRow(userId, p) {
  const row = { user_id: userId, updated_at: new Date().toISOString() };
  for (const [k, col] of PROFILE_FIELDS) row[col] = String(p[k] ?? '').trim();
  for (const [k, col, d] of JSON_FIELDS) row[col] = p[k] ?? d;
  return row;
}
export async function loadProfile(userId) {
  const sb = await client();
  return profileFromRow(must(await sb.from('profiles').select('*').eq('user_id', userId).maybeSingle()));
}
export async function saveProfile(userId, profile) {
  const sb = await client();
  must(await sb.from('profiles').upsert(profileToRow(userId, profile), { onConflict: 'user_id' }));
}

// ---------- jobs ----------
const jobFromRow = (r) => ({ ...Object.fromEntries(JOB_FIELDS.map(f => [f, r[f] ?? ''])), createdAt: r.created_at, updatedAt: r.updated_at });
const jobToRow = (userId, j) => ({
  user_id: userId, ...Object.fromEntries(JOB_FIELDS.map(f => [f, String(j[f] ?? '')])),
  created_at: j.createdAt || new Date().toISOString(), updated_at: j.updatedAt || new Date().toISOString(),
});
export async function fetchJobs() {
  const sb = await client();
  return must(await sb.from('jobs').select('*').order('updated_at', { ascending: false }).limit(5000)).map(jobFromRow);
}
export async function pushJobs(userId, upserts, deleteIds) {
  const sb = await client();
  for (let i = 0; i < upserts.length; i += 200) {
    must(await sb.from('jobs').upsert(upserts.slice(i, i + 200).map(j => jobToRow(userId, j)), { onConflict: 'user_id,id' }));
  }
  for (let i = 0; i < deleteIds.length; i += 100) {
    must(await sb.from('jobs').delete().in('id', deleteIds.slice(i, i + 100)));
  }
}

// Newest edit wins, per job. Jobs only one side has are kept.
export function mergeJobs(local, remote) {
  const byId = new Map(remote.map(j => [j.id, j]));
  for (const j of local) {
    const r = byId.get(j.id);
    if (!r || (j.updatedAt || '') > (r.updatedAt || '')) byId.set(j.id, j);
  }
  return [...byId.values()];
}
