import test from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '../src/errors.js';
import { createApp } from '../src/server.js';
import { scrapePage } from '../src/scraper.js';

async function withServer(app, fn) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('POST /api/summarize returns 200 with title, url, and summary on success', async () => {
  const app = createApp({
    scrape: async (url) => ({
      title: 'Example Article',
      url: `${url}/canonical`,
      text: 'Long enough extracted article text for summarization.',
    }),
    summarize: async ({ title }) => `Summary for ${title}.\n\n- Point A`,
  });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/summarize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com' }),
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data, {
      title: 'Example Article',
      url: 'https://example.com/canonical',
      summary: 'Summary for Example Article.\n\n- Point A',
    });
  });
});

test('POST /api/summarize returns 400 INVALID_URL on missing, empty, or malformed JSON/URL', async () => {
  const app = createApp({
    scrape: scrapePage,
    summarize: async () => 'unused',
  });

  await withServer(app, async (baseUrl) => {
    const emptyRes = await fetch(`${baseUrl}/api/summarize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: '' }),
    });
    assert.equal(emptyRes.status, 400);
    assert.equal((await emptyRes.json()).error.code, 'INVALID_URL');

    const badJsonRes = await fetch(`${baseUrl}/api/summarize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad json',
    });
    assert.equal(badJsonRes.status, 400);
    assert.equal((await badJsonRes.json()).error.code, 'INVALID_URL');

    const ftpRes = await fetch(`${baseUrl}/api/summarize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'ftp://example.com/file' }),
    });
    assert.equal(ftpRes.status, 400);
    assert.equal((await ftpRes.json()).error.code, 'INVALID_URL');
  });
});

test('POST /api/summarize maps every error code to its exact HTTP status', async () => {
  const errorCases = [
    ['BLOCKED_URL', 403],
    ['TOO_LARGE', 413],
    ['NOT_HTML', 415],
    ['NO_CONTENT', 422],
    ['RATE_LIMITED', 429],
    ['FETCH_FAILED', 502],
    ['AI_FAILED', 502],
    ['TIMEOUT', 504],
  ];

  for (const [code, expectedStatus] of errorCases) {
    const app = createApp({
      scrape: async () => {
        if (code === 'RATE_LIMITED' || code === 'AI_FAILED') {
          return { title: 'T', url: 'https://example.com', text: 'x'.repeat(250) };
        }
        throw new AppError(code, `Simulated ${code}`);
      },
      summarize: async () => {
        throw new AppError(code, `Simulated ${code}`);
      },
    });

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/summarize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'https://example.com' }),
      });

      assert.equal(res.status, expectedStatus, `Expected status ${expectedStatus} for ${code}`);
      const payload = await res.json();
      assert.equal(payload.error.code, code);
      assert.equal(payload.error.message, `Simulated ${code}`);
    });
  }
});
