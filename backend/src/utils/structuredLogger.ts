import pino from 'pino';
import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';

export const logger = pino({
  level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'production' ? 'info' : 'warn'),
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'password',
      'passwordHash',
      'pin',
      'token',
      'refreshToken',
      'secret',
      'midtransServerKey'
    ],
    censor: '[REDACTED]'
  },
  base: {
    service: 'codepos-saas-backend',
    env: process.env.NODE_ENV || 'development'
  }
});

/**
 * Middleware Structured Request Logging & Correlation ID (X-Request-Id).
 * Mencatat setiap HTTP request terstruktur (tenantId, userId, method, path, statusCode, durationMs)
 * tanpa membocorkan kredensial / password.
 */
export function requestCorrelationMiddleware(req: Request, res: Response, next: NextFunction) {
  const requestId = (req.headers['x-request-id'] as string) || crypto.randomUUID();
  (req as any).requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startedAt = process.hrtime.bigint();

  res.on('finish', () => {
    // Skip noisy health checks & static assets at info level unless error
    if ((req.path === '/api/health/ping' || req.path.startsWith('/uploads')) && res.statusCode < 400) {
      return;
    }

    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const tenantId = (req as any).tenantId || (req as any).user?.tenantId || null;
    const userId = (req as any).user?.id || null;

    const logPayload = {
      requestId,
      method: req.method,
      path: req.originalUrl || req.url,
      statusCode: res.statusCode,
      durationMs: Math.round(durationMs * 100) / 100,
      tenantId,
      userId,
      ip: req.ip || req.socket?.remoteAddress || null
    };

    if (res.statusCode >= 500) {
      logger.error(logPayload, 'HTTP Server Error');
    } else if (res.statusCode >= 400) {
      logger.warn(logPayload, 'HTTP Client Error');
    } else if (process.env.ENABLE_HTTP_ACCESS_LOG === 'true') {
      logger.info(logPayload, 'HTTP Request Completed');
    }
  });

  next();
}
