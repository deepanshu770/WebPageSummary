import test from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '../src/errors.js';
import {
  extractMainContent,
  fetchHtml,
  MAX_BYTES,
  MAX_CONTENT_CHARS,
  scrapePage,
} from '../src/scraper.js';

const LONG_BODY = 'This is an informative paragraph about web scraping and summarization systems. '.repeat(5);

function mockResponse(body, { status = 200, headers = {}, url = 'https://example.com/page' } = {}) {
  const res = new Response(body, { status, headers });
  Object.defineProperty(res, 'url', { value: url });
  return res;
}

test('extractMainContent removes boilerplate tags and prioritizes <article> then <main> then <body>', () => {
  const html = `
    <html>
      <head><title>  Sample   Article  </title><style>.x{}</style></head>
      <body>
        <header>Top Header Nav</header>
        <nav>Menu links</nav>
        <aside>Sidebar ads</aside>
        <form><input type="text" />Search form</form>
        <main>Main fallback content ${LONG_BODY}</main>
        <article>
          <script>console.log('ignored')</script>
          Primary article content. ${LONG_BODY}
        </article>
        <footer>Copyright notice</footer>
      </body>
    </html>
  `;

  const result = extractMainContent(html, 'https://example.com');
  assert.equal(result.title, 'Sample Article');
  assert.match(result.text, /^Primary article content\./);
  assert.doesNotMatch(result.text, /Top Header Nav|Menu links|Sidebar ads|Search form|Copyright notice|ignored/);
});

test('extractMainContent falls back to <main>, then <body>, and falls back title to URL', () => {
  const mainHtml = `<html><body><nav>Nav</nav><main>Main section text. ${LONG_BODY}</main></body></html>`;
  const mainResult = extractMainContent(mainHtml, 'https://example.com/main');
  assert.equal(mainResult.title, 'https://example.com/main');
  assert.match(mainResult.text, /^Main section text\./);

  const bodyHtml = `<html><head><title>Body Page</title></head><body><p>Body text. ${LONG_BODY}</p></body></html>`;
  const bodyResult = extractMainContent(bodyHtml, 'https://example.com/body');
  assert.equal(bodyResult.title, 'Body Page');
  assert.match(bodyResult.text, /^Body text\./);
});

test('extractMainContent rejects fewer than 200 characters with NO_CONTENT and caps at 15,000', () => {
  assert.throws(
    () => extractMainContent('<html><body><p>Too short.</p></body></html>', 'https://example.com'),
    (err) => err instanceof AppError && err.code === 'NO_CONTENT' && err.status === 422
  );

  const huge = 'a'.repeat(20_000);
  const capped = extractMainContent(`<html><body><p>${huge}</p></body></html>`, 'https://example.com');
  assert.equal(capped.text.length, MAX_CONTENT_CHARS);
});

test('fetchHtml follows valid redirects up to 5 hops and blocks redirects to internal/localhost URLs', async () => {
  let calls = 0;
  const result = await fetchHtml('https://example.com/start', {
    fetchImpl: async (url) => {
      calls += 1;
      if (calls === 1) {
        return mockResponse(null, { status: 302, headers: { location: '/final' }, url });
      }
      return mockResponse(`<html><body><p>${LONG_BODY}</p></body></html>`, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        url,
      });
    },
  });

  assert.equal(calls, 2);
  assert.equal(result.finalUrl, 'https://example.com/final');

  await assert.rejects(
    () =>
      fetchHtml('https://example.com/evil', {
        fetchImpl: async () =>
          mockResponse(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } }),
      }),
    (err) => err instanceof AppError && err.code === 'BLOCKED_URL' && err.status === 403
  );
});

test('fetchHtml rejects more than 5 redirects with FETCH_FAILED', async () => {
  await assert.rejects(
    () =>
      fetchHtml('https://example.com/loop', {
        fetchImpl: async () =>
          mockResponse(null, { status: 302, headers: { location: 'https://example.com/loop' } }),
      }),
    (err) => err instanceof AppError && err.code === 'FETCH_FAILED' && err.status === 502
  );
});

test('fetchHtml rejects non-HTML Content-Type with NOT_HTML', async () => {
  await assert.rejects(
    () =>
      fetchHtml('https://example.com/doc.pdf', {
        fetchImpl: async () =>
          mockResponse('PDF', { status: 200, headers: { 'content-type': 'application/pdf' } }),
      }),
    (err) => err instanceof AppError && err.code === 'NOT_HTML' && err.status === 415
  );
});

test('fetchHtml rejects payloads over 2 MB via Content-Length or streaming byte count with TOO_LARGE', async () => {
  await assert.rejects(
    () =>
      fetchHtml('https://example.com/big-header', {
        fetchImpl: async () =>
          mockResponse('<html></html>', {
            status: 200,
            headers: {
              'content-type': 'text/html',
              'content-length': String(MAX_BYTES + 1),
            },
          }),
      }),
    (err) => err instanceof AppError && err.code === 'TOO_LARGE' && err.status === 413
  );

  const oversizedStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_BYTES + 10));
      controller.close();
    },
  });

  await assert.rejects(
    () =>
      fetchHtml('https://example.com/big-stream', {
        fetchImpl: async () =>
          mockResponse(oversizedStream, {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
      }),
    (err) => err instanceof AppError && err.code === 'TOO_LARGE' && err.status === 413
  );
});

test('fetchHtml maps HTTP error status to FETCH_FAILED and abort timeout to TIMEOUT', async () => {
  await assert.rejects(
    () =>
      fetchHtml('https://example.com/missing', {
        fetchImpl: async () => mockResponse('Not Found', { status: 404, headers: { 'content-type': 'text/html' } }),
      }),
    (err) => err instanceof AppError && err.code === 'FETCH_FAILED' && err.status === 502
  );

  await assert.rejects(
    () =>
      scrapePage('https://example.com/slow', {
        timeoutMs: 25,
        fetchImpl: (_url, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
          }),
      }),
    (err) => err instanceof AppError && err.code === 'TIMEOUT' && err.status === 504
  );
});
