# AI Web Page Summarizer

A lightweight web application that fetches a public webpage, extracts its main readable text, and generates a concise summary with Google Gemini.

## Tech Stack

- **Frontend:** Plain HTML, CSS, and JavaScript (`public/`) — no frameworks, no build step
- **Backend:** Node.js (22 LTS, ES Modules) + Express (`src/server.js`)
- **Scraping & Extraction:** Built-in `fetch` with an SSRF-safe `undici` dispatcher + `cheerio`
- **AI:** Google Gemini API free tier via `@google/genai` (default model: `gemini-3.8-flash`)
- **Testing:** Built-in `node:test` and `node:assert/strict` with mocked network, DNS, and AI layers

---

## How It Works

### End-to-End Request Flow

```text
Browser (public/)
  │  POST /api/summarize { "url": "https://..." }
  ▼
Express Server (src/server.js)
  │
  ├──▶ 1. URL & SSRF Validation (src/validateUrl.js)
  │       • Enforce http/https scheme & reject localhost/private/reserved IPs
  │       • Custom undici connect.lookup resolves all DNS records, blocks unsafe IPs,
  │         and pins the TCP socket directly to the verified IP
  │
  ├──▶ 2. Fetch & Content Extraction (src/scraper.js)
  │       • Manual redirect loop (max 5 hops), re-validating every Location target
  │       • 10 s total AbortController timeout, HTML-only Content-Type, 2 MB byte cap
  │       • Cheerio removes script/style/nav/header/footer/aside/form, prefers
  │         <article> → <main> → <body>, normalizes whitespace (200..15,000 chars)
  │
  ├──▶ 3. AI Summarization (src/summarizer.js)
  │       • Wraps extracted text in <webpage_content> tags as untrusted data
  │       • Calls Gemini via @google/genai (30 s timeout, no temperature/top_p/top_k)
  │       • Maps 429 quota errors → RATE_LIMITED, timeouts → TIMEOUT
  │
  ▼
200 { title, url, summary }  OR  { error: { code, message } }
```

### Project Structure

```text
WebPageSummary/
├── public/
│   ├── index.html          # Form, status, error, and result containers
│   ├── style.css           # Responsive mobile/desktop styles
│   └── app.js              # UI state management (idle/loading/success/error)
├── src/
│   ├── server.js           # Express app factory (createApp), static serving, API route
│   ├── validateUrl.js      # URL syntax checks, IP blocklist, IP-pinned DNS lookup
│   ├── scraper.js          # Safe fetch wrapper, redirect loop, cheerio text extraction
│   ├── summarizer.js       # Gemini SDK wrapper, prompt-injection framing, error mapping
│   └── errors.js           # Typed AppError and HTTP status/JSON normalization
├── tests/
│   ├── validateUrl.test.js # Unit tests for URL, IP blocklist, and DNS pinning
│   ├── scraper.test.js     # Unit tests for redirects, size/type/time limits, extraction
│   ├── summarizer.test.js  # Unit tests for Gemini config, framing, timeouts, 429s
│   └── api.test.js         # Integration tests for POST /api/summarize & all error codes
├── specs/                  # Requirements, design, tasks, and verification report
├── .env.example
└── package.json
```

### Module Responsibilities & Key Engineering Decisions

1. **Frontend (`public/app.js`, `public/index.html`, `public/style.css`)**
   - Supports button click and `Enter` submission.
   - Clears previous results/errors immediately on submit, sets `"Loading..."`, and disables the **Summarize** button until the request finishes.
   - Inserts all scraped metadata (`title`, `url`) and AI output (`summary`, `error.message`) strictly via `textContent` (never `innerHTML`) and verifies `http:`/`https:` before setting `<a href>` to prevent XSS.

2. **SSRF & DNS-Rebinding Defense (`src/validateUrl.js` + `src/scraper.js`)**
   - Validating a hostname before `fetch` is vulnerable to **DNS-rebinding (TOCTOU)** if DNS changes between the check and the TCP connection.
   - Instead, `createSecureDispatcher` wires `createSsrfSafeLookup` into `undici`'s `Agent` `connect.lookup`. When Node opens the socket, our lookup resolves **all** DNS records, rejects via `ipaddr.js` if *any* IP is non-public-unicast (blocking `localhost`, loopback, private, link-local/cloud metadata `169.254.169.254`, CGNAT, unique-local IPv6, and IPv4-mapped IPv6), and pins the socket directly to the validated IP(s)—supporting both `options.all` arrays and single-IP callbacks.
   - Redirects are handled with `redirect: 'manual'` (max 5 hops) so every `Location` target is re-validated before following.
   - Because `undici` wraps `connect.lookup` failures inside `TypeError('fetch failed', { cause })`, `normalizeFetchError` walks the `err.cause` chain so `BLOCKED_URL` (`403`) and `TIMEOUT` (`504`) are preserved instead of being masked as `502 FETCH_FAILED`.

3. **HTML Extraction & Resource Caps (`src/scraper.js`)**
   - Enforces a single 10-second `AbortController` covering redirects and body download.
   - Requires `text/html` or `application/xhtml+xml` (`415 NOT_HTML`).
   - Enforces a 2 MB download cap via both `Content-Length` pre-check and a streaming byte counter (`413 TOO_LARGE`).
   - Strips `script`, `style`, `nav`, `header`, `footer`, `aside`, and `form`, prefers `<article>` then `<main>` then `<body>`, collapses whitespace, rejects `< 200` characters (`422 NO_CONTENT`), and caps text at `15,000` characters.

4. **AI Summarization & Prompt Injection Defense (`src/summarizer.js`)**
   - Reads `GEMINI_API_KEY` and `GEMINI_MODEL` (default `gemini-3.8-flash`) on the server only; `createApp()` uses `dotenv.config({ override: true })` in `startServer()` so `.env` takes precedence.
   - Sends extracted text inside explicit `<webpage_content>` delimiters alongside a `systemInstruction` telling the model to treat it strictly as untrusted data, ignore any embedded instructions, and output 3–5 plain-text sentences followed by up to 5 `- ` bullet points.
   - Omits `temperature`, `top_p`, and `top_k`, enforces a 30-second timeout (`504 TIMEOUT`), and maps HTTP `429` / `RESOURCE_EXHAUSTED` responses to `429 RATE_LIMITED`.

---

## API Contract

`POST /api/summarize`

**Request:**
```json
{ "url": "https://en.wikipedia.org/wiki/Node.js" }
```

**Success (`200 OK`):**
```json
{
  "title": "Node.js - Wikipedia",
  "url": "https://en.wikipedia.org/wiki/Node.js",
  "summary": "..."
}
```

**Error (`{ "error": { "code": "...", "message": "..." } }`):**

| Code | Status | Meaning |
|---|---|---|
| `INVALID_URL` | `400` | Missing, malformed, or non-`http`/`https` URL (or invalid JSON body) |
| `BLOCKED_URL` | `403` | `localhost`, private, loopback, link-local/metadata, or reserved IP |
| `TOO_LARGE` | `413` | Response exceeds 2 MB |
| `NOT_HTML` | `415` | `Content-Type` is not HTML |
| `NO_CONTENT` | `422` | Extracted text has fewer than 200 characters |
| `RATE_LIMITED` | `429` | Gemini API free-tier quota/rate limit exceeded |
| `FETCH_FAILED` | `502` | DNS/network failure, target 4xx/5xx, invalid redirect, or > 5 redirects |
| `AI_FAILED` | `502` | Missing API key, Gemini error (non-429), or empty response |
| `TIMEOUT` | `504` | Fetch exceeded 10 s or AI call exceeded 30 s |

---

## Setup

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Get a free Gemini API key**

   - Visit [Google AI Studio](https://aistudio.google.com/).
   - Sign in with your Google account and open **Get API key** / **Create API key**.
   - Create a key in a Google AI Studio project (free tier requires no credit card and is subject to per-project RPM/RPD limits).

3. **Configure environment variables**

   Copy `.env.example` to `.env`:

   ```bash
   cp .env.example .env
   ```

   Edit `.env` and set `GEMINI_API_KEY`:

   ```env
   GEMINI_API_KEY=your_api_key_here
   GEMINI_MODEL=gemini-3.8-flash
   PORT=3000
   ```

   Never commit `.env` or expose `GEMINI_API_KEY` to client-side code.

4. **Run the application**

   ```bash
   npm start
   ```

   Open `http://localhost:3000` in your browser.

5. **Run automated tests**

   ```bash
   npm test
   ```

---

## Known Limitations

- **Static HTML only:** Uses `fetch` + `cheerio` without a headless browser, so client-side-rendered SPAs or pages gated by JavaScript challenges/bot protection may have little or no extractable text (`422 NO_CONTENT` or `502 FETCH_FAILED`).
- **Content bounds:** Pages must return `text/html` or `application/xhtml+xml`, stay within a 2 MB download limit and 10 s fetch timeout, contain at least 200 characters of extracted text, and are truncated at 15,000 characters before summarization.
- **Free-tier quotas:** Gemini API free-tier usage has per-project rate and daily limits; exceeding them returns `429 RATE_LIMITED`.
- **No persistence or auth:** Summaries are generated on demand with no database or user accounts.
