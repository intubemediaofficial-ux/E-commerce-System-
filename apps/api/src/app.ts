import fs from 'fs';
import express, { Application } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { corsOrigins, env, isTest, uploadDir } from './config/env';
import { logger } from './lib/logger';
import { prisma } from './lib/prisma';
import { authenticate } from './middleware/auth';
import { errorHandler, notFoundHandler } from './middleware/error';
import { openApiDocument } from './docs/openapi';
import authRouter from './modules/auth/auth.routes';
import productsRouter from './modules/products/products.routes';
import { dashboardRouter } from './modules/dashboard';
import { adminRouter } from './modules/admin';
import uploadsRouter from './modules/uploads/uploads.routes';

export function createApp(): Application {
  const app = express();

  app.set('trust proxy', 1);
  // Uploaded images are read by the web app from another origin.
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(
    cors({
      origin:
        corsOrigins.includes('*') && env.NODE_ENV === 'production'
          ? false
          : corsOrigins.includes('*')
            ? true
            : corsOrigins,
      credentials: true,
      exposedHeaders: ['Content-Disposition', 'Idempotent-Replay'],
    }),
  );
  app.use(compression());
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));
  if (!isTest) {
    app.use(pinoHttp({ logger, redact: ['req.headers.authorization', 'req.body.password'] }));
  }
  app.use(
    rateLimit({
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      limit: env.RATE_LIMIT_MAX,
      standardHeaders: true,
      legacyHeaders: false,
      skip: (req) => req.path === '/health' || req.path === '/health/ready',
    }),
  );

  app.get('/health', (_req, res) => {
    res.json({ success: true, data: { status: 'ok', uptime: process.uptime() } });
  });

  app.get('/health/ready', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ success: true, data: { status: 'ready', database: 'up' } });
    } catch (error) {
      logger.error({ error }, 'Readiness probe failed');
      res
        .status(503)
        .json({ success: false, error: { code: 'NOT_READY', message: 'Database unavailable.' } });
    }
  });

  fs.mkdirSync(uploadDir, { recursive: true });
  app.use(
    '/uploads',
    express.static(uploadDir, {
      immutable: true,
      maxAge: '30d',
      index: false,
      dotfiles: 'ignore',
    }),
  );

  if (env.NODE_ENV !== 'production' || process.env.ENABLE_API_DOCS === 'true') {
    app.get('/api/openapi.json', (_req, res) => res.json(openApiDocument));
    app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiDocument));
  }

  app.use('/api/auth', authRouter);

  // Everything below requires a valid access token and is organization scoped.
  const api = express.Router();
  api.use(authenticate);
  api.use('/products', productsRouter);
  api.use('/uploads', uploadsRouter);
  api.use('/dashboard', dashboardRouter);
  api.use('/admin', adminRouter);
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
