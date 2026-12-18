import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import app from './server/app.ts';
import { attachLiveTranslateWebSocket } from './server/liveTranslateWs.ts';

const isProd = process.env.NODE_ENV === 'production';

async function attachFrontend() {
  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/')) return next();
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }
}

await attachFrontend();

const PORT = Number(process.env.PORT || 3000);
const httpServer = app.listen(PORT, '0.0.0.0', () => {
  console.log(`HAM-GPMS server listening on http://0.0.0.0:${PORT}`);
});
attachLiveTranslateWebSocket(httpServer);
