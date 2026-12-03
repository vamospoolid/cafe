import { AsyncLocalStorage } from 'async_hooks';
import { PrismaClient as PgPrismaClient } from '@prisma/client';
import { TenantContext, TenantContextData } from './utils/tenantContext';

const isStandalone = process.env.STANDALONE_MODE === 'true' || process.env.DATABASE_URL?.startsWith('file:');

// Re-entrancy guard agar ownership pre-check internal tidak memicu rekursi middleware
const internalGuardBypass = new AsyncLocalStorage<boolean>();

// Seluruh 64 model domain bisnis & SaaS yang memiliki kolom `tenantId` langsung (strict single-tenant)
export const TENANT_SCOPED_MODELS = new Set<string>([
  // SaaS Core & Tenant Infrastructure
  'Outlet',
  'UserSession',
  'TenantPaymentConfig',
  'TenantFeature',
  'Subscription',
  'Invoice',
  'PaymentTransaction',
  'UsageRecord',
  'AuditLog',
  'TenantWhatsAppConfig',
  'WhatsAppTemplate',
  'WhatsAppLog',
  // Cafe / POS / Inventory / Finance / HR
  'Category',
  'Product',
  'Table',
  'Reservation',
  'Customer',
  'PointLog',
  'Order',
  'OrderItem',
  'CashFlow',
  'Attendance',
  'Settings',
  'Shift',
  'Supplier',
  'Ingredient',
  'IngredientLog',
  'RecipeItem',
  'DrinkModifier',
  'PurchaseOrder',
  'PurchaseOrderItem',
  'Debt',
  'DebtPayment',
  'LeaveRequest',
  'ShiftHandover',
  'KitchenChecklist',
  'WarehouseInbound',
  'WarehouseInboundItem',
  'WarehouseRequisition',
  'WarehouseRequisitionItem',
  'OwnerFundTransaction',
  'WarehouseSale',
  'WarehouseSaleItem',
  'EmployeeLoan',
  'EmployeeLoanPayment',
  'WasteLog',
  'Voucher',
  // Bengkel / Retail / Laundry / Rental Verticals
  'WorkOrder',
  'WorkOrderService',
  'WorkOrderPart',
  'WorkOrderReturn',
  'WorkOrderReturnItem',
  'ServiceType',
  'Vehicle',
  'MechanicProfile',
  'CommissionPayout',
  'WorkOrderInvoice',
  'WorkOrderInvoiceItem',
  'PartRequest',
  'SupplierInvoice',
  'SupplierInvoiceItem',
  'SupplierInvoicePayment',
  'ProductUOM',
  'ProductPriceTier',
  'DeliveryOrder',
  'LaundryOrder',
  'RentalOrder',
  // HR Onboarding: Kontrak Kerja & SOP Karyawan
  'EmployeeDocumentTemplate',
  'EmployeeDocument'
]);

// 3 model hybrid auth/RBAC yang punya aturan khusus (system roles / multi-tenant membership)
export const HYBRID_TENANT_MODELS = new Set<string>(['User', 'TenantMembership', 'Role']);

// Gabungan seluruh 67 model ber-tenantId untuk audit / validasi
export const ALL_TENANT_MODELS = new Set<string>([
  ...TENANT_SCOPED_MODELS,
  ...HYBRID_TENANT_MODELS
]);

function modelToDelegateKey(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

function makeNotFoundError(model: string): Error {
  const err: any = new Error(`Record not found in active tenant scope (${model}).`);
  err.code = 'P2025';
  return err;
}

function makeCrossTenantError(detail: string): Error {
  const err: any = new Error(`Cross-tenant operation blocked: ${detail}`);
  err.code = 'CROSS_TENANT_ACCESS_DENIED';
  return err;
}

function assertValidNestedTenant(data: any, activeTenantId: string, ctx: TenantContextData): void {
  if (!data || typeof data !== 'object') return;
  if (data.tenant && typeof data.tenant === 'object') {
    if (data.tenant.create || data.tenant.connectOrCreate) {
      throw makeCrossTenantError('nested tenant create/connectOrCreate tidak diizinkan dalam sesi tenant.');
    }
    if (data.tenant.connect) {
      const conn = data.tenant.connect;
      if (conn.id !== undefined && String(conn.id) !== activeTenantId) {
        throw makeCrossTenantError('nested tenant.connect.id bukan milik tenant aktif.');
      }
      if (conn.slug !== undefined && ctx.tenantSlug && String(conn.slug) !== ctx.tenantSlug) {
        throw makeCrossTenantError('nested tenant.connect.slug bukan milik tenant aktif.');
      }
      if (conn.id === undefined) {
        // Paksa ikat via id tenant aktif
        data.tenant = { connect: { id: activeTenantId } };
      }
    }
  }
}

function enforceCreateDataTenant(data: any, activeTenantId: string, ctx: TenantContextData): void {
  if (!data || typeof data !== 'object') return;
  assertValidNestedTenant(data, activeTenantId, ctx);
  if (data.tenant) {
    // Prisma melarang setting tenantId & tenant secara bersamaan
    if ('tenantId' in data) delete data.tenantId;
  } else {
    data.tenantId = activeTenantId;
  }
}

function enforceUpdateDataTenant(data: any, activeTenantId: string, ctx: TenantContextData): void {
  if (!data || typeof data !== 'object') return;
  assertValidNestedTenant(data, activeTenantId, ctx);
  if ('tenantId' in data && data.tenantId !== undefined) {
    data.tenantId = activeTenantId;
  }
}

function combineWhereAnd(existingWhere: any, extraCondition: any): any {
  if (!existingWhere || Object.keys(existingWhere).length === 0) {
    return extraCondition;
  }
  return {
    AND: [existingWhere, extraCondition]
  };
}

/**
 * Data-Layer Multi-Tenant Guard (Defense-in-Depth)
 * Mengamankan seluruh 67 model ber-tenantId (64 strict + 3 hybrid) pada semua operasi
 * baca & tulis (termasuk update, delete, upsert, findUniqueOrThrow, findFirstOrThrow,
 * createManyAndReturn, bypass filter-object where.tenantId, select tanpa tenantId, dan nested tenant).
 */
function attachTenantIsolationGuard(client: PgPrismaClient): PgPrismaClient {
  if ((client as any).__tenantGuardAttached) return client;
  (client as any).__tenantGuardAttached = true;

  client.$use(async (params, next) => {
    // Izinkan ownership pre-check internal agar tidak terjadi rekursi
    if (internalGuardBypass.getStore() === true) {
      return next(params);
    }

    const model = params.model;
    if (!model || !ALL_TENANT_MODELS.has(model)) {
      return next(params);
    }

    const ctx = TenantContext.get();
    // Hanya kunci otomatis untuk sesi terautentikasi yang memiliki tenantId dan bukan Platform SuperAdmin
    if (!ctx?.isAuthenticated || !ctx?.tenantId || ctx?.isPlatformAdmin) {
      return next(params);
    }

    const activeTenantId = ctx.tenantId;
    const action = params.action;
    const delegate = (client as any)[modelToDelegateKey(model)];

    // ─── A. HYBRID MODELS: Role, TenantMembership, User ──────────────────────
    if (HYBRID_TENANT_MODELS.has(model)) {
      if (model === 'Role') {
        if (
          action === 'findMany' ||
          action === 'findFirst' ||
          action === 'findFirstOrThrow' ||
          action === 'count' ||
          action === 'aggregate' ||
          action === 'groupBy'
        ) {
          params.args = params.args || {};
          params.args.where = combineWhereAnd(params.args.where, {
            OR: [{ tenantId: activeTenantId }, { isSystem: true, tenantId: null }]
          });
          return next(params);
        }

        if (action === 'findUnique' || action === 'findUniqueOrThrow') {
          params.args = params.args || {};
          const origSelect = params.args.select;
          let injectedTenantId = false;
          let injectedIsSystem = false;
          if (origSelect) {
            params.args.select = { ...origSelect };
            if (!origSelect.tenantId) {
              params.args.select.tenantId = true;
              injectedTenantId = true;
            }
            if (!origSelect.isSystem) {
              params.args.select.isSystem = true;
              injectedIsSystem = true;
            }
          }
          const result = await next(params);
          if (result && typeof result === 'object') {
            const allowed =
              (result as any).tenantId === activeTenantId ||
              ((result as any).isSystem === true && (result as any).tenantId === null);
            if (!allowed) {
              if (action === 'findUniqueOrThrow') throw makeNotFoundError(model);
              return null;
            }
            if (injectedTenantId) delete (result as any).tenantId;
            if (injectedIsSystem) delete (result as any).isSystem;
          }
          return result;
        }

        // Mutasi Role oleh tenant: HANYA boleh untuk custom role milik tenant aktif (bukan isSystem)
        if (action === 'create') {
          params.args = params.args || {};
          if (params.args.data) {
            enforceCreateDataTenant(params.args.data, activeTenantId, ctx);
            params.args.data.isSystem = false;
          }
          return next(params);
        }
        if (action === 'createMany' || action === 'createManyAndReturn') {
          params.args = params.args || {};
          if (Array.isArray(params.args.data)) {
            params.args.data = params.args.data.map((item: any) => ({
              ...item,
              tenantId: activeTenantId,
              isSystem: false
            }));
          } else if (params.args.data && typeof params.args.data === 'object') {
            params.args.data = { ...params.args.data, tenantId: activeTenantId, isSystem: false };
          }
          return next(params);
        }
        if (action === 'updateMany' || action === 'deleteMany') {
          params.args = params.args || {};
          params.args.where = { ...(params.args.where || {}), tenantId: activeTenantId, isSystem: false };
          if (action === 'updateMany' && params.args.data) {
            enforceUpdateDataTenant(params.args.data, activeTenantId, ctx);
            if ('isSystem' in params.args.data) params.args.data.isSystem = false;
          }
          return next(params);
        }
        if (action === 'update' || action === 'delete' || action === 'upsert') {
          params.args = params.args || {};
          if (delegate && params.args.where) {
            const existing = await internalGuardBypass.run(true, async () =>
              await delegate.findUnique({ where: params.args.where, select: { tenantId: true, isSystem: true } })
            );
            if (existing && (existing.isSystem === true || existing.tenantId !== activeTenantId)) {
              throw makeNotFoundError(model);
            }
          }
          if (action === 'update' && params.args.data) {
            enforceUpdateDataTenant(params.args.data, activeTenantId, ctx);
            if ('isSystem' in params.args.data) params.args.data.isSystem = false;
          }
          if (action === 'upsert') {
            if (params.args.create) {
              enforceCreateDataTenant(params.args.create, activeTenantId, ctx);
              params.args.create.isSystem = false;
            }
            if (params.args.update) {
              enforceUpdateDataTenant(params.args.update, activeTenantId, ctx);
              if ('isSystem' in params.args.update) params.args.update.isSystem = false;
            }
          }
          return next(params);
        }
        return next(params);
      }

      if (model === 'TenantMembership') {
        const isOwnUserLookup = Boolean(ctx.userId && params.args?.where?.userId === ctx.userId);
        if (
          action === 'findMany' ||
          action === 'findFirst' ||
          action === 'findFirstOrThrow' ||
          action === 'count' ||
          action === 'aggregate' ||
          action === 'groupBy'
        ) {
          params.args = params.args || {};
          if (!isOwnUserLookup) {
            params.args.where = { ...(params.args.where || {}), tenantId: activeTenantId };
          }
          return next(params);
        }

        if (action === 'findUnique' || action === 'findUniqueOrThrow') {
          params.args = params.args || {};
          const origSelect = params.args.select;
          let injectedTenantId = false;
          let injectedUserId = false;
          if (origSelect) {
            params.args.select = { ...origSelect };
            if (!origSelect.tenantId) {
              params.args.select.tenantId = true;
              injectedTenantId = true;
            }
            if (!origSelect.userId) {
              params.args.select.userId = true;
              injectedUserId = true;
            }
          }
          const result = await next(params);
          if (result && typeof result === 'object') {
            const allowed =
              (result as any).tenantId === activeTenantId ||
              (ctx.userId && (result as any).userId === ctx.userId);
            if (!allowed) {
              if (action === 'findUniqueOrThrow') throw makeNotFoundError(model);
              return null;
            }
            if (injectedTenantId) delete (result as any).tenantId;
            if (injectedUserId) delete (result as any).userId;
          }
          return result;
        }

        // Semua mutasi TenantMembership terkunci ketat ke activeTenantId
        if (action === 'updateMany' || action === 'deleteMany') {
          params.args = params.args || {};
          params.args.where = { ...(params.args.where || {}), tenantId: activeTenantId };
          if (action === 'updateMany' && params.args.data) {
            enforceUpdateDataTenant(params.args.data, activeTenantId, ctx);
          }
          return next(params);
        }
        if (action === 'create') {
          params.args = params.args || {};
          if (params.args.data) enforceCreateDataTenant(params.args.data, activeTenantId, ctx);
          return next(params);
        }
        if (action === 'createMany' || action === 'createManyAndReturn') {
          params.args = params.args || {};
          if (Array.isArray(params.args.data)) {
            params.args.data = params.args.data.map((item: any) => ({ ...item, tenantId: activeTenantId }));
          } else if (params.args.data && typeof params.args.data === 'object') {
            params.args.data = { ...params.args.data, tenantId: activeTenantId };
          }
          return next(params);
        }
        if (action === 'update' || action === 'delete' || action === 'upsert') {
          params.args = params.args || {};
          if (delegate && params.args.where) {
            const existing = await internalGuardBypass.run(true, async () =>
              await delegate.findUnique({ where: params.args.where, select: { tenantId: true } })
            );
            if (existing && existing.tenantId !== activeTenantId) {
              throw makeNotFoundError(model);
            }
          }
          if (action === 'update' && params.args.data) {
            enforceUpdateDataTenant(params.args.data, activeTenantId, ctx);
          }
          if (action === 'upsert') {
            if (params.args.create) enforceCreateDataTenant(params.args.create, activeTenantId, ctx);
            if (params.args.update) enforceUpdateDataTenant(params.args.update, activeTenantId, ctx);
          }
          return next(params);
        }
        return next(params);
      }

      if (model === 'User') {
        if (
          action === 'findMany' ||
          action === 'findFirst' ||
          action === 'findFirstOrThrow' ||
          action === 'count' ||
          action === 'aggregate' ||
          action === 'groupBy'
        ) {
          params.args = params.args || {};
          params.args.where = combineWhereAnd(params.args.where, {
            OR: [
              { tenantId: activeTenantId },
              { memberships: { some: { tenantId: activeTenantId } } }
            ]
          });
          return next(params);
        }

        if (action === 'findUnique' || action === 'findUniqueOrThrow') {
          params.args = params.args || {};
          const origSelect = params.args.select;
          let injectedId = false;
          let injectedTenantId = false;
          if (origSelect) {
            params.args.select = { ...origSelect };
            if (!origSelect.id) {
              params.args.select.id = true;
              injectedId = true;
            }
            if (!origSelect.tenantId) {
              params.args.select.tenantId = true;
              injectedTenantId = true;
            }
          }
          const result = await next(params);
          if (result && typeof result === 'object') {
            let allowed =
              (ctx.userId && (result as any).id === ctx.userId) ||
              (result as any).tenantId === activeTenantId;
            if (!allowed && (result as any).id) {
              const memberCheck = await internalGuardBypass.run(true, async () =>
                await client.tenantMembership.findUnique({
                  where: { userId_tenantId: { userId: Number((result as any).id), tenantId: activeTenantId } },
                  select: { id: true }
                })
              );
              allowed = Boolean(memberCheck);
            }
            if (!allowed) {
              if (action === 'findUniqueOrThrow') throw makeNotFoundError(model);
              return null;
            }
            if (injectedId) delete (result as any).id;
            if (injectedTenantId) delete (result as any).tenantId;
          }
          return result;
        }

        if (action === 'create') {
          params.args = params.args || {};
          if (params.args.data) enforceCreateDataTenant(params.args.data, activeTenantId, ctx);
          return next(params);
        }
        if (action === 'createMany' || action === 'createManyAndReturn') {
          params.args = params.args || {};
          if (Array.isArray(params.args.data)) {
            params.args.data = params.args.data.map((item: any) => ({ ...item, tenantId: activeTenantId }));
          } else if (params.args.data && typeof params.args.data === 'object') {
            params.args.data = { ...params.args.data, tenantId: activeTenantId };
          }
          return next(params);
        }
        if (action === 'updateMany' || action === 'deleteMany') {
          params.args = params.args || {};
          params.args.where = { ...(params.args.where || {}), tenantId: activeTenantId };
          if (action === 'updateMany' && params.args.data) {
            enforceUpdateDataTenant(params.args.data, activeTenantId, ctx);
          }
          return next(params);
        }
        if (action === 'update' || action === 'delete' || action === 'upsert') {
          params.args = params.args || {};
          if (delegate && params.args.where) {
            const existing = await internalGuardBypass.run(true, async () =>
              await delegate.findUnique({ where: params.args.where, select: { id: true, tenantId: true } })
            );
            if (existing) {
              let allowed =
                (ctx.userId && existing.id === ctx.userId) ||
                existing.tenantId === activeTenantId;
              if (!allowed) {
                const memberCheck = await internalGuardBypass.run(true, async () =>
                  await client.tenantMembership.findUnique({
                    where: { userId_tenantId: { userId: existing.id, tenantId: activeTenantId } },
                    select: { id: true }
                  })
                );
                allowed = Boolean(memberCheck);
              }
              if (!allowed) {
                throw makeNotFoundError(model);
              }
            }
          }
          if (action === 'update' && params.args.data) {
            enforceUpdateDataTenant(params.args.data, activeTenantId, ctx);
          }
          if (action === 'upsert') {
            if (params.args.create) enforceCreateDataTenant(params.args.create, activeTenantId, ctx);
            if (params.args.update) enforceUpdateDataTenant(params.args.update, activeTenantId, ctx);
          }
          return next(params);
        }
        return next(params);
      }
    }

    // ─── B. STRICT TENANT-SCOPED MODELS (64 models) ──────────────────────────
    // 1. Read / Aggregate / Batch Update / Batch Delete:
    //    Unconditionally override where.tenantId (menutup bypass filter-object { in / not / null })
    if (
      action === 'findMany' ||
      action === 'findFirst' ||
      action === 'findFirstOrThrow' ||
      action === 'count' ||
      action === 'aggregate' ||
      action === 'groupBy' ||
      action === 'updateMany' ||
      action === 'deleteMany'
    ) {
      params.args = params.args || {};
      params.args.where = {
        ...(params.args.where || {}),
        tenantId: activeTenantId
      };
      if (action === 'updateMany' && params.args.data) {
        enforceUpdateDataTenant(params.args.data, activeTenantId, ctx);
      }
      return next(params);
    }

    // 2. findUnique / findUniqueOrThrow:
    //    Inject select.tenantId bila caller memakai custom select tanpa tenantId
    if (action === 'findUnique' || action === 'findUniqueOrThrow') {
      params.args = params.args || {};
      const origSelect = params.args.select;
      let injectedTenantId = false;
      if (origSelect && !origSelect.tenantId) {
        params.args.select = { ...origSelect, tenantId: true };
        injectedTenantId = true;
      }

      const result = await next(params);
      if (result && typeof result === 'object' && 'tenantId' in result) {
        if ((result as any).tenantId !== activeTenantId) {
          if (action === 'findUniqueOrThrow') {
            throw makeNotFoundError(model);
          }
          return null;
        }
        if (injectedTenantId) {
          delete (result as any).tenantId;
        }
      }
      return result;
    }

    // 3. create: paksa tenantId & validasi relasi nested data.tenant
    if (action === 'create') {
      params.args = params.args || {};
      if (params.args.data && typeof params.args.data === 'object') {
        enforceCreateDataTenant(params.args.data, activeTenantId, ctx);
      }
      return next(params);
    }

    // 4. createMany & createManyAndReturn: paksa tenantId pada setiap item
    if (action === 'createMany' || action === 'createManyAndReturn') {
      params.args = params.args || {};
      if (Array.isArray(params.args.data)) {
        params.args.data = params.args.data.map((item: any) => ({
          ...item,
          tenantId: activeTenantId
        }));
      } else if (params.args.data && typeof params.args.data === 'object') {
        params.args.data = {
          ...params.args.data,
          tenantId: activeTenantId
        };
      }
      return next(params);
    }

    // 5. Single-record update, delete, upsert: verifikasi kepemilikan sebelum mutasi
    //    (await harus dijalankan di dalam internalGuardBypass.run karena PrismaPromise bersifat lazy!)
    if (action === 'update' || action === 'delete' || action === 'upsert') {
      params.args = params.args || {};
      if (delegate && params.args.where) {
        const existing = await internalGuardBypass.run(true, async () =>
          await delegate.findUnique({ where: params.args.where, select: { tenantId: true } })
        );
        if (existing && existing.tenantId !== activeTenantId) {
          throw makeNotFoundError(model);
        }
      }
      if (action === 'update' && params.args.data) {
        enforceUpdateDataTenant(params.args.data, activeTenantId, ctx);
      }
      if (action === 'upsert') {
        if (params.args.create) enforceCreateDataTenant(params.args.create, activeTenantId, ctx);
        if (params.args.update) enforceUpdateDataTenant(params.args.update, activeTenantId, ctx);
      }
      return next(params);
    }

    return next(params);
  });

  // Aktifkan eksekusi PostgreSQL RLS nyata (SET LOCAL ROLE codepos_app + parameterized set_config)
  // secara otomatis pada setiap interactive $transaction dalam sesi tenant terautentikasi!
  if (!isStandalone && !(client as any).__rlsTxWrapped) {
    (client as any).__rlsTxWrapped = true;
    const rawTransaction = client.$transaction.bind(client) as any;
    (client as any).$transaction = function wrappedTransaction(arg: any, options?: any) {
      if (typeof arg === 'function') {
        const ctx = TenantContext.get();
        if (ctx?.isAuthenticated && ctx?.tenantId && !ctx?.isPlatformAdmin) {
          const activeTenantId = ctx.tenantId;
          return rawTransaction(async (tx: any) => {
            await tx.$executeRaw`SET LOCAL ROLE codepos_app`;
            await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${activeTenantId}, true)`;
            return arg(tx);
          }, options);
        }
      }
      return rawTransaction(arg, options);
    };
  }

  return client;
}

// Singleton instance across module reloads and executions
declare global {
  // eslint-disable-next-line no-var
  var prismaGlobal: PgPrismaClient | undefined;
}

function createPrismaInstance(): PgPrismaClient {
  if (isStandalone) {
    try {
      const candidates = [
        './generated/sqlite-client',
        '../src/generated/sqlite-client',
        '../../src/generated/sqlite-client',
        '../generated/sqlite-client'
      ];
      let SQLitePrismaClient: any = null;
      for (const c of candidates) {
        try {
          const mod = require(c);
          SQLitePrismaClient = mod.PrismaClient;
          if (SQLitePrismaClient) break;
        } catch { /* continue */ }
      }

      if (SQLitePrismaClient) {
        console.log('[DB Engine] Menggunakan Prisma SQLite Client Lokal.');
        return new SQLitePrismaClient({
          log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error']
        }) as unknown as PgPrismaClient;
      }
    } catch (e: any) {
      console.warn('[DB Engine] Fallback ke standard Prisma Client:', e.message);
    }
  }

  const client = new PgPrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error']
  });
  return attachTenantIsolationGuard(client);
}

export const prisma: PgPrismaClient = attachTenantIsolationGuard(global.prismaGlobal || createPrismaInstance());

if (process.env.NODE_ENV !== 'production') {
  global.prismaGlobal = prisma;
}

export default prisma;
