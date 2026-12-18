import express, { type NextFunction, type Request, type Response } from 'express';
import { initSchemaAndSeeds } from './db.ts';
import { assetsRouter } from './routes/assets.ts';
import { aiRouter } from './routes/ai.ts';
import { authRouter, usersRouter } from './routes/authAndUsers.ts';
import { emailRouter } from './routes/email.ts';
import { gatePassesRouter } from './routes/gatePasses.ts';
import { mastersRouter } from './routes/masters.ts';
import { opsRouter } from './routes/workflowsAndOps.ts';
import { isSupabaseConfigured, isVercelRuntime } from './supabaseAdmin.ts';

process.env.TZ = 'Asia/Kolkata';

initSchemaAndSeeds();

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '8mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    timezone: 'Asia/Kolkata',
    app: 'HAM-GPMS',
    backend: isSupabaseConfigured() ? 'supabase' : 'sqlite',
    runtime: isVercelRuntime() ? 'vercel' : 'node',
  });
});

// Mount Domain API Routers
app.use('/api/auth', authRouter);
app.use('/api/users', usersRouter);
app.use('/api/masters', mastersRouter);
app.use('/api/assets', assetsRouter);
app.use('/api/gate-passes', gatePassesRouter);
app.use('/api/ops', opsRouter);
app.use('/api/ai', aiRouter);
app.use('/api/email', emailRouter);

// JSON 404 fallback for unmatched API routes
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Global error fallback
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('Unhandled API error:', err);
  const message = err instanceof Error ? err.message : 'Internal server error';
  if (!res.headersSent) {
    res.status(500).json({ error: message });
  }
});

export default app;
