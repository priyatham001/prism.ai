import 'dotenv/config';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createAuthApp } from './server/createAuthApp.ts';

const app = createAuthApp();

async function startServer() {
  const port = Number(process.env['PORT'] || 3000);
  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const host = process.env['HOST']?.trim();
  const onListening = () => {
    console.log(`PRISM AI server listening on http://${host || 'localhost'}:${port}`);
  };
  if (host) {
    app.listen(port, host, onListening);
  } else {
    app.listen(port, onListening);
  }
}

startServer();
