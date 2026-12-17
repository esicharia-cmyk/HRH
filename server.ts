import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { initSchemaAndSeeds } from './server/db.ts';
import { assetsRouter } from './server/routes/assets.ts';
import { authRouter, usersRouter } from './server/routes/authAndUsers.ts';
import { gatePassesRouter } from './server/routes/gatePasses.ts';
import { mastersRouter } from './server/routes/masters.ts';
import { opsRouter } from './server/routes/workflowsAndOps.ts';

process.env.TZ = 'Asia/Kolkata';

initSchemaAndSeeds();

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '8mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timezone: 'Asia/Kolkata', app: 'HAM-GPMS' });
});

// Mount Domain API Routers
app.use('/api/auth', authRouter);
app.use('/api/users', usersRouter);
app.use('/api/masters', mastersRouter);
app.use('/api/assets', assetsRouter);
app.use('/api/gate-passes', gatePassesRouter);
app.use('/api/ops', opsRouter);

// Serve Vite in dev or built SPA in production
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
app.listen(PORT, '0.0.0.0', () => {
  console.log(`HAM-GPMS server listening on http://0.0.0.0:${PORT}`);
});
