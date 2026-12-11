# AI Web Page Summarizer

A lightweight web application that fetches a public webpage, extracts its main readable text, and generates a concise summary with Google Gemini.

## Tech Stack

- **Frontend:** Plain HTML, CSS, and JavaScript (`public/`)
- **Backend:** Node.js (22 LTS) + Express (`src/server.js`)
- **Scraping & Extraction:** Built-in `fetch` with an SSRF-safe `undici` dispatcher + `cheerio`
- **AI:** Google Gemini API free tier via `@google/genai` (default model: `gemini-3.8-flash`)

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

## Known Limitations

- **Static HTML only:** Uses `fetch` + `cheerio` without a headless browser, so client-side-rendered SPAs or pages gated by JavaScript challenges/bot protection may have little or no extractable text (`422 NO_CONTENT` or `502 FETCH_FAILED`).
- **Content bounds:** Pages must return `text/html` or `application/xhtml+xml`, stay within a 2 MB download limit and 10 s fetch timeout, contain at least 200 characters of extracted text, and are truncated at 15,000 characters before summarization.
- **Free-tier quotas:** Gemini API free-tier usage has per-project rate and daily limits; exceeding them returns `429 RATE_LIMITED`.
- **No persistence or auth:** Summaries are generated on demand with no database or user accounts.
