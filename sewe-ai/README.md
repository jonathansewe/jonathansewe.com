# SEWE AI v1

A job-search command center that runs entirely in the browser: no backend, no account, and no build step.

**Live:** https://jonathansewe.com/sewe-ai/

| Feature | What it does |
|---|---|
| **Application tracker** | Add, edit and delete jobs (company, title, link, site, location, pay, date, stage, notes). Change a job's stage from the table, then search, filter and sort. Data lives in `localStorage`. |
| **CSV export / import** | RFC 4180 CSV that opens cleanly in Excel or Sheets (UTF-8 BOM, formula-injection guard). Import merges by `id` and recognizes common header names from other trackers (`Position`, `Status`, `Salary`, `Source`…). |
| **Dashboard** | Tiles for tracked, active, response rate, interviews and offers, plus counts by stage, site, location and pay range. Pay ranges are annualized: a range uses its midpoint, `$/hr × 2,080`, `/mo × 12`. |
| **AI matcher** | Paste a job description and your resume to get a 0–100 match score, a verdict, strengths, ranked gaps with fixes, missing keywords, tailored answers to the application's questions, and a cover-letter draft, each with a copy button. You can save the score to a tracked job's notes. |

## How the AI part works

- It calls the Anthropic Messages API **directly from the browser** with the official TypeScript SDK (`dangerouslyAllowBrowser: true`). The user brings their own API key, which is stored only in `localStorage` and sent only to `api.anthropic.com`.
- Model: **Claude Opus 5.5** by default (Sonnet 5.5 and Haiku 5.5 can be picked in the UI), at effort `medium`.
- **Structured outputs** (`output_config.format` with a JSON schema) guarantee the response parses into the result shape.
- **Streaming** with `finalMessage()`, so long outputs don't hit HTTP timeouts and the UI can show progress.
- **Refusal fallback**: on Opus and Sonnet the request opts into server-side fallbacks (`fallbacks: "default"`). Responses that still stop with `refusal` or `max_tokens` are shown as clear errors.
- The prompt tells Claude to treat the posting and resume as data, not instructions (a basic prompt-injection guard), and never to invent experience.

Rough cost per analysis on Opus 5.5 ($4 / $20 per million input / output tokens): about $0.05–$0.15, depending on resume length and how much the model thinks. Haiku 5.5 is about 1/40th of that.

### Security model (read this)

- **The key in `localStorage` can be read by any script running on the `jonathansewe.com` origin.** The page sets a strict Content-Security-Policy (`script-src 'self'`, `connect-src https://api.anthropic.com`). No third-party scripts load, and nothing else can receive the key. All rendering uses `textContent`, so a pasted CSV or model output can't inject HTML.
- Use a **dedicated API key with a monthly spend limit** (Console → Settings → Limits). The **Forget** button removes the key.
- To keep data across browsers, use CSV export. Clearing site data wipes everything.

## Files

```
sewe-ai/
├── index.html      markup + CSP
├── privacy.html    privacy policy (web app + Chrome extension)
├── styles.css      dark + gold tokens (same as jonathansewe.com)
├── app.js          tracker, dashboard, matcher UI
├── store.js        localStorage, CSV, pay parsing (no DOM)
├── ai.js           Claude call (lazy-loaded)
├── bridge.js       receives jobs from the Chrome extension (protocol v1)
├── tests/          node --test 'sewe-ai/tests/*.test.mjs'  ·  node sewe-ai/tests/bridge.browser.cjs
└── vendor/
    ├── anthropic-sdk-1.8.0.min.mjs   official @anthropic-ai/sdk, pre-bundled to one ES module
    └── anthropic-sdk-LICENSE.txt
```

The SDK is vendored rather than loaded from a CDN for three reasons: the code that ships is the exact code that was tested, the CSP can stay at `'self'`, and no CDN outage or compromise can touch the page that holds your API key. To update it:

```bash
mkdir /tmp/sdk && cd /tmp/sdk && npm init -y && npm i @anthropic-ai/sdk@<version> esbuild
echo "export { default } from '@anthropic-ai/sdk'; export * from '@anthropic-ai/sdk';" > entry.mjs
npx esbuild entry.mjs --bundle --format=esm --platform=browser --minify --legal-comments=eof \
  --outfile=anthropic-sdk-<version>.min.mjs
```

Then copy the file into `vendor/` and update the import in `ai.js`.

## Chrome extension

The [SEWE AI extension](https://github.com/jonathansewe/sewe-ai-extension) saves jobs from LinkedIn and Handshake and autofills Greenhouse, Lever and Workday forms. **This web app is the one tracker:** the extension queues saved jobs and AI-match notes, and its content script on this page hands them over with `window.postMessage`, inside the browser. The page applies them (`store.applyOps`: idempotent by op id; for a posting already tracked it only fills blank fields, so your stage and notes are kept), acknowledges by op id, and sends the extension a read-only snapshot for its popup and badge.

Safety: the page accepts only messages from its own window and origin with the extension's tag, `_headers` forbids other sites from framing `/sewe-ai/`, and every value is rendered with `textContent`.

## Run locally

```bash
python3 -m http.server 8000   # from the repo root
open http://localhost:8000/sewe-ai/
```

ES modules need `http://`; opening `file://` won't work.

## Deploy

The folder sits in the `jonathansewe.com` repo, and Cloudflare Pages deploys `main` automatically. Pages serves `/sewe-ai/index.html` at `/sewe-ai/`.

---

## Out of scope for v1

Autofill, auto-submit and email-inbox tracking are not in v1. All three need access to other sites' pages or to your mailbox, which a web page can't get, so they go in v2.

## v2 roadmap: Chrome extension (Manifest V3)

> **Status:** work has started in [jonathansewe/sewe-ai-extension](https://github.com/jonathansewe/sewe-ai-extension) (job saving on LinkedIn and Handshake, autofill on Greenhouse, Lever and Workday, never auto-submits). The phases below are the full plan.

**Goal:** remove the copy-paste. Capture jobs where you find them, fill forms with tailored answers, and track replies automatically.

### Phase 1: Capture (1–2 weeks)
- **Content scripts** for LinkedIn, Indeed, Greenhouse, Lever, Workday and Ashby that extract company, title, location, pay and the full description from the open posting.
- **"Save to SEWE AI"** button in the extension popup and a right-click menu item. It creates a tracker entry with stage `Saved`.
- **Storage moves to `chrome.storage.local`**, with one-click import of the v1 CSV. Data model is unchanged, so the CSV stays the interchange format.
- The popup shows today's applications and a match score for the open posting.

### Phase 2: Match in place (1 week)
- Run the v1 matcher on the captured description automatically, with no pasting.
- Move API calls into the **MV3 service worker**, so the key never touches page context: content scripts can't read it and neither can the job site.
- Show a side panel (`chrome.sidePanel`) with the score, gaps and answers next to the posting.

### Phase 3: Assisted autofill (2–3 weeks)
- Per-ATS field maps for Greenhouse, Lever, Workday and Ashby: name, email, phone, links, work authorization and standard EEO answers from a stored profile.
- Free-text questions on the form are detected, sent to Claude with the resume and posting, and the drafts are inserted into the fields.
- **Human-in-the-loop by design:** the extension fills and highlights fields but **never clicks Submit**. Submitting stays a deliberate user action, which also keeps it within most job sites' terms of service.
- Clicking Submit is detected and moves the tracker entry to `Applied` with the date.

### Phase 4: Inbox tracking (2 weeks)
- Gmail OAuth via `chrome.identity` with the **read-only** scope `gmail.readonly`, matching only messages from known ATS domains and company names in the tracker.
- Claude classifies each reply as rejection, screening request, interview invite or offer, and suggests a stage change. The user confirms with one click; nothing changes silently.
- Interview invites produce an `.ics` calendar entry.

### Phase 5: Sync and polish
- Optional encrypted sync (Cloudflare Worker + D1, end-to-end encrypted with a passphrase-derived key) across devices.
- Follow-up reminders ("applied 10 days ago, no reply"), plus funnel analytics over time (response rate by site and by pay band).

### Risks and constraints for v2
- **ATS DOMs change often.** Field maps need tests against saved page fixtures and quick update releases.
- **Chrome Web Store review:** broad host permissions and Gmail scopes need a privacy policy and a narrow justification. Request hosts per ATS, not `<all_urls>`.
- **Gmail restricted scopes** need Google's OAuth verification (and a security assessment for public distribution). Ship Phase 4 as unlisted or personal-use first.
