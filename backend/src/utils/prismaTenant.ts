import { PrismaClient, Prisma } from '@prisma/client';
import { TenantContext } from './tenantContext';
import prisma, { TENANT_SCOPED_MODELS } from '../db';

const TENANT_SCOPED_MODEL_KEYS = new Set(
  Array.from(TENANT_SCOPED_MODELS).map((m) => m.charAt(0).toLowerCase() + m.slice(1))
);

export function createTenantPrismaClient(basePrisma: PrismaClient = prisma) {
  return basePrisma.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }: any) {
          const modelKey = model ? model.charAt(0).toLowerCase() + model.slice(1) : '';

          // Jika bukan model yang memiliki tenantId atau operasi platform admin bypass, jalankan query langsung
          if (!TENANT_SCOPED_MODEL_KEYS.has(modelKey) || TenantContext.isPlatformAdmin()) {
            return query(args);
          }

          const currentTenantId = TenantContext.getTenantId();
          if (!currentTenantId) {
            throw Object.assign(
              new Error(`RLS/TenantContext fail-closed: tenantId tidak tersedia untuk operasi ${model}.${operation}`),
              { code: 'MISSING_TENANT_CONTEXT' }
            );
          }

          // 1. Injeksi tenantId pada query pembacaan (findFirst, findMany, count, aggregate, groupBy)
          if (
            operation === 'findMany' ||
            operation === 'findFirst' ||
            operation === 'findFirstOrThrow' ||
            operation === 'count' ||
            operation === 'aggregate' ||
            operation === 'groupBy'
          ) {
            args.where = {
              ...(args.where || {}),
              tenantId: currentTenantId
            };
          }

          // 2. Injeksi tenantId pada query pembuatan data (create, createMany, createManyAndReturn)
          if (operation === 'create' && args.data) {
            args.data = {
              ...args.data,
              tenantId: currentTenantId
            };
          }

          if ((operation === 'createMany' || operation === 'createManyAndReturn') && args.data) {
            if (Array.isArray(args.data)) {
              args.data = args.data.map((item: any) => ({
                ...item,
                tenantId: currentTenantId
              }));
            }
          }

          // 3. Injeksi tenantId pada operasi update & delete batch
          if (operation === 'updateMany' || operation === 'deleteMany') {
            args.where = {
              ...(args.where || {}),
              tenantId: currentTenantId
            };
          }

          return query(args);
        }
      }
    }
  });
}

/**
 * Executes an interactive transaction with real PostgreSQL Row Level Security (RLS) enforcement.
 * - Fails CLOSED if no tenantId is provided and caller is not Platform Admin (no more silent PLATFORM_SUPERADMIN fallback!).
 * - Switches role transaction-locally (`SET LOCAL ROLE codepos_app`) so even superuser connections obey RLS policies.
 * - Uses parameterized `set_config('app.current_tenant_id', $1, true)` (zero SQL interpolation).
 */
export async function withTenantRLS<T>(
  tenantId: string | null | undefined,
  callback: (tx: Prisma.TransactionClient) => Promise<T>,
  prismaClient: PrismaClient = prisma
): Promise<T> {
  const isPlatformAdmin = TenantContext.isPlatformAdmin();
  const resolvedTenantId = (tenantId && String(tenantId).trim()) || TenantContext.getTenantId();

  let effectiveTenantId: string;
  if (resolvedTenantId === 'PLATFORM_SUPERADMIN') {
    if (!isPlatformAdmin) {
      throw Object.assign(
        new Error('Akses Ditolak: Hanya Platform SuperAdmin yang boleh menggunakan konteks RLS PLATFORM_SUPERADMIN.'),
        { code: 'RLS_SUPERADMIN_FORBIDDEN' }
      );
    }
    effectiveTenantId = 'PLATFORM_SUPERADMIN';
  } else if (resolvedTenantId) {
    effectiveTenantId = resolvedTenantId;
  } else if (isPlatformAdmin) {
    effectiveTenantId = 'PLATFORM_SUPERADMIN';
  } else {
    throw Object.assign(
      new Error('RLS_TENANT_CONTEXT_REQUIRED: tenantId wajib tersedia untuk eksekusi transaksi RLS.'),
      { code: 'RLS_TENANT_CONTEXT_REQUIRED' }
    );
  }

  return prismaClient.$transaction(async (tx) => {
    // Switch ke non-superuser role secara LOCAL untuk transaksi ini saja agar PostgreSQL RLS benar-benar menegakkan isolasi
    await tx.$executeRaw`SET LOCAL ROLE codepos_app`;

    // Parameterized transaction-local GUC variable (anti SQL injection)
    await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${effectiveTenantId}, true)`;

    return callback(tx);
  });
}

/**
 * Convenience wrapper menggunakan TenantContext aktif untuk menjalankan transaksi RLS.
 */
export async function runWithActiveTenantRLS<T>(
  callback: (tx: Prisma.TransactionClient) => Promise<T>,
  prismaClient: PrismaClient = prisma
): Promise<T> {
  return withTenantRLS(TenantContext.getTenantId(), callback, prismaClient);
}

// Global scoped Prisma instance
export const tenantPrisma = createTenantPrismaClient();
