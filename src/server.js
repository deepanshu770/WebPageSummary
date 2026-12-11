import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import { AppError, toErrorResponse } from './errors.js';
import { scrapePage } from './scraper.js';
import { createSummarizer } from './summarizer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');

/**
 * Creates the Express application with injectable scrape and summarize dependencies.
 * @param {object} [deps]
 * @param {Function} [deps.scrape]
 * @param {Function} [deps.summarize]
 * @returns {import('express').Express}
 */
export function createApp({ scrape = scrapePage, summarize = createSummarizer() } = {}) {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.static(PUBLIC_DIR));
  app.use(express.json({ limit: '16kb' }));

  app.post('/api/summarize', async (req, res) => {
    const rawUrl = req.body?.url;
    if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
      throw new AppError('INVALID_URL', 'Please provide a valid webpage URL.');
    }

    const page = await scrape(rawUrl);
    const summary = await summarize(page);

    res.status(200).json({
      title: page.title,
      url: page.url,
      summary,
    });
  });

  app.use((err, _req, res, _next) => {
    const { status, body } = toErrorResponse(err);
    res.status(status).json(body);
  });

  return app;
}

export function startServer() {
  dotenv.config({ override: true });
  const port = Number(process.env.PORT) || 3000;
  const app = createApp();
  return app.listen(port, () => {
    console.log(`AI Web Page Summarizer listening on http://localhost:${port}`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  startServer();
}
