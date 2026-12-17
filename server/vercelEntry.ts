import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Express } from 'express';

let cachedAppPromise: Promise<Express> | null = null;

async function getApp(): Promise<Express> {
  if (!cachedAppPromise) {
    cachedAppPromise = import('./createAuthApp.ts')
      .then((mod) => mod.createAuthApp())
      .catch((err) => {
        cachedAppPromise = null;
        throw err;
      });
  }
  return cachedAppPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const app = await getApp();
    app(req, res);
  } catch (err) {
    console.error('Vercel serverless initialization error:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          ok: false,
          error: 'Authentication server failed to initialize.',
        }),
      );
    }
  }
}
