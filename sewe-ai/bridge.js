// Bridge between this page and the SEWE AI Chrome extension (protocol v1).
// The extension's content script and this page talk with window.postMessage, inside your browser.
// Nothing goes through a server. Protocol: see PLAN.md in github.com/jonathansewe/sewe-ai-extension.
import { applyOps, snapshot } from './store.js';
import * as store from './store.js';

const APP = 'sewe-ai-app';
const EXT = 'sewe-ai-extension';
const PROTOCOL = 1;
const MAX_SEEN = 500;

function loadSeen() {
  try { const a = JSON.parse(store.get('appliedOps', '[]')); return new Set(Array.isArray(a) ? a : []); } catch { return new Set(); }
}
function saveSeen(seen) {
  store.set('appliedOps', JSON.stringify([...seen].slice(-MAX_SEEN)));
}

/**
 * @param {object} o
 * @param {() => object[]} o.readJobs   fresh job list from storage (not a stale in-memory copy)
 * @param {(jobs: object[]) => void} o.writeJobs  save + re-render
 * @param {(r: object) => void} [o.onApplied]
 * @param {() => void} [o.onConnected]
 */
export function initBridge({ readJobs, writeJobs, onApplied, onConnected }) {
  const origin = location.origin;
  let connected = false;
  let profile = null; // signed-in user's profile, handed to the extension for autofill
  const post = (type, extra = {}) => window.postMessage({ source: APP, protocol: PROTOCOL, type, ...extra }, origin);

  window.addEventListener('message', (e) => {
    // Only our own window, our own origin, and the extension's tag. Everything else is ignored.
    if (e.source !== window || e.origin !== origin) return;
    const m = e.data;
    if (!m || typeof m !== 'object' || m.source !== EXT || m.protocol !== PROTOCOL) return;
    if (!connected) { connected = true; onConnected?.(); if (profile) post('profile', { profile }); }

    if (m.type === 'hello') post('ready');
    else if (m.type === 'ops') {
      // Re-read storage and the applied-op list right before applying: another tab may have written since load.
      const seen = loadSeen();
      const r = applyOps(readJobs(), Array.isArray(m.ops) ? m.ops.slice(0, 500) : [], seen);
      if (r.added || r.updated || r.noted) writeJobs(r.jobs);
      saveSeen(seen);
      post('applied', { opIds: r.handled, jobs: snapshot(r.jobs) });
      onApplied?.(r);
    } else if (m.type === 'sync') {
      post('jobs', { jobs: snapshot(readJobs()) });
    }
  });

  post('ready');
  return {
    /** Tell the extension the list changed (stage edits, deletes, imports made in the web app). */
    broadcast(jobs) { if (connected) post('jobs', { jobs: snapshot(jobs) }); },
    /** Signed in: give the extension the account profile so its autofill uses it. null on sign-out. */
    setProfile(p) { profile = p || null; if (connected && profile) post('profile', { profile }); },
    get connected() { return connected; },
  };
}
