import crypto from 'crypto';
import { getEphemeralJson, setEphemeralJson } from '../lib/ephemeralStore';

const DEV_FALLBACK_SECRET = 'dev_only_codepos_ephemeral_secret_do_not_use_in_prod';

/**
 * Mengambil JWT_SECRET dari environment variable secara terpusat.
 * Di mode production, server gagal start jika JWT_SECRET belum diisi atau terlalu lemah (< 32 karakter).
 */
export function getJwtSecret(): string {
  const envSecret = process.env.JWT_SECRET;
  if (process.env.NODE_ENV === 'production') {
    if (!envSecret || envSecret === 'super_secret_pooos_key' || envSecret.length < 32) {
      throw new Error('SECURITY_FATAL: JWT_SECRET wajib diisi di environment variable (>= 32 karakter) pada mode produksi.');
    }
    return envSecret;
  }
  return envSecret || 'super_secret_pooos_key';
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// L1 fast local cache + Redis-backed shared token revocation blocklist
const revokedTokenMap = new Map<string, number>();

export async function revokeToken(token: string, ttlSeconds: number = 7 * 24 * 60 * 60): Promise<void> {
  if (!token) return;
  const key = hashToken(token);
  const safeTtl = Math.max(60, ttlSeconds);
  const expiresAt = Date.now() + safeTtl * 1000;
  revokedTokenMap.set(key, expiresAt);

  // Lazy cleanup if map grows
  if (revokedTokenMap.size > 5000) {
    const now = Date.now();
    for (const [k, exp] of revokedTokenMap.entries()) {
      if (exp <= now) revokedTokenMap.delete(k);
    }
  }

  await setEphemeralJson(`auth:revoked:${key}`, { revokedAt: Date.now() }, safeTtl);
}

export async function isTokenRevoked(token: string): Promise<boolean> {
  if (!token) return true;
  const key = hashToken(token);
  const exp = revokedTokenMap.get(key);
  if (exp) {
    if (Date.now() <= exp) return true;
    revokedTokenMap.delete(key);
  }
  const persisted = await getEphemeralJson<{ revokedAt: number }>(`auth:revoked:${key}`);
  return persisted !== null;
}

export { DEV_FALLBACK_SECRET };
