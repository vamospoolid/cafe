import prisma from '../db';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { TenantContext, TenantContextData } from '../utils/tenantContext';
import { AuthRequest } from './authMiddleware';
import { getJwtSecret } from '../utils/jwtSecret';
import { cacheService } from '../services/CacheService';
import { StandaloneConfig } from '../utils/standaloneConfig';

const VALID_SLUG_OR_ID_RE = /^[a-zA-Z0-9_-]{2,64}$/;
const VALID_DOMAIN_RE = /^[a-z0-9.-]{3,120}$/;

function isLocalOrDevHost(hostClean: string): boolean {
  if (process.env.NODE_ENV !== 'production') return true;
  return (
    !hostClean ||
    hostClean === 'localhost' ||
    hostClean === '127.0.0.1' ||
    hostClean === '::1' ||
    hostClean.endsWith('.local')
  );
}

/**
 * Invalidate all cache entries that reference a specific tenantId.
 * Must be called whenever platform admin changes a tenant's status (suspend/activate).
 */
export async function invalidateTenantCache(tenantId: string): Promise<void> {
  await cacheService.invalidateTenant(tenantId);
}

/**
 * Clear all tenant cache entries. Used for testing or emergency reset.
 */
export async function clearAllTenantCache(): Promise<void> {
  await cacheService.clearAll();
}

export async function resolveTenantFromRequest(req: Request): Promise<{ id: string; slug: string; status: string } | null> {
  // 0. Standalone Offline Mode: bypass seluruh pencarian subdomain/domain
  if (StandaloneConfig.isStandalone()) {
    return {
      id: StandaloneConfig.getTenantId(),
      slug: 'standalone-store',
      status: 'ACTIVE'
    };
  }

  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  const hostString = Array.isArray(host) ? host[0] : host;
  const hostClean = String(hostString || '').split(':')[0].trim().toLowerCase();

  // 1. PRIORITAS #1: Lookup langsung dari Custom Domain (e.g. pos.vamospool.id atau kasir.mukiramen.com)
  if (
    hostClean &&
    hostClean !== 'localhost' &&
    hostClean !== '127.0.0.1' &&
    VALID_DOMAIN_RE.test(hostClean)
  ) {
    const data = await cacheService.remember(`cache:tenant:domain:${hostClean}`, 600, async () => {
      const tenantByDomain = await prisma.tenant.findFirst({ where: { customDomain: hostClean } });
      return tenantByDomain ? { id: tenantByDomain.id, slug: tenantByDomain.slug, status: tenantByDomain.status } : null;
    });
    if (data) return data;

    // 2. PRIORITAS #2: Ekstrak subdomain dari hostname (e.g. kopinusa.codenusa.id)
    const hostParts = hostClean.split('.');
    if (hostParts.length >= 3) {
      const subdomain = hostParts[0].toLowerCase();
      if (subdomain === 'cafe') {
        // LEGACY MAPPING: cafe.codenusa.id → tenant 'vamospool' (reserved slug)
        const subData = await cacheService.remember(`cache:tenant:slug:cafe_default`, 600, async () => {
          const tenant = await prisma.tenant.findFirst({
            where: { OR: [{ id: 'tenant-vamos-pool' }, { slug: 'vamospool' }, { slug: 'cafe' }] }
          });
          return tenant ? { id: tenant.id, slug: tenant.slug, status: tenant.status } : null;
        });
        if (subData) return subData;
      } else if (
        subdomain !== 'app' &&
        subdomain !== 'api' &&
        subdomain !== 'admin' &&
        subdomain !== 'www' &&
        VALID_SLUG_OR_ID_RE.test(subdomain)
      ) {
        const subData = await cacheService.remember(`cache:tenant:slug:${subdomain}`, 600, async () => {
          const tenant = await prisma.tenant.findUnique({ where: { slug: subdomain } });
          return tenant ? { id: tenant.id, slug: tenant.slug, status: tenant.status } : null;
        });
        if (subData) return subData;
      }
    }
  }

  // 3. PRIORITAS #3 (Fallback terkontrol): Header kustom x-tenant-slug / x-tenant-id
  //    Hanya diizinkan di mode development / host lokal (tidak pernah meng-override domain produksi)
  if (isLocalOrDevHost(hostClean)) {
    const rawHeaderSlug = typeof req.headers['x-tenant-slug'] === 'string' ? req.headers['x-tenant-slug'].trim().toLowerCase() : '';
    const rawHeaderTenantId = typeof req.headers['x-tenant-id'] === 'string' ? req.headers['x-tenant-id'].trim() : '';

    if (rawHeaderSlug && VALID_SLUG_OR_ID_RE.test(rawHeaderSlug)) {
      const data = await cacheService.remember(`cache:tenant:slug:${rawHeaderSlug}`, 600, async () => {
        const tenant = await prisma.tenant.findUnique({ where: { slug: rawHeaderSlug } });
        return tenant ? { id: tenant.id, slug: tenant.slug, status: tenant.status } : null;
      });
      if (data) return data;
    }

    if (rawHeaderTenantId && VALID_SLUG_OR_ID_RE.test(rawHeaderTenantId)) {
      const data = await cacheService.remember(`cache:tenant:id:${rawHeaderTenantId}`, 600, async () => {
        const tenant = await prisma.tenant.findUnique({ where: { id: rawHeaderTenantId } });
        return tenant ? { id: tenant.id, slug: tenant.slug, status: tenant.status } : null;
      });
      if (data) return data;
    }
  }

  return null;
}

export const tenantResolverMiddleware = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    // Jika TenantContext sudah terautentikasi oleh authenticateToken, JANGAN timpa konteksnya
    const existingCtx = TenantContext.get();
    if (existingCtx?.isAuthenticated) {
      return next();
    }

    // 1. Verifikasi kriptografis Bearer Token (TIDAK pernah menggunakan jwt.decode tanpa verifikasi!)
    let resolvedTenantId: string | undefined = req.user?.tenantId;
    let resolvedOutletId: string | undefined = req.user?.outletId;
    let tenantSlug = '';

    const authHeader = req.headers['authorization'];
    if (!resolvedTenantId && authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const tokenStr = authHeader.slice(7).trim();
        const verified = jwt.verify(tokenStr, getJwtSecret()) as any;
        if (verified && verified.tokenType !== 'REFRESH' && verified.tenantId) {
          resolvedTenantId = String(verified.tenantId);
          if (verified.outletId) resolvedOutletId = String(verified.outletId);
        }
      } catch {
        // Token tidak valid / kedaluwarsa — abaikan; akan ditolak oleh authenticateToken jika rute privat
      }
    }

    // 2. Jika tidak ada di JWT terverifikasi, selesaikan melalui domain/subdomain (dan dev fallback)
    if (!resolvedTenantId) {
      const resolved = await resolveTenantFromRequest(req);
      if (resolved) {
        resolvedTenantId = resolved.id;
        tenantSlug = resolved.slug;
      }
    }

    if (resolvedTenantId) {
      (req as any).tenantId = resolvedTenantId;
    }
    if (resolvedOutletId) {
      (req as any).outletId = resolvedOutletId;
    }

    const contextData: TenantContextData = {
      tenantId: resolvedTenantId || undefined,
      tenantSlug,
      outletId: resolvedOutletId,
      userId: req.user?.id,
      role: req.user?.role,
      permissions: Array.isArray(req.user?.permissions) ? req.user?.permissions : [],
      isPlatformAdmin: req.user?.isPlatformAdmin || false,
      isAuthenticated: false
    };

    // Jalankan seluruh lifecycle request berikutnya di dalam TenantContext AsyncLocalStorage
    TenantContext.run(contextData, () => {
      next();
    });
  } catch (error) {
    console.error('TenantResolver Middleware Error:', error);
    next();
  }
};
