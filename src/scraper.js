import * as cheerio from 'cheerio';
import { Agent } from 'undici';
import { AppError } from './errors.js';
import { createSsrfSafeLookup, validateUrlSyntax } from './validateUrl.js';

export const FETCH_TIMEOUT_MS = 10_000;
export const MAX_REDIRECTS = 5;
export const MAX_BYTES = 2 * 1024 * 1024;
export const MIN_CONTENT_CHARS = 200;
export const MAX_CONTENT_CHARS = 15_000;

const HTML_MIME_TYPES = new Set(['text/html', 'application/xhtml+xml']);
const DEFAULT_HEADERS = {
  Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
  'User-Agent': 'WebPageSummarizer/1.0 (Node.js)',
};

let cachedDefaultDispatcher = null;

/**
 * Creates an undici Agent whose connect.lookup enforces SSRF checks and IP pinning.
 * @param {Function} [dnsLookup]
 * @returns {Agent}
 */
export function createSecureDispatcher(dnsLookup) {
  return new Agent({
    connect: {
      lookup: createSsrfSafeLookup(dnsLookup),
    },
  });
}

function getDefaultDispatcher() {
  if (!cachedDefaultDispatcher) {
    cachedDefaultDispatcher = createSecureDispatcher();
  }
  return cachedDefaultDispatcher;
}

/**
 * Fetches an HTML page with SSRF-safe DNS pinning, manual redirects (max 5),
 * 10 s total timeout, HTML Content-Type enforcement, and 2 MB download cap.
 * @param {string} rawUrl
 * @param {object} [deps]
 * @returns {Promise<{ html: string, finalUrl: string }>}
 */
export async function fetchHtml(rawUrl, deps = {}) {
  const {
    fetchImpl = fetch,
    dnsLookup,
    dispatcher,
    timeoutMs = FETCH_TIMEOUT_MS,
  } = deps;

  let currentUrl = validateUrlSyntax(rawUrl).toString();
  const customDispatcher = !dispatcher && dnsLookup ? createSecureDispatcher(dnsLookup) : null;
  const activeDispatcher = dispatcher ?? customDispatcher ?? (fetchImpl === fetch ? getDefaultDispatcher() : undefined);

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new AppError('TIMEOUT', 'Fetching the webpage timed out after 10 seconds.'));
  }, timeoutMs);

  try {
    const response = await followRedirects({
      startUrl: currentUrl,
      fetchImpl,
      dispatcher: activeDispatcher,
      signal: controller.signal,
    });

    assertHtmlResponse(response);
    const html = await readBodyWithLimit(response, MAX_BYTES);
    return { html, finalUrl: response.url || currentUrl };
  } catch (err) {
    throw normalizeFetchError(err, controller.signal);
  } finally {
    clearTimeout(timer);
    if (customDispatcher) {
      await customDispatcher.close().catch(() => {});
    }
  }
}

async function followRedirects({ startUrl, fetchImpl, dispatcher, signal }) {
  let currentUrl = startUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const fetchOptions = {
      method: 'GET',
      headers: DEFAULT_HEADERS,
      redirect: 'manual',
      signal,
    };
    if (dispatcher) {
      fetchOptions.dispatcher = dispatcher;
    }

    const response = await fetchImpl(currentUrl, fetchOptions);

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel?.().catch(() => {});
      if (hop === MAX_REDIRECTS) {
        throw new AppError('FETCH_FAILED', 'Too many redirects while fetching the webpage.');
      }

      const location = response.headers.get('location');
      if (!location) {
        throw new AppError('FETCH_FAILED', 'Redirect response did not include a Location header.');
      }

      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        throw new AppError('FETCH_FAILED', 'Redirect target URL is invalid.');
      }

      currentUrl = validateUrlSyntax(nextUrl).toString();
      continue;
    }

    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {});
      throw new AppError('FETCH_FAILED', `Target page returned HTTP ${response.status}.`);
    }

    return response;
  }

  throw new AppError('FETCH_FAILED', 'Too many redirects while fetching the webpage.');
}

function assertHtmlResponse(response) {
  const rawType = response.headers.get('content-type') || '';
  const mimeType = rawType.split(';')[0].trim().toLowerCase();

  if (!HTML_MIME_TYPES.has(mimeType)) {
    throw new AppError('NOT_HTML', 'The target URL did not return an HTML webpage.');
  }

  const contentLength = response.headers.get('content-length');
  if (contentLength) {
    const declaredBytes = Number(contentLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_BYTES) {
      throw new AppError('TOO_LARGE', 'The webpage exceeds the 2 MB download limit.');
    }
  }
}

async function readBodyWithLimit(response, maxBytes) {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new AppError('TOO_LARGE', 'The webpage exceeds the 2 MB download limit.');
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new AppError('TOO_LARGE', 'The webpage exceeds the 2 MB download limit.');
    }

    chunks.push(value);
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder('utf-8').decode(combined);
}

function normalizeFetchError(err, signal) {
  if (signal?.aborted && signal.reason instanceof AppError) {
    return signal.reason;
  }

  let cursor = err;
  while (cursor) {
    if (cursor instanceof AppError) {
      return cursor;
    }
    if (cursor.name === 'AbortError' || cursor.name === 'TimeoutError') {
      return new AppError('TIMEOUT', 'Fetching the webpage timed out after 10 seconds.');
    }
    cursor = cursor.cause;
  }

  return new AppError('FETCH_FAILED', 'Failed to fetch the target webpage.');
}

function collapseWhitespace(text) {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Strips non-content elements, prioritizes <article> / <main> over <body>,
 * normalizes whitespace, and enforces 200..15,000 character limits.
 * @param {string} html
 * @param {string} finalUrl
 * @returns {{ title: string, text: string }}
 */
export function extractMainContent(html, finalUrl) {
  const $ = cheerio.load(html);
  const rawTitle = collapseWhitespace($('title').first().text());
  const title = rawTitle || finalUrl;

  $('script, style, nav, header, footer, aside, form').remove();

  let extracted = '';
  for (const selector of ['article', 'main', 'body']) {
    const candidate = collapseWhitespace($(selector).text());
    if (candidate.length > 0) {
      extracted = candidate;
      break;
    }
  }

  if (extracted.length < MIN_CONTENT_CHARS) {
    throw new AppError(
      'NO_CONTENT',
      'Not enough readable text content found on this webpage (minimum 200 characters).'
    );
  }

  if (extracted.length > MAX_CONTENT_CHARS) {
    extracted = extracted.slice(0, MAX_CONTENT_CHARS);
  }

  return { title, text: extracted };
}

/**
 * Fetches and extracts main readable text from a webpage URL.
 * @param {string} rawUrl
 * @param {object} [deps]
 * @returns {Promise<{ title: string, url: string, text: string }>}
 */
export async function scrapePage(rawUrl, deps = {}) {
  const { html, finalUrl } = await fetchHtml(rawUrl, deps);
  const { title, text } = extractMainContent(html, finalUrl);
  return { title, url: finalUrl, text };
}
