import crypto from 'crypto';
import { getJwtSecret } from './jwtSecret';

/**
 * Compact HMAC-SHA256 signed tokens for public QR Dine-In tables and public digital invoices.
 * Prevents sequential numeric ID enumeration and cross-tenant table/order spoofing.
 */

function computeHmac(purpose: string, payloadB64: string): string {
  return crypto
    .createHmac('sha256', getJwtSecret())
    .update(`${purpose}:${payloadB64}`)
    .digest()
    .subarray(0, 16)
    .toString('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function signTableQrToken(tenantId: string, tableId: number): string {
  const payloadB64 = Buffer.from(`${tenantId}|${tableId}`, 'utf8').toString('base64url');
  const sig = computeHmac('QR_TABLE_V1', payloadB64);
  return `t1.${payloadB64}.${sig}`;
}

export function verifyTableQrToken(token: string | undefined | null): { tenantId: string; tableId: number } | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 't1') return null;
  const [, payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) return null;

  const expectedSig = computeHmac('QR_TABLE_V1', payloadB64);
  if (!safeEqual(providedSig, expectedSig)) return null;

  try {
    const decoded = Buffer.from(payloadB64, 'base64url').toString('utf8');
    const sepIdx = decoded.lastIndexOf('|');
    if (sepIdx <= 0) return null;
    const tenantId = decoded.slice(0, sepIdx);
    const tableId = Number(decoded.slice(sepIdx + 1));
    if (!tenantId || !Number.isInteger(tableId) || tableId <= 0) return null;
    return { tenantId, tableId };
  } catch {
    return null;
  }
}

export function signReceiptToken(tenantId: string, docNumber: string): string {
  const payloadB64 = Buffer.from(`${tenantId}|${docNumber}`, 'utf8').toString('base64url');
  const sig = computeHmac('PUBLIC_RECEIPT_V1', payloadB64);
  return `r1.${payloadB64}.${sig}`;
}

export function verifyReceiptToken(token: string | undefined | null): { tenantId: string; docNumber: string } | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'r1') return null;
  const [, payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) return null;

  const expectedSig = computeHmac('PUBLIC_RECEIPT_V1', payloadB64);
  if (!safeEqual(providedSig, expectedSig)) return null;

  try {
    const decoded = Buffer.from(payloadB64, 'base64url').toString('utf8');
    const sepIdx = decoded.lastIndexOf('|');
    if (sepIdx <= 0) return null;
    const tenantId = decoded.slice(0, sepIdx);
    const docNumber = decoded.slice(sepIdx + 1);
    if (!tenantId || !docNumber) return null;
    return { tenantId, docNumber };
  } catch {
    return null;
  }
}
