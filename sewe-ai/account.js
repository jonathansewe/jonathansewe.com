// Accounts: sign in, keep the tracker in Supabase, and edit the profile.
// Signed out, SEWE AI works exactly as before (jobs in this browser only).
// Signed in, jobs live in the account and this browser keeps a per-user copy so the page stays fast;
// that copy is deleted on sign-out.
import * as cloud from './cloud.js';
import * as store from './store.js';
import { linkKey } from './store.js';
import { buildProfileForm, fillProfileForm, profileStatus } from './profile.js';

const $ = (s) => document.querySelector(s);

let app;              // { getJobs, setJobs, toast, bridge }
let user = null;
let profile = null;
let synced = new Map(); // job id -> updatedAt the server has
let pushTimer = null;
let pushing = Promise.resolve();
let authMode = 'signin'; // 'signin' | 'recover'

export const signedIn = () => !!user;
export const currentProfile = () => profile;

export async function initAccounts(hooks) {
  app = hooks;
  buildProfileForm($('#profileForm'), { onSave: saveProfile });
  wireDialog();
  $('#profileSignIn').addEventListener('click', () => openAuth());
  if (!cloud.configured()) {
    $('#profileGate').textContent = 'Accounts are not switched on yet. Until then, everything stays in this browser.';
    $('#profileSignIn').hidden = true;
    return;
  }
  $('#signInBtn').hidden = false;
  $('#signInBtn').addEventListener('click', () => openAuth());
  $('#signOutBtn').addEventListener('click', signOut);
  $('#deleteAccountBtn').addEventListener('click', deleteAccount);
  $('#importYes').addEventListener('click', importLocalJobs);
  $('#importNo').addEventListener('click', () => { $('#importBanner').hidden = true; store.setFlag('importOffered:' + user?.id, '1'); });
  try {
    await cloud.onAuthChange((event, u) => {
      if (event === 'PASSWORD_RECOVERY') openAuth('recover');
      if (u && u.id !== user?.id) startSession(u);
      if (!u && user && event === 'SIGNED_OUT') endSession();
    });
    const u = await cloud.currentUser();
    if (u) await startSession(u);
  } catch (e) {
    app.toast('Accounts unavailable: ' + cloud.explain(e));
  }
}

// ---------- session ----------
async function startSession(u) {
  if (user?.id === u.id) return;
  user = u;
  store.setScope(u.id);
  app.setJobs(store.loadJobs(), { push: false }); // cached copy first, so the page fills in at once
  renderAccount();
  try {
    const remote = await cloud.fetchJobs();
    synced = new Map(remote.map(j => [j.id, j.updatedAt]));
    app.setJobs(cloud.mergeJobs(app.getJobs(), remote)); // newer local edits get pushed by setJobs → onJobsChanged
    setSyncState('ok');
  } catch (e) {
    setSyncState('error', cloud.explain(e));
  }
  try {
    profile = await cloud.loadProfile(u.id);
    if (!profile.email) profile.email = u.email || '';
  } catch (e) {
    profile = cloud.emptyProfile();
    profileStatus('Could not load your profile: ' + cloud.explain(e), 'err');
  }
  fillProfileForm(profile);
  app.onProfile?.(profile);
  app.bridge()?.setProfile(profile);
  offerImport();
}

function endSession() {
  const id = user?.id;
  user = null; profile = null; synced = new Map();
  clearTimeout(pushTimer);
  if (id) store.dropUserCache(id);
  store.setScope(null);
  app.setJobs(store.loadJobs(), { push: false });
  app.bridge()?.setProfile(null);
  $('#importBanner').hidden = true;
  renderAccount();
}

async function signOut() {
  try { await cloud.signOut(); } catch { /* signed out locally either way */ }
  endSession();
  app.toast('Signed out. Your account data was removed from this browser.');
}

async function deleteAccount() {
  if (!user) return;
  if (!confirm(`Delete the account ${user.email} for good? Your profile and all jobs saved to it are deleted. This cannot be undone.`)) return;
  const btn = $('#deleteAccountBtn');
  btn.disabled = true;
  try {
    await cloud.deleteAccount();
    endSession();
    app.toast('Account deleted. Your data was removed from the server and this browser.');
  } catch (e) {
    app.toast('Could not delete the account: ' + cloud.explain(e));
  } finally { btn.disabled = false; }
}

function renderAccount() {
  const inn = !!user;
  $('#signInBtn').hidden = inn || !cloud.configured();
  $('#signOutBtn').hidden = !inn;
  $('#whoami').hidden = !inn;
  $('#whoami').textContent = user?.email || '';
  $('#profileSignedOut').hidden = inn;
  $('#profileForm').hidden = !inn;
  $('#dangerZone').hidden = !inn;
  $('#trackerSub').firstChild.textContent = inn
    ? `Saved to your SEWE AI account (${user.email}). `
    : 'Everything is saved in this browser only (localStorage). Export a CSV regularly as a backup. ';
  $('#footNote').textContent = inn ? 'SEWE AI — signed in, saved to your account' : 'SEWE AI v1 — data stays in your browser';
}

function setSyncState(state, msg) {
  const w = $('#whoami');
  w.classList.toggle('err', state === 'error');
  w.title = state === 'error' ? 'Not saved to your account yet: ' + msg + ' It will retry.' : 'Saved to your account';
  if (state === 'error') app.toast('Not saved to your account yet: ' + msg);
}

// ---------- jobs: push changes to the account ----------
export function onJobsChanged(jobs) {
  if (!user) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { pushing = pushing.then(() => push(jobs)); }, 400);
}

async function push(jobs) {
  if (!user) return;
  const ids = new Set(jobs.map(j => j.id));
  const ups = jobs.filter(j => synced.get(j.id) !== j.updatedAt);
  const dels = [...synced.keys()].filter(id => !ids.has(id));
  if (!ups.length && !dels.length) return;
  try {
    await cloud.pushJobs(user.id, ups, dels);
    for (const j of ups) synced.set(j.id, j.updatedAt);
    for (const id of dels) synced.delete(id);
    setSyncState('ok');
  } catch (e) {
    setSyncState('error', cloud.explain(e));
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => onJobsChanged(app.getJobs()), 15000);
  }
}

// ---------- jobs saved in this browser before signing in ----------
function offerImport() {
  const local = store.loadLocalJobs();
  if (!local.length || store.getFlag('importOffered:' + user.id)) return;
  $('#importText').textContent = `${local.length} job${local.length === 1 ? ' is' : 's are'} saved in this browser from before you signed in.`;
  $('#importBanner').hidden = false;
}

function importLocalJobs() {
  const mine = app.getJobs();
  const ids = new Set(mine.map(j => j.id));
  const links = new Set(mine.map(j => linkKey(j.link)).filter(Boolean));
  const add = store.loadLocalJobs().filter(j => !ids.has(j.id) && !(linkKey(j.link) && links.has(linkKey(j.link))));
  app.setJobs([...mine, ...add]);
  store.clearLocalJobs();
  store.setFlag('importOffered:' + user.id, '1');
  $('#importBanner').hidden = true;
  app.toast(`Added ${add.length} job${add.length === 1 ? '' : 's'} to your account`);
}

// ---------- profile ----------
async function saveProfile(p) {
  if (!user) return;
  profileStatus('Saving…');
  const next = { ...profile, ...p };
  try {
    await cloud.saveProfile(user.id, next);
    profile = next;
    profileStatus('Saved to your account ✓', 'ok');
    app.onProfile?.(profile);
    app.bridge()?.setProfile(profile);
  } catch (e) {
    profileStatus('Not saved: ' + cloud.explain(e), 'err');
  }
}

// ---------- sign-in dialog ----------
function openAuth(mode = 'signin') {
  authMode = mode;
  const recover = mode === 'recover';
  $('#authTitle').textContent = recover ? 'Choose a new password' : 'Sign in to SEWE AI';
  $('#authEmail').closest('.field').hidden = recover;
  $('#authPassword').autocomplete = recover ? 'new-password' : 'current-password';
  $('#authSubmit').textContent = recover ? 'Save new password' : 'Sign in';
  $('#authSignUp').hidden = recover;
  $('#authReset').hidden = recover;
  $('#authStatus').textContent = '';
  $('#authStatus').className = 'hint';
  $('#authPassword').value = '';
  $('#authDialog').showModal();
  (recover ? $('#authPassword') : $('#authEmail')).focus();
}

function authMsg(text, kind = '') { $('#authStatus').textContent = text; $('#authStatus').className = 'hint ' + kind; }

function wireDialog() {
  const busy = (on) => { for (const b of $('#authDialog').querySelectorAll('button')) b.disabled = on; };
  const creds = () => {
    const email = $('#authEmail').value.trim();
    const password = $('#authPassword').value;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { authMsg('Enter a valid email.', 'err'); return null; }
    if (password.length < 8) { authMsg('Passwords are at least 8 characters.', 'err'); return null; }
    return { email, password };
  };
  $('#authCancel').addEventListener('click', () => $('#authDialog').close());
  $('#authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (authMode === 'recover') {
      const pw = $('#authPassword').value;
      if (pw.length < 8) return authMsg('Use at least 8 characters.', 'err');
      busy(true);
      try { await cloud.setPassword(pw); $('#authDialog').close(); app.toast('Password changed'); }
      catch (err) { authMsg(cloud.explain(err), 'err'); }
      finally { busy(false); }
      return;
    }
    const c = creds(); if (!c) return;
    busy(true); authMsg('Signing in…');
    try {
      const u = await cloud.signIn(c.email, c.password);
      $('#authDialog').close();
      await startSession(u);
      app.toast('Signed in as ' + u.email);
    } catch (err) { authMsg(cloud.explain(err), 'err'); }
    finally { busy(false); }
  });
  $('#authSignUp').addEventListener('click', async () => {
    const c = creds(); if (!c) return;
    busy(true); authMsg('Creating your account…');
    try {
      const r = await cloud.signUp(c.email, c.password);
      if (r.needsConfirm) authMsg('Check your email and open the confirmation link, then sign in.', 'ok');
      else { $('#authDialog').close(); await startSession(r.user); app.toast('Account created. Welcome!'); }
    } catch (err) { authMsg(cloud.explain(err), 'err'); }
    finally { busy(false); }
  });
  $('#authReset').addEventListener('click', async () => {
    const email = $('#authEmail').value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return authMsg('Type your email first, then click Forgot password.', 'err');
    busy(true);
    try { await cloud.sendReset(email); authMsg('If that email has an account, a reset link is on its way.', 'ok'); }
    catch (err) { authMsg(cloud.explain(err), 'err'); }
    finally { busy(false); }
  });
}
