import prisma from '../db';
import { getDefaultPermissionsForRole } from '../middlewares/authMiddleware';

export type BengkelPriceTier = 'UMUM' | 'MITRA' | 'GROSIR';

export interface BengkelConfig {
  enableCommission: boolean;
  requireMechanicOnService: boolean;
  commissionBase: 'SERVICE_ONLY' | 'SERVICE_AND_PARTS';
}

export const DEFAULT_BENGKEL_CONFIG: BengkelConfig = {
  enableCommission: true,
  requireMechanicOnService: false,
  commissionBase: 'SERVICE_ONLY'
};

export function normalizePriceTier(raw?: any): BengkelPriceTier {
  const upper = String(raw || 'UMUM').trim().toUpperCase();
  if (upper === 'GROSIR' || upper === 'MITRA') return upper;
  return 'UMUM';
}

export function resolveBengkelProductPrice(
  product: {
    sellPrice: number;
    sellPriceRetail?: number | null;
    sellPriceMitra?: number | null;
    sellPriceGrosir?: number | null;
    minQtyGrosir?: number | null;
  },
  priceTier: BengkelPriceTier,
  qty: number
): number {
  const retail = product.sellPriceRetail != null && product.sellPriceRetail > 0
    ? Number(product.sellPriceRetail)
    : Number(product.sellPrice || 0);
  if (
    (priceTier === 'GROSIR' || (product.minQtyGrosir && product.minQtyGrosir > 0 && qty >= product.minQtyGrosir)) &&
    product.sellPriceGrosir != null &&
    product.sellPriceGrosir > 0
  ) {
    return Number(product.sellPriceGrosir);
  }
  if (priceTier === 'MITRA' && product.sellPriceMitra != null && product.sellPriceMitra > 0) {
    return Number(product.sellPriceMitra);
  }
  return Math.max(0, retail);
}

export function resolveBengkelServicePrice(
  serviceType: {
    priceRetail: number;
    priceMitra?: number | null;
    priceGrosir?: number | null;
  },
  priceTier: BengkelPriceTier
): number {
  if (priceTier === 'GROSIR' && serviceType.priceGrosir != null && serviceType.priceGrosir > 0) {
    return Number(serviceType.priceGrosir);
  }
  if (priceTier === 'MITRA' && serviceType.priceMitra != null && serviceType.priceMitra > 0) {
    return Number(serviceType.priceMitra);
  }
  return Math.max(0, Number(serviceType.priceRetail || 0));
}

export function userHasAnyPermission(userOrReq: any, keys: string[]): boolean {
  const user = userOrReq?.user ?? userOrReq;
  if (!user) return false;
  const roleUpper = String(user.role || '').trim().toUpperCase();
  if (user.isPlatformAdmin || roleUpper === 'SUPERADMIN' || roleUpper === 'OWNER' || roleUpper === 'ADMIN') {
    return true;
  }
  const perms: string[] = Array.isArray(user.permissions) && user.permissions.length > 0
    ? user.permissions
    : getDefaultPermissionsForRole(user.role);
  if (perms.includes('*')) return true;
  return keys.some((k) => perms.includes(k));
}

export function isBengkelSupervisor(userOrReq: any): boolean {
  const user = userOrReq?.user ?? userOrReq;
  if (!user) return false;
  const r = String(user.role || '').trim().toUpperCase();
  return Boolean(user.isPlatformAdmin || r === 'SUPERADMIN' || r === 'OWNER' || r === 'ADMIN' || r === 'MANAGER' || r === 'MANAJER');
}

export async function getBengkelTenantConfig(tenantId: string, tx: any = prisma): Promise<BengkelConfig> {
  try {
    const tenant = await tx.tenant.findUnique({
      where: { id: tenantId },
      select: { notes: true }
    });
    if (tenant?.notes) {
      const parsed = JSON.parse(tenant.notes);
      const bc = parsed && typeof parsed === 'object' ? (parsed.bengkel || parsed.bengkelConfig) : null;
      if (bc && typeof bc === 'object') {
        return {
          enableCommission: bc.enableCommission !== undefined ? Boolean(bc.enableCommission) : true,
          requireMechanicOnService: Boolean(bc.requireMechanicOnService),
          commissionBase: bc.commissionBase === 'SERVICE_AND_PARTS' ? 'SERVICE_AND_PARTS' : 'SERVICE_ONLY'
        };
      }
    }
  } catch {
    // Plain text notes or parse error — fall back safely to default config
  }
  return { ...DEFAULT_BENGKEL_CONFIG };
}

/**
 * Menghitung & mengkredit (atau rollback saat sign = -1) komisi mekanik dari satu SPK.
 * - Menghormati BengkelConfig.enableCommission & commissionBase
 * - Memperhitungkan diskon SPK secara proporsional (diskon 100% -> komisi Rp 0)
 * - Mendukung tipe PERCENT (0..1) maupun FLAT (rupiah per qty jasa) secara aman
 */
export async function applyWorkOrderCommissions(
  tx: any,
  tenantId: string,
  workOrder: {
    totalServices: number;
    totalParts: number;
    discount: number;
    services: Array<{ mechanicId: number | null; subtotal: number; qty: number }>;
  },
  sign: 1 | -1 = 1
): Promise<number> {
  const cfg = await getBengkelTenantConfig(tenantId, tx);
  if (!cfg.enableCommission) return 0;

  const grossSubtotal = Math.max(0, Number(workOrder.totalServices || 0) + Number(workOrder.totalParts || 0));
  const discount = Math.max(0, Math.min(grossSubtotal, Number(workOrder.discount || 0)));
  // Proporsi pendapatan bersih setelah diskon (0 jika didiskon 100%)
  const netRatio = grossSubtotal > 0 ? Math.max(0, (grossSubtotal - discount) / grossSubtotal) : 0;
  if (netRatio <= 0) return 0;

  const servicesWithMech = (workOrder.services || []).filter((s) => s.mechanicId);
  if (servicesWithMech.length === 0) return 0;

  const totalMechServiceSubtotal = servicesWithMech.reduce((acc, s) => acc + Math.max(0, Number(s.subtotal || 0)), 0);
  const netPartsTotal = Math.max(0, Number(workOrder.totalParts || 0)) * netRatio;

  let totalCommissionApplied = 0;

  for (const s of servicesWithMech) {
    if (!s.mechanicId) continue;
    const profile = await tx.mechanicProfile.findUnique({
      where: { tenantId_userId: { tenantId, userId: s.mechanicId } }
    });
    if (!profile || profile.commissionType === 'NONE' || Number(profile.commissionRate || 0) <= 0) continue;

    const netServiceAmt = Math.max(0, Number(s.subtotal || 0)) * netRatio;
    let commission = 0;

    if (profile.commissionType === 'FLAT') {
      const qty = Math.max(1, Number(s.qty || 1));
      commission = Math.round(Number(profile.commissionRate) * qty * netRatio);
    } else {
      // PERCENT (0..1)
      let baseAmt = netServiceAmt;
      if (cfg.commissionBase === 'SERVICE_AND_PARTS' && totalMechServiceSubtotal > 0 && netPartsTotal > 0) {
        const share = Math.max(0, Number(s.subtotal || 0)) / totalMechServiceSubtotal;
        baseAmt += netPartsTotal * share;
      }
      const safeRate = Math.max(0, Math.min(1, Number(profile.commissionRate)));
      commission = Math.round(baseAmt * safeRate);
    }

    if (commission <= 0) continue;
    totalCommissionApplied += commission;

    if (sign === 1) {
      await tx.mechanicProfile.update({
        where: { id: profile.id },
        data: { pendingCommission: { increment: commission } }
      });
    } else {
      const nextPending = Math.max(0, Number(profile.pendingCommission || 0) - commission);
      await tx.mechanicProfile.update({
        where: { id: profile.id },
        data: { pendingCommission: nextPending }
      });
    }
  }

  return totalCommissionApplied;
}
