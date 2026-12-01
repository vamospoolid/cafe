import prisma from '../db';


export interface QuotaCheckResult {
  allowed: boolean;
  current: number;
  max: number;
  resource: string;
  message?: string;
}

export const BENGKEL_UNLIMITED_SKU = 999999;

/**
 * Resolusi batas maksimal SKU/Produk sadar-vertikal:
 * - BENGKEL: Starter = 500 SKU, Growth = 2.000 SKU, Business & Enterprise = Unlimited (999999)
 * - Vertikal lain (CAFE, dll): mengikuti batas plan di database (min 50) tanpa mengubah perilaku eksisting.
 */
export function resolveEffectiveMaxProducts(
  planCode: string | null | undefined,
  planMaxProducts: number | null | undefined,
  businessType: string | null | undefined
): number {
  const code = String(planCode || 'STARTER').toUpperCase();
  const vertical = String(businessType || 'CAFE').toUpperCase();
  const baseMax = planMaxProducts ?? 100;

  if (vertical === 'BENGKEL') {
    if (code === 'ENTERPRISE' || code === 'BUSINESS') {
      return Math.max(BENGKEL_UNLIMITED_SKU, baseMax);
    }
    if (code === 'GROWTH') {
      return Math.max(2000, baseMax);
    }
    return Math.max(500, baseMax);
  }

  return Math.max(50, baseMax);
}

export class QuotaService {
  private static instance: QuotaService;

  public static getInstance(): QuotaService {
    if (!QuotaService.instance) {
      QuotaService.instance = new QuotaService();
    }
    return QuotaService.instance;
  }

  /**
   * Mengambil pemakaian dan limit seluruh sumber daya untuk tenant
   */
  public async getUsageAndLimits(tenantId: string) {
    const [tenant, usedOutlets, usedUsers, usedProducts] = await Promise.all([
      prisma.tenant.findUnique({
        where: { id: tenantId },
        include: { plan: true }
      }),
      prisma.outlet.count({ where: { tenantId, status: 'ACTIVE' } }),
      prisma.tenantMembership.count({ where: { tenantId, status: 'ACTIVE' } }),
      prisma.product.count({ where: { tenantId, deletedAt: null } })
    ]);

    if (!tenant) throw new Error(`Tenant '${tenantId}' tidak ditemukan`);

    const maxOutlets = tenant.plan?.maxOutlets ?? 1;
    const maxUsers = Math.max(5, tenant.plan?.maxUsers ?? 5);
    const maxProducts = resolveEffectiveMaxProducts(
      tenant.plan?.code,
      tenant.plan?.maxProducts,
      tenant.businessType
    );

    return {
      tenantId: tenant.id,
      tenantName: tenant.name,
      businessType: tenant.businessType || 'CAFE',
      planCode: tenant.plan?.code || 'STARTER',
      planName: tenant.plan?.name || 'Paket Starter',
      quotas: {
        outlets: {
          used: usedOutlets,
          max: maxOutlets,
          remaining: Math.max(0, maxOutlets - usedOutlets),
          isExceeded: usedOutlets >= maxOutlets
        },
        users: {
          used: usedUsers,
          max: maxUsers,
          remaining: Math.max(0, maxUsers - usedUsers),
          isExceeded: usedUsers >= maxUsers
        },
        products: {
          used: usedProducts,
          max: maxProducts,
          remaining: Math.max(0, maxProducts - usedProducts),
          isExceeded: usedProducts >= maxProducts
        }
      }
    };
  }

  /**
   * Validasi kuota penambahan Cabang / Outlet
   */
  public async canCreateOutlet(tenantId: string): Promise<QuotaCheckResult> {
    const data = await this.getUsageAndLimits(tenantId);
    const { used, max, isExceeded } = data.quotas.outlets;
    return {
      allowed: !isExceeded,
      current: used,
      max,
      resource: 'outlet',
      message: isExceeded ? `Batas maksimal cabang (${max} outlet) telah tercapai.` : undefined
    };
  }

  /**
   * Validasi kuota penambahan Akun Staff / Karyawan
   */
  public async canCreateUser(tenantId: string): Promise<QuotaCheckResult> {
    const data = await this.getUsageAndLimits(tenantId);
    const { used, max, isExceeded } = data.quotas.users;
    return {
      allowed: !isExceeded,
      current: used,
      max,
      resource: 'user',
      message: isExceeded ? `Batas maksimal staff (${max} akun) telah tercapai.` : undefined
    };
  }

  /**
   * Validasi kuota penambahan Menu / Produk
   */
  public async canCreateProduct(tenantId: string): Promise<QuotaCheckResult> {
    const data = await this.getUsageAndLimits(tenantId);
    const { used, max, isExceeded } = data.quotas.products;
    const isBengkel = String((data as any).businessType || '').toUpperCase() === 'BENGKEL';
    return {
      allowed: !isExceeded,
      current: used,
      max,
      resource: 'product',
      message: isExceeded
        ? (isBengkel
          ? `Batas maksimal katalog sparepart (${max.toLocaleString('id-ID')} SKU) telah tercapai. Upgrade paket untuk kapasitas lebih besar.`
          : `Batas maksimal menu (${max} produk) telah tercapai.`)
        : undefined
    };
  }

  /**
   * Mencatat mutasi pemakaian sumber daya ke UsageRecord
   */
  public async trackUsage(tenantId: string, metric: string, currentValue: number, limitValue: number) {
    const period = new Date().toISOString().slice(0, 7); // "YYYY-MM"
    return prisma.usageRecord.upsert({
      where: {
        tenantId_metric_period: {
          tenantId,
          metric,
          period
        }
      },
      update: {
        currentValue,
        limitValue
      },
      create: {
        tenantId,
        metric,
        period,
        currentValue,
        limitValue
      }
    });
  }
}

export const quotaService = QuotaService.getInstance();
