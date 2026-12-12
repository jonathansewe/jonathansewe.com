// Contact form backend for jonathansewe.com.
// POST /api/contact          stores one message in D1 after a Turnstile check.
// GET  /api/contact/config   gives the page the public Turnstile site key.
// Cron (9 PM New York time)  emails one digest of the day's new messages.
//
// Needs (set in the Cloudflare dashboard, never in this repo):
//   DB                  D1 database binding
//   EMAIL               send_email binding (Email Routing on jonathansewe.com)
//   TURNSTILE_SITE_KEY  var, public
//   TURNSTILE_SECRET    secret
//   CONTACT_TO          secret, the verified address that gets the digest
//   CONTACT_FROM        var, a sender address on jonathansewe.com

const LIMITS = { name: 100, email: 200, message: 4000 };
const PER_IP_PER_DAY = 5;
const ALL_PER_DAY = 50;
const EMAIL_RE = /^[^\s@<>()"',;:]{1,64}@[^\s@<>()"',;:]+\.[a-z]{2,}$/i;

const SCHEMA = `CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  message TEXT NOT NULL,
  ip_key TEXT NOT NULL,
  digested_at TEXT
)`;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function clean(v, max) {
  return typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim().slice(0, max) : "";
}

export async function verifyTurnstile(env, token, ip, fetchImpl = fetch) {
  if (!token || !env.TURNSTILE_SECRET) return false;
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  const r = await fetchImpl("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
  if (!r.ok) return false;
  const out = await r.json();
  return out.success === true;
}

export async function handleContact(request, env, fetchImpl = fetch, now = new Date()) {
  if (!env.DB || !env.TURNSTILE_SECRET) return json({ ok: false, error: "The form is not set up yet." }, 503);
  let data;
  try {
    const type = request.headers.get("content-type") || "";
    data = type.includes("application/json") ? await request.json() : Object.fromEntries(await request.formData());
  } catch {
    return json({ ok: false, error: "Could not read the form." }, 400);
  }
  // Honeypot: real visitors never see or fill this field.
  if (clean(data.website, 200)) return json({ ok: true });

  const name = clean(data.name, LIMITS.name);
  const email = clean(data.email, LIMITS.email);
  const message = clean(data.message, LIMITS.message);
  if (!name || !message || !EMAIL_RE.test(email)) {
    return json({ ok: false, error: "Please add your name, a valid email and a message." }, 400);
  }

  const ip = request.headers.get("cf-connecting-ip") || "";
  const okHuman = await verifyTurnstile(env, clean(data["cf-turnstile-response"], 4096), ip, fetchImpl);
  if (!okHuman) return json({ ok: false, error: "The spam check failed. Please try again." }, 403);

  const day = now.toISOString().slice(0, 10);
  const ipKey = await sha256(`${day}|${ip}`); // daily hash, the raw IP is never stored
  await env.DB.prepare(SCHEMA).run();
  const counts = await env.DB.prepare(
    "SELECT COUNT(*) AS total, SUM(CASE WHEN ip_key = ?1 THEN 1 ELSE 0 END) AS mine FROM messages WHERE substr(created_at,1,10) = ?2"
  ).bind(ipKey, day).first();
  if ((counts?.mine || 0) >= PER_IP_PER_DAY || (counts?.total || 0) >= ALL_PER_DAY) {
    return json({ ok: false, error: "Too many messages today. Please try again tomorrow." }, 429);
  }
  await env.DB.prepare("INSERT INTO messages (created_at, name, email, message, ip_key) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(now.toISOString(), name, email, message, ipKey).run();
  return json({ ok: true });
}

export function newYorkHour(date) {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(date));
}

export function buildDigest(rows, more) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" });
  const parts = rows.map((r, i) =>
    `${i + 1}. ${r.name} <${r.email}>\n${fmt.format(new Date(r.created_at))}\n\n${r.message}\n`);
  const count = rows.length + more;
  let text = `You have ${count} new message${count === 1 ? "" : "s"} from the contact form on jonathansewe.com.\n` +
    `Reply to a sender by writing to the address shown next to their name.\n\n` + parts.join("\n----------\n\n");
  if (more) text += `\n${more} more will come in tomorrow's digest.\n`;
  return { subject: `Contact form: ${count} new message${count === 1 ? "" : "s"}`, text };
}

export async function sendDigest(env, now = new Date(), force = false) {
  if (!force && newYorkHour(now) !== 21) return "not 9 PM in New York";
  if (!env.DB || !env.EMAIL || !env.CONTACT_TO) return "not set up";
  await env.DB.prepare(SCHEMA).run();
  const { results } = await env.DB.prepare(
    "SELECT id, created_at, name, email, message FROM messages WHERE digested_at IS NULL ORDER BY id LIMIT 100"
  ).all();
  if (!results || results.length === 0) return "no new messages";
  const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE digested_at IS NULL").first();
  const { subject, text } = buildDigest(results, Math.max(0, (left?.n || 0) - results.length));
  await env.EMAIL.send({
    from: { email: env.CONTACT_FROM || "noreply@jonathansewe.com", name: "jonathansewe.com" },
    to: env.CONTACT_TO,
    subject,
    text,
  });
  const ids = results.map((r) => r.id);
  await env.DB.prepare(`UPDATE messages SET digested_at = ? WHERE id IN (${ids.map(() => "?").join(",")})`)
    .bind(now.toISOString(), ...ids).run();
  return `sent ${ids.length}`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/contact/config" && request.method === "GET") {
      const ready = Boolean(env.DB && env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY);
      return json({ ready, siteKey: ready ? env.TURNSTILE_SITE_KEY : null });
    }
    if (url.pathname === "/api/contact") {
      if (request.method !== "POST") return json({ ok: false, error: "Use POST." }, 405);
      return handleContact(request, env);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not found", { status: 404 });
  },
  async scheduled(event, env, ctx) {
    // Two crons (01:00 and 02:00 UTC) cover daylight saving time; only the one at 9 PM New York time sends.
    ctx.waitUntil(sendDigest(env, new Date(event.scheduledTime)).then((r) => console.log("digest:", r)));
  },
};
