import compression from 'compression';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import multer from 'multer';
import { config } from './config';
import { ApiError } from './errors';
import { log } from './log';
import { windowLimiter } from './rateLimit';
import { approvalsRouter } from './routes/approvals';
import { commentsRouter } from './routes/comments';
import { quotesRouter } from './routes/quotes';
import { rfqsRouter } from './routes/rfqs';
import { suppliersRouter } from './routes/suppliers';
import { publicRouter, systemRouter } from './routes/system';

/** Fixed-window limiter for POST /auth/login (per IP). */
function loginLimiter() {
  const allow = windowLimiter(60_000);
  return (req: Request, _res: Response, next: NextFunction) => {
    if (req.method !== 'POST' || req.path !== '/auth/login') return next();
    if (!allow(req.ip ?? '', config.loginRateMax)) return next(new ApiError(429, 'RATE_LIMITED', 'Too many login attempts, try again in a minute'));
    next();
  };
}

const alreadyCompressed = /gltf-binary|spreadsheetml|application\/pdf|octet-stream/;

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }));
  app.use(cors({ origin: config.corsOrigin.split(','), exposedHeaders: ['X-Next-Cursor', 'ETag', 'Content-Range'] }));
  app.use(compression({ filter: (req, res) => !alreadyCompressed.test(String(res.getHeader('Content-Type') ?? '')) && compression.filter(req, res) }));
  app.use(express.json({ limit: '256kb' }));
  const api = express.Router();
  api.use(loginLimiter(), publicRouter, systemRouter, suppliersRouter, rfqsRouter, quotesRouter, commentsRouter, approvalsRouter);
  app.use('/api', api);
  app.use((_req, _res, next) => next(new ApiError(404, 'NOT_FOUND', 'Route not found')));
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    void _next;
    const e = toApiError(err);
    if (e.status >= 500) log.error(err);
    res.status(e.status).json({ error: { code: e.code, message: e.message, details: e.details } });
  });
  return app;
}

function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof multer.MulterError) {
    return err.code === 'LIMIT_FILE_SIZE' ? new ApiError(413, 'FILE_TOO_LARGE', `File exceeds ${config.maxUploadMb} MB`) : new ApiError(400, 'VALIDATION_ERROR', err.message);
  }
  const http = err as { status?: number; type?: string; message?: string };
  if (http?.type === 'entity.parse.failed') return new ApiError(400, 'VALIDATION_ERROR', 'Malformed JSON body');
  if (http?.type === 'entity.too.large') return new ApiError(413, 'FILE_TOO_LARGE', 'Request body too large');
  return new ApiError(500, 'INTERNAL', 'Internal server error');
}
