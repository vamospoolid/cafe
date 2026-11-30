import { Request, Response, NextFunction } from 'express';

const MAX_SANITIZE_DEPTH = 16;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Sanitizes input string/object to prevent stored/reflected XSS, deeply nested DoS,
 * and prototype pollution attacks.
 */
export function sanitizeValue(value: any, depth: number = 0): any {
  if (depth > MAX_SANITIZE_DEPTH) {
    throw new Error('MAX_PAYLOAD_DEPTH_EXCEEDED');
  }

  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    // 1. Remove dangerous script tags and event handlers
    return value
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
      .replace(/javascript\s*:/gi, '')
      .replace(/on\w+\s*=/gi, '')
      .trim();
  }

  if (Array.isArray(value)) {
    return value.map(item => sanitizeValue(item, depth + 1));
  }

  if (typeof value === 'object') {
    const cleanObj: Record<string, any> = {};
    for (const key of Object.keys(value)) {
      // 2. Prevent prototype pollution
      if (DANGEROUS_KEYS.has(key)) {
        continue;
      }
      cleanObj[key] = sanitizeValue(value[key], depth + 1);
    }
    return cleanObj;
  }

  return value;
}

function sanitizeFlatObjectInPlace(target: Record<string, any>): void {
  for (const key of Object.keys(target)) {
    if (DANGEROUS_KEYS.has(key)) {
      delete target[key];
      continue;
    }
    target[key] = sanitizeValue(target[key], 1);
  }
}

/**
 * Express middleware to sanitize all incoming request bodies, queries, and params.
 * Fail-closed: rejects malformed or excessively deep payloads with 400 Bad Request.
 */
export function securitySanitizerMiddleware(req: Request, res: Response, next: NextFunction) {
  try {
    if (req.body && typeof req.body === 'object') {
      req.body = sanitizeValue(req.body, 0);
    }
    if (req.query && typeof req.query === 'object') {
      // Express 5 defines req.query as a getter re-parsed on each access; shadow it with the sanitized object.
      const sanitizedQuery = sanitizeValue(req.query, 0);
      Object.defineProperty(req, 'query', {
        value: sanitizedQuery,
        writable: true,
        enumerable: true,
        configurable: true
      });
    }
    if (req.params && typeof req.params === 'object') {
      sanitizeFlatObjectInPlace(req.params as Record<string, any>);
    }
    next();
  } catch (err: any) {
    console.error('[SecuritySanitizer] Rejected unsafe payload:', err?.message || err);
    return res.status(400).json({
      error: 'Format permintaan tidak valid atau melebihi batas keamanan struktur data.',
      code: err?.message === 'MAX_PAYLOAD_DEPTH_EXCEEDED' ? 'MAX_PAYLOAD_DEPTH_EXCEEDED' : 'INVALID_REQUEST_PAYLOAD'
    });
  }
}
