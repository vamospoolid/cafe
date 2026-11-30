import { generateTrackingCode } from '../utils/tracking';
import { Router, Request, Response } from 'express';
import { authenticateToken, requirePermission } from '../middlewares/authMiddleware';
import { io, emitToTenant } from '../index';
import { PrinterService } from '../services/PrinterService';
import { AuditLogger } from '../services/AuditLogger';
import { whatsAppTriggerService } from '../services/WhatsAppTriggerService';
import prisma from '../db';

const router = Router();

import { getLocalDateRange, getCustomDateRange, getLocalOrderDatePrefix, getTodayDateStr } from '../utils/dateHelper';
import { calculateOrderTotals } from '../utils/orderPricing';
import { verifyTableQrToken, signReceiptToken } from '../utils/publicTokens';

function createHttpError(statusCode: number, message: string, code?: string): Error {
  const err: any = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function hasOrderPermission(user: any, permKey: string): boolean {
  if (!user) return false;
  const roleUpper = String(user.role || '').toUpperCase();
  if (user.isPlatformAdmin || roleUpper === 'SUPERADMIN' || roleUpper === 'OWNER' || roleUpper === 'ADMIN' || roleUpper === 'MANAGER') {
    return true;
  }
  return Array.isArray(user.permissions) && user.permissions.includes(permKey);
}

async function validateAndApplyVoucherInTx(
  tx: any,
  tenantId: string | null,
  voucherId: number,
  subtotal: number,
  skipIncrement: boolean = false
): Promise<{ voucher: any; voucherDiscount: number }> {
  const v = await tx.voucher.findFirst({
    where: tenantId ? { id: voucherId, tenantId } : { id: voucherId }
  });
  if (!v) {
    throw createHttpError(404, 'Voucher tidak ditemukan atau bukan milik tenant ini.', 'VOUCHER_NOT_FOUND');
  }

  const now = new Date();
  if (!skipIncrement) {
    if (v.status !== 'Aktif') {
      throw createHttpError(400, `Voucher "${v.code}" sudah tidak aktif.`, 'VOUCHER_INACTIVE');
    }
    if (v.validFrom && new Date(v.validFrom) > now) {
      throw createHttpError(400, `Voucher "${v.code}" belum berlaku.`, 'VOUCHER_NOT_STARTED');
    }
    if (v.validUntil && new Date(v.validUntil) < now) {
      throw createHttpError(400, `Voucher "${v.code}" sudah kedaluwarsa.`, 'VOUCHER_EXPIRED');
    }
    if (v.maxUsage && v.maxUsage > 0 && v.usedCount >= v.maxUsage) {
      throw createHttpError(400, `Kuota penggunaan voucher "${v.code}" telah habis.`, 'VOUCHER_QUOTA_EXCEEDED');
    }
  }

  if (subtotal < (Number(v.minSpend) || 0)) {
    throw createHttpError(
      400,
      `Minimal belanja untuk voucher "${v.code}" adalah Rp ${(Number(v.minSpend) || 0).toLocaleString('id-ID')}.`,
      'VOUCHER_MIN_SPEND'
    );
  }

  let voucherDiscount = 0;
  if (v.type === 'PERCENT') {
    voucherDiscount = (subtotal * Number(v.amount || 0)) / 100;
    if (v.maxDiscount && Number(v.maxDiscount) > 0) {
      voucherDiscount = Math.min(voucherDiscount, Number(v.maxDiscount));
    }
  } else {
    voucherDiscount = Math.min(Number(v.amount || 0), subtotal);
  }
  voucherDiscount = Math.round(Math.max(0, Math.min(voucherDiscount, subtotal)));

  if (!skipIncrement) {
    const vUpdateWhere: any = {
      id: v.id,
      status: 'Aktif',
      OR: [
        { maxUsage: null },
        { maxUsage: 0 },
        { usedCount: { lt: v.maxUsage || 9999999 } }
      ]
    };
    if (tenantId) vUpdateWhere.tenantId = tenantId;
    const vUpdate = await tx.voucher.updateMany({
      where: vUpdateWhere,
      data: { usedCount: { increment: 1 } }
    });
    if (vUpdate.count === 0) {
      throw createHttpError(400, `Kuota penggunaan voucher "${v.code}" telah habis atau sedang digunakan secara bersamaan.`, 'VOUCHER_QUOTA_EXCEEDED');
    }
  }

  return { voucher: v, voucherDiscount };
}

// Helper: Enrich order with joined tables details for printing and display
export const enrichOrderWithJoinedTables = async (order: any, txPrisma: any = prisma) => {
  if (!order || !order.joinedTableIds) return order;
  try {
    const ids = typeof order.joinedTableIds === 'string' ? JSON.parse(order.joinedTableIds) : order.joinedTableIds;
    if (Array.isArray(ids) && ids.length > 0) {
      const joined = await txPrisma.table.findMany({
        where: { id: { in: ids.map(Number) } },
        select: { id: true, tableNo: true, name: true, capacity: true }
      });
      order.joinedTables = joined;
      order.joinedTableNumbers = joined.map((t: any) => t.tableNo);
    }
  } catch (e) { }
  return order;
};

// Helper: Process loyalty points earning
const processLoyaltyEarnings = async (tx: any, customerId: number, orderTotal: number, orderNumber: string, tenantId?: string) => {
  // Fail-Closed: tanpa tenantId, tolak query agar tidak ada cross-tenant loyalty manipulation
  if (!tenantId) {
    console.warn('[Loyalty] processLoyaltyEarnings dipanggil tanpa tenantId â€” dilewati untuk keamanan isolasi.');
    return;
  }

  const settings = await tx.settings.findFirst({ where: { tenantId } });
  const loyaltyEnabled = settings ? settings.loyaltyEnabled : true;
  if (!loyaltyEnabled) return;

  const earnPerAmount = settings ? settings.loyaltyEarnPerAmount : 10000;
  const silverThreshold = settings ? settings.loyaltySilverThreshold : 1000000;
  const goldThreshold = settings ? settings.loyaltyGoldThreshold : 3000000;
  const silverMultiplier = settings ? settings.loyaltySilverMultiplier : 1.2;
  const goldMultiplier = settings ? settings.loyaltyGoldMultiplier : 1.5;

  // Fail-Closed: customer dicari dengan tenantId â€” tidak ada fallback global
  const customer = await tx.customer.findFirst({
    where: { id: customerId, tenantId }
  });
  if (!customer) return;

  let multiplier = 1.0;
  if (customer.tier === 'Silver') multiplier = silverMultiplier;
  else if (customer.tier === 'Gold') multiplier = goldMultiplier;

  const pointsEarned = Math.floor((orderTotal / earnPerAmount) * multiplier);

  if (pointsEarned > 0) {
    const newPoints = customer.points + pointsEarned;
    const newTotalSpent = customer.totalSpent + orderTotal;

    // Recalculate tier
    let newTier = 'Bronze';
    if (newTotalSpent >= goldThreshold) {
      newTier = 'Gold';
    } else if (newTotalSpent >= silverThreshold) {
      newTier = 'Silver';
    }

    await tx.customer.update({
      where: { id: customerId },
      data: {
        points: newPoints,
        totalSpent: newTotalSpent,
        tier: newTier
      }
    });

    await tx.pointLog.create({
      data: {
        customerId,
        points: pointsEarned,
        type: 'Earn',
        description: `Belanja Order #${orderNumber} (Tier: ${customer.tier}, Multiplier: ${multiplier}x)`
      }
    });
  }
};

// Helper: Process loyalty points redemption
const processLoyaltyRedemption = async (tx: any, customerId: number, pointsToRedeem: number, orderNumber: string, tenantId?: string) => {
  // Fail-Closed: tanpa tenantId, tolak agar tidak ada cross-tenant redemption
  if (!tenantId) {
    console.warn('[Loyalty] processLoyaltyRedemption dipanggil tanpa tenantId â€” dilewati untuk keamanan isolasi.');
    return;
  }

  const settings = await tx.settings.findFirst({ where: { tenantId } });
  const loyaltyEnabled = settings ? settings.loyaltyEnabled : true;
  if (!loyaltyEnabled) return;

  // Fail-Closed: customer dicari dengan tenantId â€” tidak ada fallback global
  const customer = await tx.customer.findFirst({
    where: { id: customerId, tenantId }
  });
  if (!customer) return;

  const pointsUsed = Math.min(customer.points, pointsToRedeem);
  if (pointsUsed > 0) {
    await tx.customer.update({
      where: { id: customerId },
      data: {
        points: { decrement: pointsUsed }
      }
    });

    await tx.pointLog.create({
      data: {
        customerId,
        points: -pointsUsed,
        type: 'Redeem',
        description: `Penukaran poin untuk diskon Order #${orderNumber}`
      }
    });
  }
};

/**
 * Helper: Kurangi stok bahan baku untuk modifier / topping berbayar (BOM Addon).
 * FASE 1: Pemotongan stok WAJIB berdasarkan relasi ID eksplisit (DrinkModifier.id atau ingredientId milik tenant).
 * Tidak ada lagi fuzzy string matching (`contains: "Biji Kopi"`, dll).
 */
const deductModifierIngredients = async (
  tx: any,
  item: any,
  tenantId: string | null | undefined,
  outletId: string | null | undefined,
  orderNumber: string,
  sourceLabel: string
) => {
  if (!item.selectedAddons || !Array.isArray(item.selectedAddons) || item.selectedAddons.length === 0) {
    return;
  }

  if (!tenantId) {
    return;
  }

  const qtyMultiplier = Math.max(1, Number(item.qty) || 1);

  for (const addon of item.selectedAddons) {
    let resolvedIngredientId: number | null = null;
    let qtyPerAddon = 0;
    let modifierLabel = addon.name || 'Modifier';

    // SECURITY: Hanya terima DrinkModifier ID valid milik tenant di database (tolak injeksi addon.ingredientId mentah dari client)
    const rawModifierId = addon.modifierId ?? addon.id;
    const numModifierId = Number(rawModifierId);
    if (rawModifierId !== undefined && rawModifierId !== null && !isNaN(numModifierId) && numModifierId > 0) {
      const dbModifier = await tx.drinkModifier.findFirst({
        where: { id: numModifierId, tenantId, isActive: true }
      });
      if (dbModifier && dbModifier.ingredientId) {
        resolvedIngredientId = dbModifier.ingredientId;
        qtyPerAddon = Number(dbModifier.qtyUsed) || 0;
        modifierLabel = dbModifier.name || modifierLabel;
      }
    }

    if (!resolvedIngredientId) {
      continue;
    }

    const totalDeduct = (qtyPerAddon > 0 ? qtyPerAddon : 1) * qtyMultiplier;

    const matchedIng = await tx.ingredient.findFirst({
      where: {
        id: resolvedIngredientId,
        deletedAt: null,
        tenantId
      }
    });

    if (!matchedIng) {
      throw new Error(`Bahan baku untuk modifier "${modifierLabel}" tidak ditemukan atau bukan milik tenant ini.`);
    }

    const updateResult = await tx.ingredient.updateMany({
      where: {
        id: matchedIng.id,
        tenantId,
        stock: { gte: totalDeduct }
      },
      data: {
        stock: { decrement: totalDeduct }
      }
    });

    if (updateResult.count === 0) {
      throw new Error(`Stok bahan baku modifier "${matchedIng.name}" tidak mencukupi atau telah berubah (tersisa: ${matchedIng.stock}, dibutuhkan: ${totalDeduct})`);
    }

    await tx.ingredientLog.create({
      data: {
        tenantId: tenantId || null,
        outletId: outletId || null,
        ingredientId: matchedIng.id,
        change: -totalDeduct,
        type: 'Produksi',
        description: `Order ${orderNumber} (${sourceLabel} Modifier: ${modifierLabel})`,
        referenceId: orderNumber
      }
    });
  }
};

// Fungsi untuk generate nomor order (Contoh: ORD-VAM-20231025-001)
// WAJIB mengandung kode tenant agar tidak collision antar kafe (race condition)
export const generateOrderNumber = async (tenantId?: string | null, tzOffset?: number | string) => {
  const dateString = getLocalOrderDatePrefix(typeof tzOffset === 'number' ? tzOffset : -420);

  // Ambil kode tenant 3 huruf sebagai prefix unik per kafe
  let tenantCode = 'ORD';
  if (tenantId) {
    try {
      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { slug: true, name: true } });
      const rawCode = tenant?.slug || tenant?.name || tenantId;
      tenantCode = rawCode.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || 'ORD';
    } catch (_) { }
  }
  const prefix = `ORD-${tenantCode}-${dateString}`;

  // Query hanya order milik tenant ini hari ini untuk sequence yang benar
  const lastOrder = await prisma.order.findFirst({
    where: tenantId
      ? { orderNumber: { startsWith: prefix }, tenantId }
      : { orderNumber: { startsWith: prefix } },
    orderBy: { id: 'desc' }
  });

  if (lastOrder) {
    const parts = lastOrder.orderNumber.split('-');
    const lastSequence = parseInt(parts[parts.length - 1]) || 0;
    const newSequence = (lastSequence + 1).toString().padStart(3, '0');
    return `${prefix}-${newSequence}`;
  }

  return `${prefix}-001`;
};

// GET all orders (Riwayat Transaksi)
router.get('/', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { status, date, startDate, endDate, active, tzOffset } = req.query;
    const tenantId = (req as any).user?.tenantId || (req.headers['x-tenant-id'] as string) || (req.query.tenantId as string) || null;

    // Fail-closed: platform admin saja yang boleh tanpa tenantId
    if (!tenantId && !(req as any).user?.isPlatformAdmin) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }

    // Filter conditions â€” hanya data milik tenant ini (tidak bocor ke tenantId: null)
    const whereCondition: any = {};
    if (tenantId) {
      whereCondition.tenantId = tenantId;

      // â”€â”€â”€ RENTAL VERTICAL HARMONIZATION â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      // Jika tenant adalah RENTAL (Penyewaan Baju Bodo & Busana Adat), otomatis
      // sinkronisasikan dan ambil dari RentalOrder agar riwayat transaksi tidak kosong.
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { businessType: true }
      });

      if (tenant?.businessType === 'RENTAL') {
        const rentalWhere: any = { tenantId };
        if (date) {
          const { startUtc, endUtc } = getLocalDateRange(date as string, tzOffset as string);
          rentalWhere.createdAt = { gte: startUtc, lte: endUtc };
        } else if (startDate && endDate) {
          const { startUtc, endUtc } = getCustomDateRange(startDate as string, endDate as string, tzOffset as string);
          rentalWhere.createdAt = { gte: startUtc, lte: endUtc };
        }
        if (status) {
          if (status === 'Void') rentalWhere.status = 'CANCELLED';
          else if (status === 'Paid') rentalWhere.paymentStatus = 'FULL_PAID';
          else if (status === 'Pending') rentalWhere.paymentStatus = { in: ['UNPAID', 'DP_PAID'] };
          else rentalWhere.status = status;
        }

        const rentalOrders = await prisma.rentalOrder.findMany({
          where: rentalWhere,
          include: {
            items: true,
            customer: true
          },
          orderBy: { createdAt: 'desc' }
        });

        const normalizedOrders = rentalOrders.map(ro => ({
          id: ro.id,
          orderNumber: ro.orderNumber,
          customerName: ro.customerName,
          customerPhone: ro.customerPhone,
          total: ro.totalAmount,
          subtotal: ro.rentalSubtotal,
          discount: ro.discount,
          paidAmount: ro.paidAmount,
          depositAmount: ro.depositAmount,
          status: ro.status === 'CANCELLED' ? 'Void' : (ro.paymentStatus === 'FULL_PAID' ? 'Paid' : 'Pending'),
          rentalStatus: ro.status,
          paymentStatus: ro.paymentStatus,
          paymentMethod: ro.paymentMethod || 'CASH',
          createdAt: ro.createdAt,
          eventDate: ro.eventDate,
          pickupDate: ro.pickupDate,
          returnDeadline: ro.returnDeadline,
          user: { name: 'Kasir Rental', username: 'rental' },
          items: ro.items.map(it => ({
            id: it.id,
            productId: it.attireCode,
            quantity: 1,
            price: it.price || 0,
            subtotal: it.price || 0,
            product: {
              name: `${it.attireName}${it.size ? ` (${it.size})` : ''}${it.rackHangerCode ? ` [${it.rackHangerCode}]` : ''}`,
              imageUrl: null
            }
          }))
        }));

        return res.json(normalizedOrders);
      }
    }

    if (active === 'true') {
      whereCondition.OR = [
        { status: 'Pending' },
        {
          status: 'Paid',
          kdsStatus: { in: ['Pending', 'Cooking', 'Ready'] }
        }
      ];
    } else if (status) {
      whereCondition.status = status;
    }

    if (date) {
      // Filter by specific local date (YYYY-MM-DD)
      const { startUtc, endUtc } = getLocalDateRange(date as string, tzOffset as string);
      whereCondition.createdAt = {
        gte: startUtc,
        lte: endUtc
      };
    } else if (startDate && endDate) {
      // Filter by custom local date range
      const { startUtc, endUtc } = getCustomDateRange(startDate as string, endDate as string, tzOffset as string);
      whereCondition.createdAt = {
        gte: startUtc,
        lte: endUtc
      };
    }

    const orders = await prisma.order.findMany({
      where: whereCondition,
      include: {
        table: true,
        user: { select: { name: true, username: true } },
        items: {
          include: {
            product: { select: { name: true, imageUrl: true } }
          }
        }
      },
      orderBy: { id: 'desc' }
    });

    res.json(orders);
  } catch (error) {
    console.error('Fetch Orders Error:', error);
    res.status(500).json({ error: 'Gagal mengambil riwayat transaksi' });
  }
});

// ─── GET /api/orders/delivery-queue — Antrean Pengantaran Kafe & Rekap Setoran COD per Kurir ───
router.get('/delivery-queue', authenticateToken, requirePermission(['pos.view', 'pos.create']), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = (req as any).tenantId || user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia.', code: 'MISSING_TENANT_CONTEXT' });
    }

    const filter = String(req.query.filter || 'active').toLowerCase();
    const courierQuery = String(req.query.courierName || '').trim().toLowerCase();
    const searchQuery = String(req.query.search || '').trim().toLowerCase();

    const tzOffsetParam = (req.query.tzOffset as string) || -420;
    const { startUtc: todayStart, endUtc: todayEnd } = getLocalDateRange(getTodayDateStr(tzOffsetParam), tzOffsetParam);

    const allDeliveryOrders = await prisma.order.findMany({
      where: {
        tenantId,
        orderType: 'Delivery',
        status: { not: 'Void' },
        OR: [
          { status: 'Pending' },
          { deliveryStatus: { not: 'DELIVERED' } },
          { createdAt: { gte: todayStart, lte: todayEnd } }
        ]
      },
      include: {
        user: { select: { name: true, username: true } },
        customer: { select: { id: true, name: true, phone: true } },
        voucher: { select: { code: true } },
        items: {
          include: {
            product: { select: { id: true, name: true, imageUrl: true } }
          }
        }
      },
      orderBy: [{ status: 'desc' }, { createdAt: 'desc' }]
    });

    const isToday = (dt: Date) => dt >= todayStart && dt <= todayEnd;

    let activeCount = 0;
    let pendingCount = 0;
    let cookingCount = 0;
    let readyCount = 0;
    let onDeliveryCount = 0;
    let deliveredTodayCount = 0;
    let codUnpaidCount = 0;
    let codUnpaidTotal = 0;
    let qrisPendingCount = 0;
    let qrisPendingTotal = 0;
    let internalDeliveryFeeToday = 0;
    let externalDeliveryFeeToday = 0;
    let internalDeliveryFeePending = 0;
    let externalDeliveryFeePending = 0;

    const courierMap = new Map<string, {
      courierName: string;
      courierType: 'INTERNAL' | 'EXTERNAL';
      courierPhone: string;
      orderCount: number;
      totalCollect: number;
      menuNetToCafe: number;
      internalDeliveryFee: number;
      externalCourierFee: number;
      orderIds: number[];
    }>();

    for (const o of allDeliveryOrders) {
      const ds = (o.deliveryStatus || 'PENDING').toUpperCase();
      const cType: 'INTERNAL' | 'EXTERNAL' = String(o.courierType || 'INTERNAL').toUpperCase() === 'EXTERNAL' ? 'EXTERNAL' : 'INTERNAL';
      const fee = Math.max(0, Number(o.deliveryFee || 0));
      const totalAmt = Math.max(0, Number(o.total || 0));
      const menuAmt = Math.max(0, totalAmt - fee);

      if (ds !== 'DELIVERED' || o.status === 'Pending') {
        activeCount++;
      }
      if (ds === 'PENDING') pendingCount++;
      else if (ds === 'COOKING') cookingCount++;
      else if (ds === 'READY') readyCount++;
      else if (ds === 'ON_DELIVERY') onDeliveryCount++;
      else if (ds === 'DELIVERED' && isToday(o.deliveredAt || o.updatedAt)) deliveredTodayCount++;

      if (o.status === 'Paid' && isToday(o.paidAt || o.createdAt)) {
        if (cType === 'EXTERNAL') externalDeliveryFeeToday += fee;
        else internalDeliveryFeeToday += fee;
      }

      if (o.status === 'Pending') {
        if (cType === 'EXTERNAL') externalDeliveryFeePending += fee;
        else internalDeliveryFeePending += fee;
        const pm = String(o.paymentMethod || 'COD').toUpperCase();
        if (pm === 'QRIS_PENDING') {
          qrisPendingCount++;
          qrisPendingTotal += totalAmt;
        } else {
          codUnpaidCount++;
          codUnpaidTotal += totalAmt;
          const cName = (o.courierName || 'Belum Ditugaskan').trim();
          const mapKey = `${cName.toLowerCase()}::${cType}`;
          const existing = courierMap.get(mapKey) || {
            courierName: cName,
            courierType: cType,
            courierPhone: o.courierPhone || '',
            orderCount: 0,
            totalCollect: 0,
            menuNetToCafe: 0,
            internalDeliveryFee: 0,
            externalCourierFee: 0,
            orderIds: []
          };
          existing.orderCount += 1;
          existing.totalCollect += totalAmt;
          existing.menuNetToCafe += menuAmt;
          if (cType === 'EXTERNAL') existing.externalCourierFee += fee;
          else existing.internalDeliveryFee += fee;
          if (!existing.courierPhone && o.courierPhone) existing.courierPhone = o.courierPhone;
          existing.orderIds.push(o.id);
          courierMap.set(mapKey, existing);
        }
      }
    }

    const filteredOrders = allDeliveryOrders.filter((o) => {
      const ds = (o.deliveryStatus || 'PENDING').toUpperCase();
      if (filter === 'active') {
        if (ds === 'DELIVERED' && o.status === 'Paid') return false;
      } else if (filter === 'cod_unpaid') {
        if (o.status !== 'Pending') return false;
      } else if (filter === 'delivered') {
        if (ds !== 'DELIVERED') return false;
      }
      if (courierQuery && !String(o.courierName || '').toLowerCase().includes(courierQuery)) {
        return false;
      }
      if (searchQuery) {
        const hay = [
          o.orderNumber,
          o.trackingCode,
          o.customerName,
          o.customerPhone,
          o.deliveryAddress,
          o.courierName
        ].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(searchQuery)) return false;
      }
      return true;
    });

    res.json({
      orders: filteredOrders,
      summary: {
        activeCount,
        pendingCount,
        cookingCount,
        readyCount,
        onDeliveryCount,
        deliveredTodayCount,
        codUnpaidCount,
        codUnpaidTotal,
        qrisPendingCount,
        qrisPendingTotal,
        internalDeliveryFeeToday,
        externalDeliveryFeeToday,
        internalDeliveryFeePending,
        externalDeliveryFeePending,
        courierSettlements: Array.from(courierMap.values()).sort((a, b) => b.totalCollect - a.totalCollect)
      }
    });
  } catch (error) {
    console.error('Delivery Queue Error:', error);
    res.status(500).json({ error: 'Gagal memuat antrean pengantaran delivery' });
  }
});

// GET single order by ID
router.get('/:id', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const tenantId = (req as any).user?.tenantId || (req.headers['x-tenant-id'] as string) || null;

    // IDOR Guard: selalu sertakan tenantId agar tidak bisa intip order kafe lain
    if (!tenantId && !(req as any).user?.isPlatformAdmin) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    // Jika id bukan angka murni (misal UUID RentalOrder)
    if (isNaN(Number(id))) {
      const rentalWhere: any = { id: String(id) };
      if (tenantId) rentalWhere.tenantId = tenantId;
      const rentalOrder = await prisma.rentalOrder.findFirst({
        where: rentalWhere,
        include: { items: true, customer: true, outlet: true }
      });
      if (rentalOrder) {
        return res.json({
          id: rentalOrder.id,
          orderNumber: rentalOrder.orderNumber,
          customerName: rentalOrder.customerName,
          customerPhone: rentalOrder.customerPhone,
          total: rentalOrder.totalAmount,
          subtotal: rentalOrder.rentalSubtotal,
          discount: rentalOrder.discount,
          paidAmount: rentalOrder.paidAmount,
          depositAmount: rentalOrder.depositAmount,
          status: rentalOrder.status === 'CANCELLED' ? 'Void' : (rentalOrder.paymentStatus === 'FULL_PAID' ? 'Paid' : 'Pending'),
          rentalStatus: rentalOrder.status,
          paymentStatus: rentalOrder.paymentStatus,
          paymentMethod: rentalOrder.paymentMethod || 'CASH',
          createdAt: rentalOrder.createdAt,
          eventDate: rentalOrder.eventDate,
          pickupDate: rentalOrder.pickupDate,
          returnDeadline: rentalOrder.returnDeadline,
          customer: rentalOrder.customer,
          user: { name: 'Kasir Rental', username: 'rental' },
          items: rentalOrder.items.map(it => ({
            id: it.id,
            productId: it.attireCode,
            quantity: 1,
            price: it.price || 0,
            subtotal: it.price || 0,
            product: {
              name: `${it.attireName}${it.size ? ` (${it.size})` : ''}${it.rackHangerCode ? ` [${it.rackHangerCode}]` : ''}`,
              imageUrl: null
            }
          }))
        });
      }
      return res.status(404).json({ error: 'Kontrak sewa busana tidak ditemukan' });
    }

    const orderWhere: any = { id: Number(id) };
    if (tenantId) orderWhere.tenantId = tenantId;

    const order = await prisma.order.findFirst({
      where: orderWhere,
      include: {
        table: true,
        user: { select: { name: true, username: true } },
        customer: true,
        voucher: true,
        items: {
          include: {
            product: {
              include: {
                category: true
              }
            }
          }
        }
      }
    });

    if (!order) {
      return res.status(404).json({ error: 'Order tidak ditemukan' });
    }

    res.json(order);
  } catch (error) {
    console.error('Fetch Single Order Error:', error);
    res.status(500).json({ error: 'Gagal mengambil detail order' });
  }
});

// POST Create Order (Dine-In Customer Self-Ordering)
router.post('/dinein', async (req: Request, res: Response) => {
  try {
    const {
      customerName,
      customerPhone,
      tableId,
      tableToken,
      items,
      customerId
    } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Keranjang belanja kosong' });
    }

    // Validasi ketat qty integer >= 1 pada setiap item sebelum transaksi
    for (const item of items) {
      const parsedQty = Number(item?.qty);
      if (!Number.isInteger(parsedQty) || parsedQty < 1 || parsedQty > 999) {
        return res.status(400).json({ error: 'Jumlah item pesanan tidak valid (minimal 1).' });
      }
    }

    // SECURITY: Verifikasi signed QR tableToken jika disertakan
    const rawTableToken = (typeof tableToken === 'string' && tableToken) || (req.query.t as string) || '';
    const verifiedToken = rawTableToken ? verifyTableQrToken(rawTableToken) : null;
    if (rawTableToken && !verifiedToken) {
      return res.status(401).json({ error: 'Token QR meja tidak valid. Silakan scan ulang QR di meja Anda.', code: 'INVALID_TABLE_TOKEN' });
    }

    // SECURITY: Resolusi tenant context dari signed token, header/query/body, atau domain/subdomain
    let tenantId: string | null =
      verifiedToken?.tenantId ||
      (req.headers['x-tenant-id'] as string) ||
      (req.query.tenantId as string) ||
      (req.body?.tenantId as string) ||
      null;
    const tenantSlug = (req.query?.tenant as string) || (req.query?.tenantSlug as string) || (req.body?.tenantSlug as string);
    if (!tenantId && tenantSlug) {
      const tenant = await prisma.tenant.findUnique({ where: { slug: String(tenantSlug).trim().toLowerCase() } });
      if (tenant) tenantId = tenant.id;
    }
    if (!tenantId) {
      const { resolveTenantFromRequest } = require('../middlewares/tenantResolver');
      const resolved = await resolveTenantFromRequest(req);
      if (resolved) tenantId = resolved.id;
    }

    let resolvedTableId: number | null = null;
    let outletId: string | null = null;
    let tableExists: any = null;

    if (tableId || verifiedToken) {
      const numId = verifiedToken?.tableId ?? Number(tableId);
      if (verifiedToken && tableId && !isNaN(Number(tableId)) && Number(tableId) !== verifiedToken.tableId) {
        return res.status(403).json({ error: 'Token QR tidak cocok dengan meja yang diminta.', code: 'TABLE_TOKEN_MISMATCH' });
      }

      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context atau token QR meja wajib disertakan. Silakan scan ulang QR meja.', code: 'MISSING_TENANT_CONTEXT' });
      }

      if (!isNaN(numId) && numId > 0) {
        tableExists = await prisma.table.findFirst({
          where: { id: numId, tenantId, deletedAt: null }
        });
      }

      if (!tableExists && tableId && !verifiedToken) {
        tableExists = await prisma.table.findFirst({
          where: { tableNo: String(tableId), tenantId, deletedAt: null }
        });
      }

      if (!tableExists) {
        return res.status(404).json({ error: 'Meja tidak ditemukan pada restoran ini.' });
      }

      resolvedTableId = tableExists.id;
      outletId = tableExists.outletId;
    }

    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak valid untuk Self-Order. Silakan scan ulang QR meja.', code: 'MISSING_TENANT_CONTEXT' });
    }

    // Validasi status tenant (blokir SUSPENDED / INACTIVE & non-CAFE)
    const tenantRecord = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, status: true, businessType: true }
    });
    if (!tenantRecord || tenantRecord.status === 'SUSPENDED' || tenantRecord.status === 'INACTIVE') {
      return res.status(403).json({ error: 'Layanan pemesanan mandiri restoran ini sedang tidak aktif.', code: 'TENANT_UNAVAILABLE' });
    }
    if (tenantRecord.businessType !== 'CAFE') {
      return res.status(403).json({ error: 'Self-Order QR meja hanya tersedia untuk bisnis Kafe / Restoran.', code: 'INVALID_VERTICAL' });
    }

    // Validasi status meja: tolak meja CLEANING atau RESERVED tanpa placeholder Check-In aktif
    if (tableExists) {
      const tableStatusUpper = String(tableExists.status || '').toUpperCase();
      if (tableStatusUpper === 'CLEANING') {
        return res.status(400).json({ error: 'Meja ini sedang dibersihkan. Silakan hubungi pelayan kami.', code: 'TABLE_CLEANING' });
      }
      if (tableStatusUpper === 'RESERVED') {
        const hasCheckedInPlaceholder = await prisma.order.findFirst({
          where: { tenantId, tableId: resolvedTableId!, status: 'Pending', reservationId: { not: null } },
          select: { id: true }
        });
        if (!hasCheckedInPlaceholder) {
          return res.status(400).json({ error: 'Meja ini sedang dipesan (Reserved). Silakan konfirmasi Check-In ke kasir/pelayan terlebih dahulu.', code: 'TABLE_RESERVED' });
        }
      }
    }

    // Validasi kepemilikan customerId terhadap tenantId (tolak lintas tenant)
    let validatedCustomerId: number | null = null;
    if (customerId !== undefined && customerId !== null && String(customerId).trim() !== '') {
      const numCustId = Number(customerId);
      if (isNaN(numCustId) || numCustId <= 0) {
        return res.status(400).json({ error: 'ID pelanggan tidak valid.' });
      }
      const custRecord = await prisma.customer.findFirst({
        where: { id: numCustId, tenantId },
        select: { id: true }
      });
      if (!custRecord) {
        return res.status(404).json({ error: 'Pelanggan tidak ditemukan pada restoran ini.', code: 'CUSTOMER_NOT_FOUND' });
      }
      validatedCustomerId = custRecord.id;
    }

    // Ambil user default STRICT MILIK TENANT INI (TIDAK PERNAH fallback ke user global milik tenant lain!)
    const defaultUser = await prisma.user.findFirst({
      where: {
        status: 'Aktif',
        OR: [
          { tenantId },
          { memberships: { some: { tenantId, status: 'ACTIVE' } } }
        ]
      },
      orderBy: { id: 'asc' },
      select: { id: true }
    });
    if (!defaultUser) {
      return res.status(400).json({ error: 'Restoran ini belum memiliki akun staf aktif untuk memproses pesanan.', code: 'NO_ACTIVE_TENANT_STAFF' });
    }
    const userId = defaultUser.id;

    const orderNumber = await generateOrderNumber(tenantId);
    const trackingCode = generateTrackingCode('ORD');

    const result = await prisma.$transaction(async (tx) => {
      // Ambil hanya produk AKTIF & tidak terhapus milik tenant ini
      const productIds = items.map((item: any) => Number(item.productId));
      const uniqueProductIds = Array.from(new Set(productIds));
      const products = await tx.product.findMany({
        where: { id: { in: uniqueProductIds }, tenantId, deletedAt: null, status: 'Aktif' },
        include: { category: true }
      });
      if (products.length !== uniqueProductIds.length) {
        const err: any = new Error('Satu atau lebih menu yang dipilih sedang tidak aktif atau tidak ditemukan di restoran ini.');
        err.statusCode = 400;
        throw err;
      }
      const buyPriceMap = new Map(products.map(p => [p.id, p.buyPrice || 0]));
      const sellPriceMap = new Map(products.map(p => [p.id, Number(p.sellPrice ?? (p as any).price ?? 0)]));
      const stationTargetMap = new Map(products.map(p => {
        const rawSt = (p.category?.stationTarget || p.category?.printerTarget || 'KITCHEN').toUpperCase();
        const st = (rawSt === 'BAR' || rawSt === 'BEVERAGE' || rawSt === 'DRINK') ? 'BAR' : (rawSt === 'NONE' ? 'NONE' : 'KITCHEN');
        return [p.id, st];
      }));

      // Ambil daftar modifier aktif milik tenant untuk memverifikasi harga addon di server
      const tenantModifiers = await tx.drinkModifier.findMany({
        where: { tenantId, isActive: true }
      });
      const modifierById = new Map(tenantModifiers.map(m => [m.id, m]));

      // Kurangi Stok Produk & Bahan Baku (Advanced Mode)
      const settings = await tx.settings.findFirst({ where: { tenantId } });
      const isAdvancedMode = settings?.ingredientTrackingEnabled ?? false;
      const hasTable = Boolean(resolvedTableId);
      const isKDSEnabled = settings?.enableKDS !== false;
      const shouldAutoServe = !isKDSEnabled || (!hasTable && (settings as any)?.autoCompleteKDSOnPay === true);

      // FASE 1 & 2: Hitung ulang harga item, subtotal, pajak, service charge, total, serta stationTarget & kdsStatus per OrderItem
      const verifiedOrderItems = items.map((item: any) => {
        const prodId = Number(item.productId);
        const qty = Math.max(1, Number(item.qty) || 1);
        const basePrice = sellPriceMap.get(prodId) ?? Math.max(0, Number(item.price) || 0);
        let addonsUnitPrice = 0;

        if (Array.isArray(item.selectedAddons) && item.selectedAddons.length > 0) {
          for (const addon of item.selectedAddons) {
            const modId = Number(addon.modifierId ?? addon.id);
            const dbMod = !isNaN(modId) ? modifierById.get(modId) : undefined;
            if (dbMod) {
              addonsUnitPrice += Math.max(0, Number(dbMod.price) || 0);
            }
          }
        }

        const unitPrice = basePrice + addonsUnitPrice;
        const stTarget = stationTargetMap.get(prodId) || 'KITCHEN';
        const itemKdsStatus = (shouldAutoServe || stTarget === 'NONE') ? 'Served' : 'Pending';
        return {
          tenantId: tenantId || null,
          outletId: outletId || null,
          productId: prodId,
          qty,
          price: unitPrice,
          buyPrice: buyPriceMap.get(prodId) || 0,
          subtotal: Math.round(unitPrice * qty),
          notes: item.notes,
          stationTarget: stTarget,
          kdsStatus: itemKdsStatus,
          servedAt: itemKdsStatus === 'Served' ? new Date() : null
        };
      });

      const serverPricing = calculateOrderTotals(
        verifiedOrderItems.map((vi: any) => ({ price: vi.price, qty: vi.qty })),
        {
          discount: 0,
          taxRate: settings?.taxRate ?? 0,
          serviceChargeRate: settings?.serviceCharge ?? 0,
          includeTax: settings?.includeTax ?? false
        }
      );

      // FASE 2: Jika meja memiliki order placeholder Check-In Reservasi (subtotal=0), warisi reservationId & dpApplied
      let linkedReservationId: number | null = null;
      let dpAppliedAmount = 0;
      if (resolvedTableId) {
        const placeholderOrder = await tx.order.findFirst({
          where: {
            tenantId,
            tableId: resolvedTableId,
            status: 'Pending',
            subtotal: 0,
            reservationId: { not: null }
          }
        });
        if (placeholderOrder) {
          linkedReservationId = placeholderOrder.reservationId;
          dpAppliedAmount = Number(placeholderOrder.dpApplied) || 0;
          await tx.order.delete({ where: { id: placeholderOrder.id } });
        }
        await tx.table.updateMany({
          where: { id: resolvedTableId, tenantId },
          data: { status: 'OCCUPIED' }
        });
      }

      // Buat Order Induk
      const order = await tx.order.create({
        data: {
          tenantId: tenantId || null,
          outletId: outletId || null,
          orderNumber,
          customerName: customerName || `Pelanggan`,
          customerPhone,
          customerId: validatedCustomerId,
          tableId: resolvedTableId,
          reservationId: linkedReservationId,
          dpApplied: dpAppliedAmount,
          userId,
          subtotal: serverPricing.subtotal,
          discount: serverPricing.discount,
          tax: serverPricing.tax,
          serviceCharge: serverPricing.serviceCharge,
          total: serverPricing.total,
          orderType: 'Dine In',
          paymentMethod: null,
          status: 'Pending',
          kdsStatus: shouldAutoServe ? 'Served' : 'Pending',
          servedAt: shouldAutoServe ? new Date() : null,

          items: {
            create: verifiedOrderItems
          }
        },
        include: { items: true, table: true }
      });

      const allowBufferMode = settings?.allowSaleWhenOutOfStock !== false;
      for (const item of items) {
        const itemQty = Number(item.qty);
        // Kurangi stok bahan baku berdasarkan resep produk jika tersedia
        const recipes = await tx.recipeItem.findMany({
          where: { productId: Number(item.productId) }
        });
        const hasRecipe = recipes.length > 0;

        // Hanya kurangi product.stock jika TIDAK ada resep bahan baku (atomic guard anti-TOCTOU)
        if (!hasRecipe) {
          if (!allowBufferMode) {
            const updatedProd = await tx.product.updateMany({
              where: { id: Number(item.productId), tenantId, stock: { gte: itemQty } },
              data: { stock: { decrement: itemQty } }
            });
            if (updatedProd.count === 0) {
              throw createHttpError(400, 'Stok menu tidak mencukupi untuk pesanan ini.', 'INSUFFICIENT_STOCK');
            }
          } else {
            await tx.product.updateMany({
              where: { id: Number(item.productId), tenantId },
              data: { stock: { decrement: itemQty } }
            });
          }
        }

        for (const recipe of recipes) {
          const used = recipe.qtyPerServing * itemQty;
          const currentIng = await tx.ingredient.findFirst({
            where: { id: recipe.ingredientId, tenantId, deletedAt: null },
            select: { id: true, stock: true, name: true }
          });
          if (!currentIng) {
            throw createHttpError(404, 'Bahan baku resep tidak ditemukan atau bukan milik tenant ini.');
          }
          if (!allowBufferMode) {
            const updatedIng = await tx.ingredient.updateMany({
              where: { id: recipe.ingredientId, tenantId, stock: { gte: used } },
              data: { stock: { decrement: used } }
            });
            if (updatedIng.count === 0) {
              throw createHttpError(400, `Stok bahan baku "${currentIng.name}" tidak mencukupi (sisa: ${currentIng.stock}, dibutuhkan: ${used})`, 'INSUFFICIENT_STOCK');
            }
          } else {
            await tx.ingredient.updateMany({
              where: { id: recipe.ingredientId, tenantId },
              data: { stock: { decrement: used } }
            });
          }
          await tx.ingredientLog.create({
            data: {
              tenantId,
              outletId: outletId || null,
              ingredientId: recipe.ingredientId,
              change: -used,
              type: 'Produksi',
              description: `Order ${orderNumber} (Dine-in Self-Order)`,
              referenceId: orderNumber
            }
          });
        }

        // Kurangi stok bahan baku modifier/addon berbayar jika ada
        await deductModifierIngredients(tx, item, tenantId, outletId, orderNumber, 'Self-Order');
      }

      return order;
    });

    // Emit real-time event â€” HANYA ke tenant terkait (tidak global)
    if (result.tenantId) {
      let resolvedTableNo = (result as any).table?.tableNo || null;
      if (!resolvedTableNo && resolvedTableId) {
        try {
          const tb = await prisma.table.findUnique({ where: { id: resolvedTableId }, select: { tableNo: true } });
          if (tb) resolvedTableNo = tb.tableNo;
        } catch (_) { }
      }

      emitToTenant(result.tenantId, 'order:new', {
        orderId: result.id,
        orderNumber: result.orderNumber,
        tableId: result.tableId || resolvedTableId,
        tableNo: resolvedTableNo,
        customerName: result.customerName,
        total: result.total,
        subtotal: result.subtotal,
        itemsCount: (result as any).items?.length || items?.length || 0,
        items: (result as any).items || items,
        type: 'DINE_IN',
        timestamp: new Date().toISOString()
      });
    }

    // Sanitasi response publik: JANGAN pernah membocorkan buyPrice, tenantId, atau userId internal ke browser tamu
    const safePublicOrder = {
      id: result.id,
      orderNumber: result.orderNumber,
      trackingCode: result.trackingCode,
      customerName: result.customerName,
      customerPhone: result.customerPhone,
      tableId: result.tableId,
      table: (result as any).table ? {
        id: (result as any).table.id,
        tableNo: (result as any).table.tableNo,
        name: (result as any).table.name
      } : null,
      subtotal: result.subtotal,
      discount: result.discount,
      tax: result.tax,
      serviceCharge: result.serviceCharge,
      total: result.total,
      dpApplied: result.dpApplied,
      orderType: result.orderType,
      status: result.status,
      kdsStatus: result.kdsStatus,
      createdAt: result.createdAt,
      receiptToken: signReceiptToken(tenantId, result.orderNumber),
      items: ((result as any).items || []).map((it: any) => ({
        id: it.id,
        productId: it.productId,
        qty: it.qty,
        price: it.price,
        subtotal: it.subtotal,
        notes: it.notes,
        stationTarget: it.stationTarget,
        kdsStatus: it.kdsStatus
      }))
    };

    res.status(201).json({ message: 'Pesanan Dine-In berhasil dibuat', order: safePublicOrder });
  } catch (error: any) {
    console.error('Dine-In Order Error:', error);
    const statusCode = error?.statusCode || 500;
    res.status(statusCode).json({ error: error?.statusCode ? error.message : 'Terjadi kesalahan saat memproses pesanan mandiri' });
  }
});

// POST Sync Offline Orders
router.post('/sync', authenticateToken, requirePermission('pos.create'), async (req: Request, res: Response) => {
  try {
    const { orders } = req.body;
    if (!orders || !Array.isArray(orders)) {
      return res.status(400).json({ error: 'Data orders tidak valid' });
    }

    const user = (req as any).user;
    const userId = user.id;
    const tenantId = user.tenantId || (req as any).tenantId || (req.headers['x-tenant-id'] as string) || null;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia untuk sinkronisasi offline.', code: 'MISSING_TENANT_CONTEXT' });
    }
    let outletId = user.outletId || null;
    if (!outletId && tenantId) {
      const firstOutlet = await prisma.outlet.findFirst({
        where: { tenantId, status: 'ACTIVE' },
        select: { id: true }
      });
      outletId = firstOutlet?.id || null;
    }
    const syncedOrders: any[] = [];
    const syncConflicts: any[] = [];
    const rejectedOrders: any[] = [];
    let skippedDuplicateCount = 0;

    for (const orderData of orders) {
      const {
        offlineId,
        customerName,
        customerPhone,
        tableId,
        items,
        subtotal,
        tax,
        serviceCharge,
        total,
        discount,
        customerId,
        pointsUsed,
        paymentMethod,
        isPaid,
        createdAt,
        paidAt
      } = orderData;

      if (!offlineId) continue;

      // 1. Cek Idempotensi: apakah offlineId sudah disinkronisasikan sebelumnya pada tenant ini
      const existing = await prisma.order.findFirst({
        where: tenantId
          ? { offlineId, tenantId }
          : { offlineId },
        include: { items: true }
      });

      if (existing) {
        skippedDuplicateCount++;
        syncedOrders.push(existing);
        continue;
      }

      if (!Array.isArray(items) || items.length === 0) continue;

      // Validasi qty integer >= 1 pada setiap item sync offline
      const hasInvalidSyncQty = items.some((it: any) => {
        const q = Number(it?.qty);
        return !Number.isInteger(q) || q < 1 || q > 9999;
      });
      if (hasInvalidSyncQty) {
        rejectedOrders.push({ offlineId, error: 'Qty item tidak valid (harus bilangan bulat >= 1).' });
        continue;
      }

      const orderNumber = await generateOrderNumber(tenantId);

      let result: any;
      try {
        result = await prisma.$transaction(async (tx) => {
          // Ambil buyPrice & sellPrice untuk semua produk dengan validasi tenant
          const productIds = items.map((item: any) => Number(item.productId)).filter(Boolean);
          const products = await tx.product.findMany({
            where: {
              id: { in: productIds },
              tenantId
            }
          });
          if (tenantId && products.length !== new Set(productIds).size) {
            throw new Error('Satu atau lebih produk offline sync tidak ditemukan atau bukan milik tenant ini.');
          }
          const buyPriceMap = new Map(products.map(p => [p.id, p.buyPrice || 0]));
          const productMap = new Map(products.map(p => [p.id, p]));

          // Deteksi konflik harga / stok selama mode offline (tetap terima transaksi kasir yang sudah dibayar, namun catat konflik untuk audit)
          for (const item of items) {
            const serverProd = productMap.get(Number(item.productId));
            if (serverProd) {
              const offlineUnitPrice = Number(item.price || 0);
              const currentServerPrice = Number(serverProd.sellPrice || 0);
              if (offlineUnitPrice > 0 && currentServerPrice > 0 && offlineUnitPrice !== currentServerPrice) {
                syncConflicts.push({
                  offlineId,
                  orderNumber,
                  type: 'PRICE_CHANGED_DURING_OFFLINE',
                  productId: serverProd.id,
                  productName: serverProd.name,
                  offlinePrice: offlineUnitPrice,
                  serverPrice: currentServerPrice,
                  resolution: 'HONOR_OFFLINE_PAID_PRICE'
                });
              }
              if (Number(serverProd.stock || 0) < Number(item.qty || 0)) {
                syncConflicts.push({
                  offlineId,
                  orderNumber,
                  type: 'STOCK_DEFICIT_BUFFER_APPLIED',
                  productId: serverProd.id,
                  productName: serverProd.name,
                  availableStockBeforeSync: serverProd.stock,
                  offlineQtySold: Number(item.qty || 0),
                  resolution: 'ALLOW_NEGATIVE_BUFFER_FOR_OFFLINE_SALE'
                });
              }
            }
          }

          let finalCustomerId = customerId ? Number(customerId) : null;
          if (!finalCustomerId && customerPhone) {
            let cust = await tx.customer.findFirst({ where: { phone: customerPhone, tenantId } });
            // Auto-save sebagai member HANYA jika ada nama + phone yang valid
            // (bukan nama generik walk-in)
            const genericNames = ['pelanggan umum', 'pelanggan walk-in', 'pelanggan', 'tamu', 'guest'];
            const isRealName = customerName && !genericNames.includes(customerName.trim().toLowerCase());
            if (!cust && isRealName) {
              try {
                cust = await tx.customer.create({
                  data: {
                    tenantId,
                    name: customerName.trim(),
                    phone: customerPhone.trim(),
                    points: 0,
                    tier: 'Bronze',
                    totalSpent: 0
                  }
                });
              } catch (createErr: any) {
                // P2002: unique constraint â€” customer sudah ada (race condition), coba fetch ulang
                if (createErr.code === 'P2002') {
                  cust = await tx.customer.findFirst({ where: { phone: customerPhone, tenantId } });
                } else {
                  console.error('[Orders] Customer auto-create error (non-fatal):', createErr.message);
                }
              }
            }
            if (cust) {
              finalCustomerId = cust.id;
            }
          }

          const dateCreated = createdAt ? new Date(createdAt) : new Date();
          const datePaid = paidAt ? new Date(paidAt) : (isPaid ? new Date() : null);

          // Kurangi Stok Produk & Bahan Baku (Advanced Mode)
          const settings = tenantId ? await tx.settings.findFirst({ where: { tenantId } }) : null;
          const isAdvancedMode = settings?.ingredientTrackingEnabled ?? false;
          const hasTable = Boolean(tableId);
          const shouldAutoServe = !hasTable && (!settings || (settings as any).autoCompleteKDSOnPay || (settings as any).enableKDS === false);

          // Validasi kepemilikan tableId & customerId bila disertakan
          let validatedSyncTableId: number | null = null;
          if (tableId) {
            const tb = await tx.table.findFirst({ where: { id: Number(tableId), tenantId, deletedAt: null }, select: { id: true } });
            if (!tb) throw new Error('Meja offline sync tidak ditemukan pada tenant ini.');
            validatedSyncTableId = tb.id;
          }
          if (finalCustomerId) {
            const cs = await tx.customer.findFirst({ where: { id: finalCustomerId, tenantId }, select: { id: true } });
            if (!cs) throw new Error('Pelanggan offline sync tidak ditemukan pada tenant ini.');
          }

          // Hitung ulang total secara otoritatif di server (abaikan manipulasi harga negatif/nol)
          const syncPricingItems = items.map((item: any) => {
            const serverProd = productMap.get(Number(item.productId));
            const serverPrice = Number(serverProd?.sellPrice || 0);
            const rawOfflinePrice = Number(item.price || 0);
            const effectiveUnitPrice = rawOfflinePrice > 0 ? rawOfflinePrice : serverPrice;
            return {
              productId: Number(item.productId),
              qty: Number(item.qty),
              price: effectiveUnitPrice,
              buyPrice: buyPriceMap.get(Number(item.productId)) || 0,
              subtotal: Math.round(effectiveUnitPrice * Number(item.qty)),
              notes: item.notes
            };
          });
          const syncServerPricing = calculateOrderTotals(
            syncPricingItems.map((si: any) => ({ price: si.price, qty: si.qty })),
            {
              discount: Math.max(0, Number(discount) || 0),
              taxRate: settings?.taxRate ?? 0,
              serviceChargeRate: settings?.serviceCharge ?? 0,
              includeTax: settings?.includeTax ?? false
            }
          );

          // Buat Order Induk
          const createdOrder = await tx.order.create({
            data: {
              tenantId: tenantId || null,
              outletId: outletId || null,
              orderNumber,
              offlineId,
              customerName: customerName || 'Pelanggan',
              customerPhone,
              customerId: finalCustomerId,
              tableId: validatedSyncTableId,
              userId,
              subtotal: syncServerPricing.subtotal,
              discount: syncServerPricing.discount,
              tax: syncServerPricing.tax,
              serviceCharge: syncServerPricing.serviceCharge,
              total: syncServerPricing.total,
              paymentMethod: isPaid ? paymentMethod : null,
              status: isPaid ? 'Paid' : 'Pending',
              kdsStatus: (isPaid && shouldAutoServe) ? 'Served' : 'Pending',
              servedAt: (isPaid && shouldAutoServe) ? datePaid : null,
              createdAt: dateCreated,
              paidAt: datePaid,

              items: {
                create: syncPricingItems.map((si: any) => ({
                  tenantId: tenantId || null,
                  outletId: outletId || null,
                  productId: si.productId,
                  qty: si.qty,
                  price: si.price,
                  buyPrice: si.buyPrice,
                  subtotal: si.subtotal,
                  notes: si.notes
                }))
              }
            },
            include: { items: true, table: true }
          });

          for (const item of items) {
            // Kurangi stok bahan baku berdasarkan resep produk jika tersedia
            const recipes = await tx.recipeItem.findMany({
              where: { productId: Number(item.productId) }
            });
            const hasRecipe = recipes.length > 0;

            // Hanya kurangi product.stock jika TIDAK ada resep bahan baku (Advanced Mode)
            if (!hasRecipe) {
              await tx.product.updateMany({
                where: {
                  id: Number(item.productId),
                  tenantId
                },
                data: { stock: { decrement: Number(item.qty) } }
              });
            }

            for (const recipe of recipes) {
              const used = recipe.qtyPerServing * Number(item.qty);
              await tx.ingredient.update({
                where: { id: recipe.ingredientId },
                data: { stock: { decrement: used } }
              });
              await tx.ingredientLog.create({
                data: {
                  tenantId: tenantId || null,
                  outletId: outletId || null,
                  ingredientId: recipe.ingredientId,
                  change: -used,
                  type: 'Produksi',
                  description: `Order ${orderNumber} (Sync Offline)`,
                  referenceId: orderNumber
                }
              });
            }

            // Kurangi stok bahan baku modifier/addon berbayar jika ada
            await deductModifierIngredients(tx, item, tenantId, outletId, orderNumber, 'Sync Offline');
          }

          // Poin Loyalitas (gunakan createdOrder.total hasil perhitungan server)
          if (finalCustomerId && isPaid) {
            if (pointsUsed && pointsUsed > 0) {
              await processLoyaltyRedemption(tx, finalCustomerId, Number(pointsUsed), orderNumber, tenantId);
            }
            await processLoyaltyEarnings(tx, finalCustomerId, Number(createdOrder.total), orderNumber, tenantId);
          }

          // Piutang
          if (isPaid && paymentMethod === 'Piutang') {
            if (!finalCustomerId) {
              throw new Error('Pelanggan (Member) wajib dipilih untuk transaksi Piutang');
            }
            await tx.debt.create({
              data: {
                tenantId: tenantId || null,
                customerId: finalCustomerId,
                orderId: createdOrder.id,
                amount: Number(createdOrder.total),
                remaining: Number(createdOrder.total),
                status: 'Belum Lunas',
                dueDate: orderData.dueDate ? new Date(orderData.dueDate) : new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
                notes: orderData.debtNotes || null
              }
            });
          }

          // Rekalkulasi data shift jika order ini disinkronkan ke dalam shift yang sudah berstatus Closed
          if (isPaid && datePaid) {
            const closedShiftWhere: any = {
              userId: userId,
              status: 'Closed',
              waktuBuka: { lte: datePaid },
              waktuTutup: { gte: datePaid }
            };
            if (tenantId) closedShiftWhere.tenantId = tenantId;
            const closedShift = await tx.shift.findFirst({
              where: closedShiftWhere
            });

            if (closedShift) {
              // Ambil semua order paid yang masuk ke rentang shift tertutup tersebut
              const shiftOrderWhere: any = {
                status: 'Paid',
                OR: [
                  { paidAt: { gte: closedShift.waktuBuka, lte: closedShift.waktuTutup! } },
                  { paidAt: null, createdAt: { gte: closedShift.waktuBuka, lte: closedShift.waktuTutup! } }
                ]
              };
              if (closedShift.tenantId || tenantId) shiftOrderWhere.tenantId = closedShift.tenantId || tenantId;
              const shiftOrders = await tx.order.findMany({
                where: shiftOrderWhere
              });

              const getCashPortion = (pm: string | null, tot: number) => {
                if (!pm) return 0;
                const trimmed = pm.trim();
                if (trimmed.toLowerCase() === 'cash' || trimmed.toLowerCase() === 'tunai') return tot;
                if (trimmed.startsWith('Split')) {
                  const match = trimmed.match(/Tunai\s+(?:Rp)+\s*([\d\.]+)/i);
                  if (match && match[1]) {
                    return Number(match[1].replace(/\./g, '')) || 0;
                  }
                }
                return 0;
              };

              const getNonCashPortion = (pm: string | null, tot: number) => {
                if (!pm) return 0;
                const trimmed = pm.trim();
                const lower = trimmed.toLowerCase();
                if (lower === 'cash' || lower === 'tunai') return 0;
                if (lower === 'piutang') return 0;
                if (lower === 'qris' || lower === 'debit' || lower === 'transfer' || lower === 'credit' || lower === 'non-tunai') return tot;
                if (trimmed.startsWith('Split')) {
                  const match = trimmed.match(/Tunai\s+(?:Rp)+\s*([\d\.]+)/i);
                  const cashAmt = match ? Number(match[1].replace(/\./g, '')) || 0 : 0;
                  return Math.max(0, tot - cashAmt);
                }
                return tot;
              };

              const cashSalesIncome = shiftOrders.reduce((sum: number, o: any) => sum + getCashPortion(o.paymentMethod, o.total), 0);
              const nonCashSalesIncome = shiftOrders.reduce((sum: number, o: any) => sum + getNonCashPortion(o.paymentMethod, o.total), 0);

              const targetShiftTenantId = closedShift.tenantId || tenantId;
              const cashFlows = await tx.cashFlow.findMany({
                where: {
                  tenantId: targetShiftTenantId,
                  date: { gte: closedShift.waktuBuka, lte: closedShift.waktuTutup! }
                }
              });

              const debtPayments = await tx.debtPayment.findMany({
                where: {
                  tenantId: targetShiftTenantId,
                  createdAt: { gte: closedShift.waktuBuka, lte: closedShift.waktuTutup! }
                }
              });

              const cashDebtIncome = debtPayments
                .filter((dp: any) => dp.paymentMethod.toLowerCase() === 'tunai' || dp.paymentMethod.toLowerCase() === 'cash')
                .reduce((sum: number, dp: any) => sum + dp.amountPaid, 0);

              const nonCashDebtIncome = debtPayments
                .filter((dp: any) => dp.paymentMethod.toLowerCase() !== 'tunai' && dp.paymentMethod.toLowerCase() !== 'cash')
                .reduce((sum: number, dp: any) => sum + dp.amountPaid, 0);

              const manualCashIn = cashFlows
                .filter((cf: any) => cf.type === 'Pemasukan' && cf.category !== 'Pembayaran Piutang')
                .reduce((sum: number, cf: any) => sum + cf.amount, 0);
              const manualCashOut = cashFlows.filter((cf: any) => cf.type === 'Pengeluaran').reduce((sum: number, cf: any) => sum + cf.amount, 0);

              const newSaldoSistem = closedShift.saldoAwal + cashSalesIncome + cashDebtIncome + manualCashIn - manualCashOut;
              const newSaldoElektronik = nonCashSalesIncome + nonCashDebtIncome;
              const newSelisih = (closedShift.saldoFisikLaci || 0) - newSaldoSistem;

              await tx.shift.update({
                where: { id: closedShift.id },
                data: {
                  saldoSistem: newSaldoSistem,
                  saldoElektronik: newSaldoElektronik,
                  selisih: newSelisih
                }
              });
            }
          }

          return createdOrder;
        });
      } catch (orderSyncErr: any) {
        rejectedOrders.push({
          offlineId,
          reason: orderSyncErr?.message || 'Gagal memproses item transaksi offline'
        });
        syncConflicts.push({
          offlineId,
          type: 'ORDER_SYNC_REJECTED',
          reason: orderSyncErr?.message || 'Gagal memproses item transaksi offline'
        });
        continue;
      }

      // Emit event socket untuk KDS/real-time updates â€” hanya ke tenant terkait
      if (result.tenantId) {
        emitToTenant(result.tenantId, 'order:new', {
          orderId: result.id,
          orderNumber: result.orderNumber,
          tableId: result.tableId,
          tableNo: (result as any).table?.tableNo || null,
          customerName: result.customerName,
          total: result.total,
          type: 'POS',
          timestamp: new Date().toISOString()
        });
      }

      // Auto-Print KDS & Receipt
      try {
        const settings = result.tenantId ? await prisma.settings.findFirst({ where: { tenantId: result.tenantId } }) : null;
        if (settings) {
          const fullOrder = await prisma.order.findFirst({
            where: result.tenantId ? { id: result.id, tenantId: result.tenantId } : { id: result.id },
            include: { items: { include: { product: { include: { category: true } } } } }
          });
          if (fullOrder) {
            if (settings.autoPrintKDS && settings.printerIp) {
              PrinterService.printKitchenTicket(fullOrder, settings).catch(console.error);
            }
            if (isPaid && settings.autoPrintReceipt && settings.printerIp) {
              PrinterService.printReceipt(fullOrder, settings).catch(console.error);
            }
          }
        }
      } catch (err) {
        console.error('Auto-print error during sync:', err);
      }

      syncedOrders.push(result);
    }

    res.json({
      message: 'Sinkronisasi berhasil',
      orders: syncedOrders,
      skippedDuplicateCount,
      conflicts: syncConflicts,
      rejectedOrders
    });
  } catch (error) {
    console.error('Sync Orders Error:', error);
    res.status(500).json({ error: 'Gagal menyinkronisasikan transaksi offline' });
  }
});

// POST Create Order (POS Checkout)
router.post('/', authenticateToken, requirePermission('pos.create'), async (req: Request, res: Response) => {
  try {
    const {
      customerName,
      customerPhone,
      tableId,
      joinedTableIds,
      items,
      discount,
      customerId,
      voucherId,
      pointsUsed,
      paymentMethod,
      isPaid
    } = req.body;

    // Ambil userId & tenantId dari token middleware
    const user = (req as any).user;
    const userId = user.id;
    const tenantId = (req as any).tenantId || user?.tenantId || (req.headers['x-tenant-id'] as string) || null;
    if (!tenantId && !user?.isPlatformAdmin) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }
    let outletId = user?.outletId || null;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Keranjang belanja kosong' });
    }

    // Validasi ketat setiap item.qty adalah integer >= 1 (tolak qty <= 0 / NaN)
    for (const item of items) {
      const parsedQty = Number(item?.qty);
      if (!Number.isInteger(parsedQty) || parsedQty < 1 || parsedQty > 9999) {
        return res.status(400).json({ error: 'Kuantitas item pesanan tidak valid (harus bilangan bulat minimal 1).', code: 'INVALID_ITEM_QTY' });
      }
    }

    const canApplyDiscount = hasOrderPermission(user, 'pos.discount');

    // Proteksi Shift Kasir Wajib Aktif untuk transaksi langsung POS yang berstatus Lunas
    if (isPaid) {
      const activeShift = await prisma.shift.findFirst({
        where: tenantId
          ? { status: { in: ['Open', 'OPEN'] }, tenantId }
          : { status: { in: ['Open', 'OPEN'] } }
      });
      if (!activeShift) {
        return res.status(400).json({
          error: 'Shift kasir belum dibuka. Harap buka shift baru dan masukkan modal awal kasir sebelum melayani transaksi.',
          shiftRequired: true
        });
      }
    }

    const orderNumber = await generateOrderNumber(tenantId);

    let formattedJoinedTableIds: string | null = null;
    let parsedJoinedTableIds: number[] = [];
    if (joinedTableIds) {
      if (Array.isArray(joinedTableIds) && joinedTableIds.length > 0) {
        parsedJoinedTableIds = joinedTableIds.map(Number).filter(n => Number.isInteger(n) && n > 0);
        formattedJoinedTableIds = parsedJoinedTableIds.length > 0 ? JSON.stringify(parsedJoinedTableIds) : null;
      } else if (typeof joinedTableIds === 'string' && joinedTableIds.trim().length > 0) {
        try {
          const parsed = JSON.parse(joinedTableIds);
          if (Array.isArray(parsed)) parsedJoinedTableIds = parsed.map(Number).filter(n => Number.isInteger(n) && n > 0);
        } catch { }
        formattedJoinedTableIds = joinedTableIds;
      }
    }

    // Jalankan Transaction agar konsisten (Atomic)
    const result = await prisma.$transaction(async (tx) => {
      // Resolve default outlet jika belum ada
      if (!outletId && tenantId) {
        const firstOutlet = await tx.outlet.findFirst({
          where: { tenantId, status: 'ACTIVE' },
          select: { id: true }
        });
        outletId = firstOutlet?.id || null;
      }

      // 0. Validasi kepemilikan tableId & joinedTableIds sebelum create (Anti-IDOR)
      let validatedTableId: number | null = null;
      if (tableId !== undefined && tableId !== null && String(tableId).trim() !== '') {
        const numTableId = Number(tableId);
        const tbCheck = await tx.table.findFirst({
          where: tenantId ? { id: numTableId, tenantId, deletedAt: null } : { id: numTableId, deletedAt: null },
          select: { id: true }
        });
        if (!tbCheck) {
          throw createHttpError(404, 'Meja tidak ditemukan atau bukan milik tenant ini.', 'TABLE_NOT_FOUND');
        }
        validatedTableId = tbCheck.id;
      }
      if (parsedJoinedTableIds.length > 0 && tenantId) {
        const validJoined = await tx.table.count({
          where: { id: { in: parsedJoinedTableIds }, tenantId, deletedAt: null }
        });
        if (validJoined !== new Set(parsedJoinedTableIds).size) {
          throw createHttpError(404, 'Salah satu meja gabungan tidak ditemukan atau bukan milik tenant ini.', 'TABLE_NOT_FOUND');
        }
      }

      // 0.1. Ambil produk + harga otoritatif DB (sellPrice, productUoms, priceTiers) & DrinkModifier aktif milik tenant
      const productIds = items.map((item: any) => Number(item.productId));
      const uniqueProductIds = Array.from(new Set(productIds));
      const [products, tenantModifiers] = await Promise.all([
        tx.product.findMany({
          where: tenantId
            ? { id: { in: uniqueProductIds }, tenantId, deletedAt: null }
            : { id: { in: uniqueProductIds }, deletedAt: null },
          include: {
            category: true,
            productUoms: true,
            priceTiers: true
          }
        }),
        tenantId
          ? tx.drinkModifier.findMany({ where: { tenantId, isActive: true } })
          : Promise.resolve([])
      ]);
      if (tenantId && products.length !== uniqueProductIds.length) {
        throw createHttpError(404, 'Satu atau lebih produk tidak ditemukan atau bukan milik tenant ini.', 'PRODUCT_NOT_FOUND');
      }
      const productMap = new Map(products.map(p => [p.id, p]));
      const modifierById = new Map(tenantModifiers.map(m => [m.id, m]));
      const buyPriceMap = new Map(products.map(p => [p.id, p.buyPrice || 0]));
      const stationTargetMap = new Map(products.map(p => {
        const rawSt = (p.category?.stationTarget || p.category?.printerTarget || 'KITCHEN').toUpperCase();
        const st = (rawSt === 'BAR' || rawSt === 'BEVERAGE' || rawSt === 'DRINK') ? 'BAR' : (rawSt === 'NONE' ? 'NONE' : 'KITCHEN');
        return [p.id, st];
      }));

      // 0.2. Hitung harga satuan otoritatif dari DB (Product.sellPrice / UOM / PriceTier + DrinkModifier.price)
      const resolvedOrderItems = items.map((item: any) => {
        const pId = Number(item.productId);
        const qty = Number(item.qty);
        const dbProd = productMap.get(pId)!;
        let basePrice = Math.max(0, Number(dbProd.sellPrice || 0));

        // Dukungan sah Retail Multi-UOM / Price Tier berdasarkan data DB
        if (item.uomName && Array.isArray((dbProd as any).productUoms)) {
          const matchedUom = (dbProd as any).productUoms.find((u: any) => u.uomName === item.uomName);
          if (matchedUom && Number(matchedUom.sellPrice) > 0) {
            basePrice = Number(matchedUom.sellPrice);
          }
        }
        if (item.priceTierName && Array.isArray((dbProd as any).priceTiers)) {
          const matchedTier = (dbProd as any).priceTiers.find((t: any) => t.tierName === item.priceTierName && qty >= Number(t.minQty || 1));
          if (matchedTier && Number(matchedTier.price) > 0) {
            basePrice = Number(matchedTier.price);
          }
        }
        // Dukungan harga Mitra / Grosir jika diset pada produk
        if (item.priceTierName === 'MITRA' && Number(dbProd.sellPriceMitra) > 0) {
          basePrice = Number(dbProd.sellPriceMitra);
        } else if (item.priceTierName === 'GROSIR' && Number(dbProd.sellPriceGrosir) > 0) {
          basePrice = Number(dbProd.sellPriceGrosir);
        }

        // Override harga manual HANYA diizinkan bila eksplisit `priceOverride: true` oleh role berizin `pos.discount`
        if (item.priceOverride === true && canApplyDiscount && item.price !== undefined && Number(item.price) >= 0) {
          basePrice = Number(item.price);
        }

        let addonsUnitPrice = 0;
        if (Array.isArray(item.selectedAddons) && item.selectedAddons.length > 0) {
          for (const addon of item.selectedAddons) {
            const modId = Number(addon?.modifierId ?? addon?.id);
            const dbMod = !isNaN(modId) ? modifierById.get(modId) : undefined;
            if (dbMod) {
              addonsUnitPrice += Math.max(0, Number(dbMod.price) || 0);
            }
          }
        }

        const unitPrice = basePrice + addonsUnitPrice;
        return {
          rawItem: item,
          productId: pId,
          qty,
          unitPrice,
          buyPrice: buyPriceMap.get(pId) || 0,
          subtotal: Math.round(unitPrice * qty),
          stationTarget: stationTargetMap.get(pId) || 'KITCHEN'
        };
      });

      // 0.5. Cari/Registrasi Customer jika ada phone
      let finalCustomerId = customerId ? Number(customerId) : null;
      if (finalCustomerId) {
        const custCheck = await tx.customer.findFirst({
          where: { id: finalCustomerId, tenantId }
        });
        if (!custCheck) {
          throw createHttpError(404, 'Pelanggan tidak ditemukan atau bukan milik tenant ini.', 'CUSTOMER_NOT_FOUND');
        }
      } else if (customerPhone) {
        let cust = await tx.customer.findFirst({ where: { phone: customerPhone, tenantId } });
        // Auto-save sebagai member HANYA jika nama + phone valid (bukan label generik)
        const genericNames = ['pelanggan umum', 'pelanggan walk-in', 'pelanggan', 'tamu', 'guest'];
        const isRealName = customerName && !genericNames.includes(customerName.trim().toLowerCase());
        if (!cust && isRealName) {
          try {
            cust = await tx.customer.create({
              data: {
                tenantId,
                name: customerName.trim(),
                phone: customerPhone.trim(),
                points: 0,
                tier: 'Bronze',
                totalSpent: 0
              }
            });
          } catch (createErr: any) {
            if (createErr.code === 'P2002') {
              cust = await tx.customer.findFirst({ where: { phone: customerPhone, tenantId } });
            } else {
              console.error('[Orders] Customer auto-create error (non-fatal):', createErr.message);
            }
          }
        }
        if (cust) {
          finalCustomerId = cust.id;
        }
      }

      // Cek settings toko
      const settings = tenantId ? await tx.settings.findFirst({ where: { tenantId } }) : null;
      const hasTable = Boolean(validatedTableId);
      const requestedOrderType = String((req.body as any)?.orderType || '').trim();
      const resolvedOrderType = hasTable ? 'Dine In' : (requestedOrderType === 'Delivery' ? 'Delivery' : 'Take Away');
      const isDeliveryOrder = resolvedOrderType === 'Delivery';
      const normalizedPm = String(paymentMethod || '').trim();
      const isDeferredPayment = normalizedPm === 'COD' || normalizedPm === 'QRIS_PENDING';
      const isKDSEnabled = settings?.enableKDS !== false;
      const shouldAutoServe = !isKDSEnabled || (!hasTable && !isDeliveryOrder && (settings as any)?.autoCompleteKDSOnPay === true);
      const isActuallyPaid = Boolean(isPaid) && !isDeferredPayment;
      const nowPaid = isActuallyPaid ? new Date() : null;
      const rawDeliveryFee = isDeliveryOrder ? Math.max(0, Math.min(10000000, Math.round(Number((req.body as any)?.deliveryFee) || 0))) : 0;
      const normalizedCourierType = isDeliveryOrder
        ? (String((req.body as any)?.courierType || 'INTERNAL').toUpperCase() === 'EXTERNAL' ? 'EXTERNAL' : 'INTERNAL')
        : null;
      const sanitizedDeliveryAddress = isDeliveryOrder ? (String((req.body as any)?.deliveryAddress || '').trim() || null) : null;
      const sanitizedDeliveryNotes = isDeliveryOrder ? (String((req.body as any)?.deliveryNotes || '').trim() || null) : null;
      const sanitizedCourierName = isDeliveryOrder ? (String((req.body as any)?.courierName || '').trim() || null) : null;
      const sanitizedCourierPhone = isDeliveryOrder ? (String((req.body as any)?.courierPhone || '').trim() || null) : null;
      const trackingCode = isDeliveryOrder ? generateTrackingCode('ORD') : null;

      // 0.8. Hitung subtotal mentah, validasi Voucher & Poin Loyalitas & Diskon Manual
      const rawSubtotal = resolvedOrderItems.reduce((sum, ri) => sum + ri.subtotal, 0);

      let validatedVoucherId: number | null = null;
      let serverVoucherDiscount = 0;
      if (voucherId !== undefined && voucherId !== null && String(voucherId).trim() !== '') {
        const vResult = await validateAndApplyVoucherInTx(tx, tenantId, Number(voucherId), rawSubtotal, false);
        validatedVoucherId = vResult.voucher.id;
        serverVoucherDiscount = vResult.voucherDiscount;
      }

      const ptsUsed = Math.max(0, Math.floor(Number(pointsUsed) || 0));
      const pointValue = Number(settings?.loyaltyPointValue || 0);
      const loyaltyPointsDiscount = finalCustomerId && ptsUsed > 0 && pointValue > 0 ? Math.round(ptsUsed * pointValue) : 0;

      const requestedDiscount = Math.max(0, Number(discount) || 0);
      const automaticDiscount = serverVoucherDiscount + loyaltyPointsDiscount;
      const manualExtraDiscount = Math.max(0, requestedDiscount - automaticDiscount);
      if (manualExtraDiscount > 0 && !canApplyDiscount) {
        throw createHttpError(403, 'Akses Ditolak: Anda tidak memiliki izin memberikan diskon manual (pos.discount).', 'FORBIDDEN_DISCOUNT');
      }
      const authoritativeDiscount = Math.min(rawSubtotal, automaticDiscount + manualExtraDiscount);

      // 1. Hitung ulang subtotal, pajak, service charge, ongkir, dan total secara otoritatif di server
      const serverPricing = calculateOrderTotals(
        resolvedOrderItems.map((ri) => ({ price: ri.unitPrice, qty: ri.qty })),
        {
          discount: authoritativeDiscount,
          taxRate: settings?.taxRate ?? 0,
          serviceChargeRate: settings?.serviceCharge ?? 0,
          includeTax: settings?.includeTax ?? false,
          deliveryFee: rawDeliveryFee
        }
      );
      const numSubtotal = serverPricing.subtotal;
      const safeDiscount = serverPricing.discount;
      const numTax = serverPricing.tax;
      const numService = serverPricing.serviceCharge;
      const safeTotal = serverPricing.total;

      // FASE 2 + TAHAP 3: Validasi ketat Reservation & dpApplied — JANGAN PERNAH percaya req.body.dpApplied!
      let linkedReservationId: number | null = (req.body as any)?.reservationId ? Number((req.body as any).reservationId) : null;
      let dpAppliedAmount = 0;

      if (validatedTableId && tenantId) {
        const placeholderOrder = await tx.order.findFirst({
          where: {
            tenantId,
            tableId: validatedTableId,
            status: 'Pending',
            subtotal: 0,
            reservationId: { not: null }
          }
        });
        if (placeholderOrder) {
          linkedReservationId = linkedReservationId || placeholderOrder.reservationId;
          dpAppliedAmount = Math.max(0, Number(placeholderOrder.dpApplied) || 0);
          await tx.order.delete({ where: { id: placeholderOrder.id } });
        }
      }

      if (linkedReservationId && tenantId) {
        const resCheck = await tx.reservation.findFirst({
          where: { id: linkedReservationId, tenantId }
        });
        if (!resCheck) {
          throw createHttpError(404, 'Reservasi tidak ditemukan atau bukan milik tenant ini.', 'RESERVATION_NOT_FOUND');
        }
        if (resCheck.dpRefundStatus === 'REFUNDED' || resCheck.dpRefundStatus === 'FORFEITED') {
          dpAppliedAmount = 0;
        } else if (resCheck.dpRefundStatus === 'NONE') {
          dpAppliedAmount = Math.max(0, Number(resCheck.dpAmount) || 0);
        } else if (resCheck.dpRefundStatus === 'CREDITED_TO_ORDER') {
          // Hanya warisi DP bila memang berasal dari placeholder check-in yang baru dilebur di atas
          dpAppliedAmount = Math.min(dpAppliedAmount, Math.max(0, Number(resCheck.dpAmount) || 0));
        }

        await tx.reservation.update({
          where: { id: resCheck.id },
          data: {
            status: isActuallyPaid ? 'Lunas' : 'Checked-In',
            checkedInAt: resCheck.checkedInAt || new Date(),
            dpRefundStatus: dpAppliedAmount > 0 ? 'CREDITED_TO_ORDER' : resCheck.dpRefundStatus
          }
        });
      }

      if (validatedTableId && tenantId) {
        await tx.table.updateMany({
          where: { id: validatedTableId, tenantId },
          data: { status: isActuallyPaid ? 'AVAILABLE' : 'OCCUPIED' }
        });
      }

      let order: any = null;
      let currentOrderNumber = orderNumber;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          order = await tx.order.create({
            data: {
              tenantId,
              outletId,
              orderNumber: currentOrderNumber,
              customerName: customerName || 'Pelanggan',
              customerPhone,
              customerId: finalCustomerId,
              tableId: validatedTableId,
              joinedTableIds: formattedJoinedTableIds,
              reservationId: linkedReservationId,
              dpApplied: dpAppliedAmount,
              voucherId: validatedVoucherId,
              pointsUsed: ptsUsed,
              userId,
              subtotal: numSubtotal,
              discount: safeDiscount,
              tax: numTax,
              serviceCharge: numService,
              deliveryFee: serverPricing.deliveryFee,
              deliveryAddress: sanitizedDeliveryAddress,
              deliveryNotes: sanitizedDeliveryNotes,
              courierType: normalizedCourierType,
              courierName: sanitizedCourierName,
              courierPhone: sanitizedCourierPhone,
              deliveryStatus: isDeliveryOrder ? 'PENDING' : null,
              trackingCode,
              total: safeTotal,
              orderType: resolvedOrderType,
              paymentMethod: isActuallyPaid ? normalizedPm : (isDeferredPayment ? normalizedPm : null),
              status: isActuallyPaid ? 'Paid' : 'Pending',
              kdsStatus: (isActuallyPaid && shouldAutoServe) ? 'Served' : 'Pending',
              servedAt: (isActuallyPaid && shouldAutoServe) ? nowPaid : null,
              paidAt: nowPaid,

              items: {
                create: resolvedOrderItems.map((ri) => {
                  const item = ri.rawItem;
                  const itemKds = ((isActuallyPaid && shouldAutoServe) || ri.stationTarget === 'NONE') ? 'Served' : 'Pending';
                  return {
                    tenantId,
                    outletId,
                    productId: ri.productId,
                    qty: ri.qty,
                    price: ri.unitPrice,
                    buyPrice: ri.buyPrice,
                    subtotal: ri.subtotal,
                    notes: item.notes,
                    stationTarget: ri.stationTarget,
                    kdsStatus: itemKds,
                    servedAt: itemKds === 'Served' ? (nowPaid || new Date()) : null,
                    uomName: item.uomName || null,
                    uomRatio: item.uomRatio ? Number(item.uomRatio) : null,
                    priceTierName: item.priceTierName || null
                  };
                })
              }
            },
            include: { items: true, table: true, voucher: true }
          });
          break;
        } catch (err: any) {
          if (err.code === 'P2002' && attempt < 2) {
            const randSuffix = Math.floor(1000 + Math.random() * 9000);
            currentOrderNumber = `ORD-${Date.now().toString().slice(-6)}-${randSuffix}`;
            continue;
          }
          throw err;
        }
      }

      // 2. Kurangi Stok secara Atomik (anti-TOCTOU) menggunakan currentOrderNumber yang pasti sah
      const allowBufferMode = settings?.allowSaleWhenOutOfStock !== false;

      for (const ri of resolvedOrderItems) {
        const item = ri.rawItem;
        const recipes = await tx.recipeItem.findMany({
          where: { productId: ri.productId }
        });
        const hasRecipe = recipes.length > 0;

        if (!hasRecipe) {
          if (!allowBufferMode) {
            const prodUpd = await tx.product.updateMany({
              where: tenantId
                ? { id: ri.productId, tenantId, stock: { gte: ri.qty } }
                : { id: ri.productId, stock: { gte: ri.qty } },
              data: { stock: { decrement: ri.qty } }
            });
            if (prodUpd.count === 0) {
              const dbProd = productMap.get(ri.productId);
              throw createHttpError(400, `Stok produk "${dbProd?.name || ri.productId}" tidak mencukupi (tersisa: ${dbProd?.stock ?? 0}, dibutuhkan: ${ri.qty})`, 'INSUFFICIENT_STOCK');
            }
          } else {
            await tx.product.updateMany({
              where: tenantId ? { id: ri.productId, tenantId } : { id: ri.productId },
              data: { stock: { decrement: ri.qty } }
            });
          }
        } else {
          for (const recipe of recipes) {
            const used = recipe.qtyPerServing * ri.qty;
            if (!allowBufferMode) {
              const ingUpd = await tx.ingredient.updateMany({
                where: tenantId
                  ? { id: recipe.ingredientId, tenantId, stock: { gte: used } }
                  : { id: recipe.ingredientId, stock: { gte: used } },
                data: { stock: { decrement: used } }
              });
              if (ingUpd.count === 0) {
                const currentIng = await tx.ingredient.findFirst({
                  where: tenantId ? { id: recipe.ingredientId, tenantId } : { id: recipe.ingredientId },
                  select: { stock: true, name: true }
                });
                throw createHttpError(400, `Stok bahan baku "${currentIng?.name || recipe.ingredientId}" tidak mencukupi (sisa: ${currentIng?.stock ?? 0}, dibutuhkan: ${used})`, 'INSUFFICIENT_STOCK');
              }
            } else {
              await tx.ingredient.updateMany({
                where: tenantId ? { id: recipe.ingredientId, tenantId } : { id: recipe.ingredientId },
                data: { stock: { decrement: used } }
              });
            }
            await tx.ingredientLog.create({
              data: {
                tenantId: tenantId || null,
                outletId: outletId || null,
                ingredientId: recipe.ingredientId,
                change: -used,
                type: 'Produksi',
                description: `Order ${currentOrderNumber}`,
                referenceId: currentOrderNumber
              }
            });
          }
        }

        // Kurangi stok bahan baku modifier/addon berbayar jika ada
        await deductModifierIngredients(tx, item, tenantId, outletId, currentOrderNumber, 'POS');
      }

      // 3. Loyalty Points (menggunakan safeTotal dan currentOrderNumber)
      if (finalCustomerId) {
        if (ptsUsed > 0) {
          await processLoyaltyRedemption(tx, finalCustomerId, ptsUsed, currentOrderNumber, tenantId);
        }

        if (isActuallyPaid) {
          await processLoyaltyEarnings(tx, finalCustomerId, safeTotal, currentOrderNumber, tenantId);
        }
      }

      // 4. Piutang (gunakan net tagihan = safeTotal - dpAppliedAmount)
      if (isActuallyPaid && paymentMethod === 'Piutang') {
        if (!finalCustomerId) {
          throw createHttpError(400, 'Pelanggan (Member) wajib dipilih untuk transaksi Piutang');
        }
        const netDebtAmount = Math.max(0, safeTotal - dpAppliedAmount);
        await tx.debt.create({
          data: {
            tenantId: tenantId || null,
            customerId: finalCustomerId,
            orderId: order.id,
            amount: netDebtAmount,
            remaining: netDebtAmount,
            status: netDebtAmount === 0 ? 'Lunas' : 'Belum Lunas',
            dueDate: req.body.dueDate ? new Date(req.body.dueDate) : new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
            notes: req.body.debtNotes || null
          }
        });
      }

      return order;
    });

    // Emit real-time event â€” HANYA ke tenant terkait (tidak global)
    if (result.tenantId) {
      emitToTenant(result.tenantId, 'order:new', {
        orderId: result.id,
        orderNumber: result.orderNumber,
        tableId: result.tableId,
        joinedTableIds: result.joinedTableIds,
        tableNo: (result as any).table?.tableNo || null,
        type: 'POS'
      });
    }

    // Auto-print tiket dapur & bar (fire-and-forget)
    const settingsPrint = result.tenantId ? await prisma.settings.findFirst({ where: { tenantId: result.tenantId } }) : null;
    if (settingsPrint && (settingsPrint.autoPrintKitchen || settingsPrint.autoPrintKDS || settingsPrint.autoPrintBar)) {
      const fullOrder = await prisma.order.findFirst({
        where: result.tenantId ? { id: result.id, tenantId: result.tenantId } : { id: result.id },
        include: { items: { include: { product: { include: { category: true } } } }, table: true, user: { select: { name: true, username: true } } }
      });
      if (fullOrder) {
        await enrichOrderWithJoinedTables(fullOrder, prisma);
        if (settingsPrint.autoPrintKitchen || settingsPrint.autoPrintKDS) {
          PrinterService.printKitchenTicket(fullOrder, settingsPrint).catch(e => console.error('[Printer KDS Kitchen]', e.message));
        }
        if (settingsPrint.autoPrintBar) {
          PrinterService.printBarTicket(fullOrder, settingsPrint).catch(e => console.error('[Printer Bar]', e.message));
        }
      }
    }

    // Trigger kirim WhatsApp e-Receipt otomatis jika pesanan berstatus lunas
    if (isPaid && result.tenantId) {
      whatsAppTriggerService.triggerOrderReceipt(result.id, result.tenantId).catch(err => {
        console.warn('[WhatsApp Trigger] Gagal trigger e-Receipt:', err.message);
      });
    }

    res.status(201).json({ message: 'Order berhasil dibuat', order: result });
  } catch (error: any) {
    console.error('Create Order Error:', error);
    const statusCode = error?.statusCode || 500;
    res.status(statusCode).json({
      error: error?.statusCode ? error.message : 'Terjadi kesalahan saat memproses pesanan',
      ...(error?.code ? { code: error.code } : {})
    });
  }
});

// PATCH Payment (Membayar order yang pending, mendukung satu atau beberapa ID dipisah koma)
router.patch('/:id/payment', authenticateToken, requirePermission('pos.create'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { paymentMethod, discount } = req.body;

    const idStr = typeof id === 'string' ? id : '';
    const ids = Array.from(new Set(idStr.split(',').map((item: string) => Number(item.trim())).filter((num: number) => Number.isInteger(num) && num > 0)));

    if (ids.length === 0) {
      return res.status(400).json({ error: 'ID order tidak valid' });
    }

    const user = (req as any).user;
    const tenantId = (req as any).tenantId || user?.tenantId || (req.headers['x-tenant-id'] as string) || null;
    let outletId = user?.outletId || null;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia.', code: 'MISSING_TENANT_CONTEXT' });
    }

    const canApplyDiscount = hasOrderPermission(user, 'pos.discount');

    // Proteksi Shift Kasir Wajib Aktif untuk pelunasan pembayaran tagihan
    const activeShift = await prisma.shift.findFirst({
      where: {
        status: { in: ['Open', 'OPEN'] },
        tenantId
      }
    });
    if (!activeShift) {
      return res.status(400).json({
        error: 'Shift kasir belum dibuka. Harap buka shift kasir terlebih dahulu sebelum memproses pelunasan pembayaran.',
        shiftRequired: true
      });
    }

    const requestedDiscount = discount !== undefined ? Math.max(0, Number(discount) || 0) : undefined;

    // Jalankan dalam $transaction agar konsisten (atomic)
    const result = await prisma.$transaction(async (tx) => {
      if (!outletId && tenantId) {
        const firstOutlet = await tx.outlet.findFirst({
          where: { tenantId, status: 'ACTIVE' },
          select: { id: true }
        });
        outletId = firstOutlet?.id || null;
      }

      // Ambil data semua order milik tenant & pastikan SEMUA berstatus Pending
      const orders = await tx.order.findMany({
        where: {
          id: { in: ids },
          tenantId
        },
        include: { items: true }
      });

      if (orders.length !== ids.length) {
        throw createHttpError(404, 'Satu atau lebih order tidak ditemukan pada tenant ini.', 'ORDER_NOT_FOUND');
      }

      const nonPending = orders.find((o) => o.status !== 'Pending');
      if (nonPending) {
        throw createHttpError(400, `Pesanan #${nonPending.orderNumber} tidak dapat dilunasi karena berstatus "${nonPending.status}" (wajib Pending).`, 'ORDER_NOT_PENDING');
      }

      const updatedOrders = [];
      const paidNow = new Date();
      const effectiveTenantId = orders[0]?.tenantId || tenantId;
      const settings = effectiveTenantId ? await tx.settings.findFirst({ where: { tenantId: effectiveTenantId } }) : null;
      const hasAnyTable = orders.some(o => Boolean(o.tableId));
      const shouldAutoServe = !hasAnyTable && (!settings || (settings as any).autoCompleteKDSOnPay || (settings as any).enableKDS === false);

      // Validasi kepemilikan Customer jika disertakan
      let finalCustomerId = req.body.customerId ? Number(req.body.customerId) : (orders[0]?.customerId || null);
      if (finalCustomerId) {
        const custCheck = await tx.customer.findFirst({ where: { id: finalCustomerId, tenantId: effectiveTenantId } });
        if (!custCheck) {
          throw createHttpError(404, 'Pelanggan tidak ditemukan pada tenant ini.', 'CUSTOMER_NOT_FOUND');
        }
      } else if (req.body.customerPhone) {
        const cleanPhone = String(req.body.customerPhone).trim();
        let cust = await tx.customer.findFirst({
          where: { phone: cleanPhone, tenantId: effectiveTenantId }
        });
        if (!cust && req.body.customerName) {
          cust = await tx.customer.create({
            data: {
              tenantId: effectiveTenantId,
              name: String(req.body.customerName).trim(),
              phone: cleanPhone,
              points: 0,
              tier: 'Bronze',
              totalSpent: 0
            }
          });
        }
        if (cust) {
          finalCustomerId = cust.id;
        }
      }

      // Hitung total subtotal gabungan semua order yang dibayar
      const combinedSubtotal = orders.reduce((sum, o) => sum + Number(o.subtotal || 0), 0);

      // Validasi & terapkan voucher secara ketat (anti-reuse pada multi-order batch!)
      let resolvedVoucherId: number | null = null;
      let serverVoucherDiscount = 0;
      const vId = req.body.voucherId ? Number(req.body.voucherId) : null;
      if (vId) {
        // Hanya lewati increment bila ini single-order payment dan voucher memang sudah terikat pada order tsb
        const skipInc = orders.length === 1 && orders[0].voucherId === vId;
        const vResult = await validateAndApplyVoucherInTx(tx, effectiveTenantId, vId, combinedSubtotal, skipInc);
        resolvedVoucherId = vResult.voucher.id;
        serverVoucherDiscount = vResult.voucherDiscount;
      }

      const ptsUsed = Math.max(0, Math.floor(Number(req.body.pointsUsed) || Number(req.body.pointsRedeemed) || 0));
      const pointValue = Number(settings?.loyaltyPointValue || 0);
      const loyaltyPointsDiscount = finalCustomerId && ptsUsed > 0 && pointValue > 0 ? Math.round(ptsUsed * pointValue) : 0;

      // Hitung diskon otoritatif (cek izin pos.discount untuk tambahan diskon manual baru)
      const existingOrderDiscountSum = orders.reduce((sum, o) => sum + Number(o.discount || 0), 0);
      const automaticDiscount = serverVoucherDiscount + loyaltyPointsDiscount;
      let totalValidatedDiscount: number;
      if (requestedDiscount !== undefined) {
        const extraManual = Math.max(0, requestedDiscount - Math.max(automaticDiscount, existingOrderDiscountSum));
        if (extraManual > 0 && !canApplyDiscount) {
          throw createHttpError(403, 'Akses Ditolak: Anda tidak memiliki izin memberikan diskon manual (pos.discount).', 'FORBIDDEN_DISCOUNT');
        }
        totalValidatedDiscount = Math.min(combinedSubtotal, Math.max(automaticDiscount, requestedDiscount));
      } else {
        totalValidatedDiscount = Math.min(combinedSubtotal, Math.max(existingOrderDiscountSum, automaticDiscount));
      }

      if (finalCustomerId && ptsUsed > 0) {
        await processLoyaltyRedemption(tx, finalCustomerId, ptsUsed, orders[0].orderNumber, effectiveTenantId);
      }

      let remainingDiscount = totalValidatedDiscount;

      for (let i = 0; i < orders.length; i++) {
        const o = orders[i];
        const oSub = Number(o.subtotal || 0);

        let orderDiscount = 0;
        if (orders.length === 1) {
          orderDiscount = totalValidatedDiscount;
        } else if (combinedSubtotal > 0 && totalValidatedDiscount > 0) {
          orderDiscount = i < orders.length - 1
            ? Math.floor(totalValidatedDiscount * (oSub / combinedSubtotal))
            : remainingDiscount;
        }
        remainingDiscount = Math.max(0, remainingDiscount - orderDiscount);

        // Hitung ulang total secara OTORITATIF di server (pertahankan deliveryFee jika order Delivery!)
        const orderDeliveryFee = o.orderType === 'Delivery' ? Math.max(0, Number(o.deliveryFee || 0)) : 0;
        const recalculated = calculateOrderTotals(
          [{ price: oSub, qty: 1 }],
          {
            discount: orderDiscount,
            taxRate: settings?.taxRate ?? 0,
            serviceChargeRate: settings?.serviceCharge ?? 0,
            includeTax: settings?.includeTax ?? false,
            deliveryFee: orderDeliveryFee
          }
        );

        const updateData: any = {
          status: 'Paid',
          paymentMethod,
          paidAt: paidNow,
          discount: recalculated.discount,
          tax: recalculated.tax,
          serviceCharge: recalculated.serviceCharge,
          deliveryFee: orderDeliveryFee,
          total: recalculated.total
        };
        if (req.body?.markDelivered === true && o.orderType === 'Delivery') {
          updateData.deliveryStatus = 'DELIVERED';
          updateData.deliveredAt = o.deliveredAt || paidNow;
        }
        if (req.body?.courierName !== undefined && o.orderType === 'Delivery') {
          updateData.courierName = String(req.body.courierName || '').trim() || null;
        }
        if (req.body?.courierPhone !== undefined && o.orderType === 'Delivery') {
          updateData.courierPhone = String(req.body.courierPhone || '').trim() || null;
        }
        if (resolvedVoucherId && i === 0) {
          updateData.voucherId = resolvedVoucherId;
        }
        if (ptsUsed > 0 && i === 0) {
          updateData.pointsUsed = ptsUsed;
        }
        if (shouldAutoServe) {
          updateData.kdsStatus = 'Served';
          updateData.servedAt = paidNow;
        }
        if (finalCustomerId) updateData.customerId = finalCustomerId;

        // Atomic conditional updateMany (anti concurrent double-payment)
        const claimed = await tx.order.updateMany({
          where: { id: o.id, tenantId: effectiveTenantId, status: 'Pending' },
          data: updateData
        });
        if (claimed.count === 0) {
          throw createHttpError(409, `Pesanan #${o.orderNumber} sudah diproses oleh sesi lain secara bersamaan.`, 'ORDER_ALREADY_PAID');
        }

        const updated = await tx.order.findFirst({ where: { id: o.id, tenantId: effectiveTenantId } });
        if (!updated) throw createHttpError(404, 'Order tidak ditemukan setelah update.');

        // Piutang (net setelah dikurangi dpApplied terverifikasi)
        if (paymentMethod === 'Piutang') {
          if (!finalCustomerId) {
            throw createHttpError(400, 'Pelanggan (Member) wajib dipilih untuk transaksi Piutang');
          }
          const netDebt = Math.max(0, Number(updated.total) - Number(updated.dpApplied || 0));
          await tx.debt.create({
            data: {
              tenantId: effectiveTenantId,
              customerId: finalCustomerId,
              orderId: updated.id,
              amount: netDebt,
              remaining: netDebt,
              status: netDebt === 0 ? 'Lunas' : 'Belum Lunas',
              dueDate: req.body.dueDate ? new Date(req.body.dueDate) : new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
              notes: req.body.debtNotes || null
            }
          });
        }

        updatedOrders.push(updated);

        // Poin loyalitas dicatat per masing-masing order berdasarkan total otoritatif server
        if (finalCustomerId) {
          await processLoyaltyEarnings(tx, finalCustomerId, updated.total, updated.orderNumber, effectiveTenantId);
        }
      }

      // Auto-release table status (AVAILABLE) & tandai reservasi Lunas jika order terkait reservasi
      for (const ord of updatedOrders) {
        if (ord.reservationId) {
          await tx.reservation.updateMany({
            where: { id: ord.reservationId, tenantId: effectiveTenantId },
            data: { status: 'Lunas', dpRefundStatus: ord.dpApplied > 0 ? 'CREDITED_TO_ORDER' : undefined }
          });
        }
        if (ord.tableId) {
          const remainingActive = await tx.order.count({
            where: {
              tenantId: effectiveTenantId,
              tableId: ord.tableId,
              status: 'Pending',
              id: { notIn: updatedOrders.map((u: any) => u.id) }
            }
          });
          if (remainingActive === 0) {
            await tx.table.updateMany({
              where: { id: ord.tableId, tenantId: effectiveTenantId },
              data: { status: 'AVAILABLE' }
            });
          }
        }
      }

      return updatedOrders;
    });

    // Emit hanya ke tenant terkait & ke tracking live pelanggan jika ada trackingCode
    const { emitToTracking } = require('../index');
    const targetTenantId = result[0]?.tenantId || tenantId;
    if (targetTenantId) {
      emitToTenant(targetTenantId, 'order:paid', { orderIds: result.map((o: any) => o.id) });
    }
    for (const ord of result) {
      if (ord.tableId && targetTenantId) {
        emitToTenant(targetTenantId, 'table:update', { tableId: ord.tableId });
      }
      if (ord.trackingCode) {
        emitToTracking(ord.trackingCode, 'payment:success', {
          status: ord.status,
          paymentStatus: 'PAID',
          paymentMethod: ord.paymentMethod,
          paidAt: ord.paidAt,
          deliveryStatus: ord.deliveryStatus,
          deliveredAt: ord.deliveredAt
        });
      }
    }

    // Auto-print struk (fire-and-forget) â€” pakai settings tenant yang benar
    const paySettings = targetTenantId ? await prisma.settings.findFirst({ where: { tenantId: targetTenantId } }) : null;
    if (paySettings?.autoPrintReceipt && result.length > 0) {
      const fullOrder = await prisma.order.findFirst({
        where: targetTenantId ? { id: result[0].id, tenantId: targetTenantId } : { id: result[0].id },
        include: { items: { include: { product: { include: { category: true } } } }, table: true, user: { select: { name: true } }, customer: true }
      });
      if (fullOrder) {
        await enrichOrderWithJoinedTables(fullOrder, prisma);
        PrinterService.printReceipt(fullOrder, paySettings).catch(e => console.error('[Printer Receipt]', e.message));
      }
    }

    // Trigger kirim WhatsApp e-Receipt otomatis untuk pesanan yang lunas
    if (targetTenantId) {
      for (const ord of result) {
        whatsAppTriggerService.triggerOrderReceipt(ord.id, targetTenantId).catch(err => {
          console.warn('[WhatsApp Trigger] Gagal trigger e-Receipt on pay:', err.message);
        });
      }
    }

    res.json({ message: 'Pembayaran berhasil dikonfirmasi', orders: result });
  } catch (error: any) {
    console.error('Payment Error:', error);
    const statusCode = error?.statusCode || 500;
    res.status(statusCode).json({
      error: error.message || 'Gagal memproses pembayaran',
      ...(error?.code ? { code: error.code } : {})
    });
  }
});

// PATCH Void Order (Membatalkan pesanan dan mengembalikan stok secara ATOMIK anti-TOCTOU)
router.patch('/:id/void', authenticateToken, requirePermission('pos.void'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const orderId = Number(id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ error: 'ID pesanan tidak valid.', code: 'INVALID_ORDER_ID' });
    }
    const user = (req as any).user;
    const tenantId = (req as any).tenantId || user?.tenantId || (req.headers['x-tenant-id'] as string) || null;
    if (!tenantId && !user?.isPlatformAdmin) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    // Pindahkan pengecekan & klaim status Void KE DALAM $transaction (Anti-TOCTOU double restock!)
    const orderData = await prisma.$transaction(async (tx) => {
      const existingOrder = await tx.order.findFirst({
        where: tenantId ? { id: orderId, tenantId } : { id: orderId },
        include: { items: true }
      });
      if (!existingOrder) {
        throw createHttpError(404, 'Order tidak ditemukan', 'ORDER_NOT_FOUND');
      }

      const voidTenantId = existingOrder.tenantId || tenantId;

      // 1. Atomic conditional claim: hanya 1 request yang dapat mengubah status menjadi Void
      const claimed = await tx.order.updateMany({
        where: voidTenantId
          ? { id: orderId, tenantId: voidTenantId, status: { not: 'Void' } }
          : { id: orderId, status: { not: 'Void' } },
        data: { status: 'Void', kdsStatus: 'Cancelled' }
      });

      if (claimed.count === 0) {
        throw createHttpError(400, 'Order ini sudah dibatalkan sebelumnya', 'ORDER_ALREADY_VOID');
      }

      await tx.orderItem.updateMany({
        where: { orderId },
        data: { kdsStatus: 'Cancelled' }
      });

      // 2. Kembalikan stok bahan baku berdasarkan catatan aktual IngredientLog (snapshot produksi) jika ada,
      //    agar perubahan resep setelah order dibuat tidak menyebabkan drift stok!
      const prodLogWhere: any = {
        referenceId: existingOrder.orderNumber,
        type: 'Produksi'
      };
      if (voidTenantId) prodLogWhere.tenantId = voidTenantId;
      const recordedProdLogs = await tx.ingredientLog.findMany({ where: prodLogWhere });

      const recipeProdLogs = recordedProdLogs.filter(l => !(l.description || '').includes('Modifier:'));
      const modifierProdLogs = recordedProdLogs.filter(l => (l.description || '').includes('Modifier:'));

      // Kembalikan stok produk Simple Mode (yang tidak memiliki resep)
      for (const item of existingOrder.items) {
        const recipes = await tx.recipeItem.findMany({ where: { productId: item.productId } });
        const hasRecipe = recipes.length > 0;

        if (!hasRecipe) {
          await tx.product.updateMany({
            where: voidTenantId ? { id: item.productId, tenantId: voidTenantId } : { id: item.productId },
            data: { stock: { increment: item.qty } }
          });
        } else if (recipeProdLogs.length === 0) {
          // Fallback bila order lama tidak memiliki log Produksi
          for (const recipe of recipes) {
            const restored = recipe.qtyPerServing * item.qty;
            await tx.ingredient.updateMany({
              where: voidTenantId ? { id: recipe.ingredientId, tenantId: voidTenantId } : { id: recipe.ingredientId },
              data: { stock: { increment: restored } }
            });
            await tx.ingredientLog.create({
              data: {
                tenantId: existingOrder.tenantId || null,
                outletId: existingOrder.outletId || null,
                ingredientId: recipe.ingredientId,
                change: restored,
                type: 'Void',
                description: `Void Order #${existingOrder.orderNumber}`,
                referenceId: existingOrder.orderNumber
              }
            });
          }
        }
      }

      // Kembalikan bahan baku resep dari snapshot IngredientLog aktual
      for (const pLog of recipeProdLogs) {
        const restoreAmount = Math.abs(pLog.change);
        if (restoreAmount <= 0) continue;
        await tx.ingredient.updateMany({
          where: voidTenantId ? { id: pLog.ingredientId, tenantId: voidTenantId } : { id: pLog.ingredientId },
          data: { stock: { increment: restoreAmount } }
        });
        await tx.ingredientLog.create({
          data: {
            tenantId: existingOrder.tenantId || null,
            outletId: existingOrder.outletId || null,
            ingredientId: pLog.ingredientId,
            change: restoreAmount,
            type: 'Void',
            description: `Void Order #${existingOrder.orderNumber}`,
            referenceId: existingOrder.orderNumber
          }
        });
      }

      // Kembalikan bahan baku modifier/addon berbayar dari IngredientLog aktual
      for (const mLog of modifierProdLogs) {
        const restoreAmount = Math.abs(mLog.change);
        if (restoreAmount <= 0) continue;
        await tx.ingredient.updateMany({
          where: voidTenantId ? { id: mLog.ingredientId, tenantId: voidTenantId } : { id: mLog.ingredientId },
          data: { stock: { increment: restoreAmount } }
        });
        await tx.ingredientLog.create({
          data: {
            tenantId: existingOrder.tenantId || null,
            outletId: existingOrder.outletId || null,
            ingredientId: mLog.ingredientId,
            change: restoreAmount,
            type: 'Void',
            description: `Void Modifier #${existingOrder.orderNumber}`,
            referenceId: existingOrder.orderNumber
          }
        });
      }

      // 3. Kembalikan kuota Voucher jika order memakai voucher
      if (existingOrder.voucherId) {
        await tx.voucher.updateMany({
          where: voidTenantId
            ? { id: existingOrder.voucherId, tenantId: voidTenantId, usedCount: { gt: 0 } }
            : { id: existingOrder.voucherId, usedCount: { gt: 0 } },
          data: { usedCount: { decrement: 1 } }
        });
      }

      // 4. Batalkan Piutang (Debt) terkait order ini jika ada
      await tx.debt.updateMany({
        where: voidTenantId
          ? { orderId: existingOrder.id, tenantId: voidTenantId, status: { not: 'Dibatalkan' } }
          : { orderId: existingOrder.id, status: { not: 'Dibatalkan' } },
        data: { status: 'Dibatalkan', remaining: 0 }
      });

      // 5. Pulihkan status Reservasi & kredit DP jika order terkait reservasi
      if (existingOrder.reservationId && voidTenantId) {
        const linkedResv = await tx.reservation.findFirst({
          where: { id: existingOrder.reservationId, tenantId: voidTenantId }
        });
        if (linkedResv) {
          const restoredResvStatus = Number(linkedResv.dpAmount || 0) > 0 ? 'DP Dibayar' : 'Confirmed';
          await tx.reservation.updateMany({
            where: { id: linkedResv.id, tenantId: voidTenantId },
            data: {
              status: restoredResvStatus,
              dpRefundStatus: linkedResv.dpRefundStatus === 'CREDITED_TO_ORDER' ? 'NONE' : linkedResv.dpRefundStatus
            }
          });
        }
      }

      // 6. Batalkan Poin Loyalitas
      if (existingOrder.customerId) {
        const settings = voidTenantId ? await tx.settings.findFirst({ where: { tenantId: voidTenantId } }) : null;
        const silverThreshold = settings ? settings.loyaltySilverThreshold : 1000000;
        const goldThreshold = settings ? settings.loyaltyGoldThreshold : 3000000;

        const custScopeWhere: any = { id: existingOrder.customerId };
        if (voidTenantId) custScopeWhere.tenantId = voidTenantId;

        const earnLog = await tx.pointLog.findFirst({
          where: {
            customerId: existingOrder.customerId,
            type: 'Earn',
            description: { contains: `Order #${existingOrder.orderNumber}` }
          }
        });

        if (earnLog) {
          const cust = await tx.customer.findFirst({ where: custScopeWhere });
          if (cust) {
            const newPoints = cust.points - earnLog.points;
            const newTotalSpent = Math.max(0, cust.totalSpent - existingOrder.total);

            let newTier = 'Bronze';
            if (newTotalSpent >= goldThreshold) newTier = 'Gold';
            else if (newTotalSpent >= silverThreshold) newTier = 'Silver';

            await tx.customer.updateMany({
              where: custScopeWhere,
              data: { points: newPoints, totalSpent: newTotalSpent, tier: newTier }
            });

            await tx.pointLog.create({
              data: {
                tenantId: voidTenantId || null,
                customerId: existingOrder.customerId,
                points: -earnLog.points,
                type: 'Refund',
                description: `Void Order #${existingOrder.orderNumber}: Penarikan poin belanja`
              }
            });
          }
        }

        const redeemLog = await tx.pointLog.findFirst({
          where: {
            customerId: existingOrder.customerId,
            type: 'Redeem',
            description: { contains: `Order #${existingOrder.orderNumber}` }
          }
        });

        if (redeemLog) {
          const cust = await tx.customer.findFirst({ where: custScopeWhere });
          if (cust) {
            const refundPoints = Math.abs(redeemLog.points);
            await tx.customer.updateMany({
              where: custScopeWhere,
              data: { points: cust.points + refundPoints }
            });

            await tx.pointLog.create({
              data: {
                tenantId: voidTenantId || null,
                customerId: existingOrder.customerId,
                points: refundPoints,
                type: 'Refund',
                description: `Void Order #${existingOrder.orderNumber}: Pengembalian poin diskon`
              }
            });
          }
        }
      }

      // 7. Auto-release status Meja jika tidak ada order aktif lain
      if (existingOrder.tableId) {
        const otherActiveOrders = await tx.order.count({
          where: {
            ...(voidTenantId ? { tenantId: voidTenantId } : {}),
            tableId: existingOrder.tableId,
            status: 'Pending',
            id: { not: orderId }
          }
        });
        if (otherActiveOrders === 0) {
          await tx.table.updateMany({
            where: voidTenantId ? { id: existingOrder.tableId, tenantId: voidTenantId } : { id: existingOrder.tableId },
            data: { status: 'AVAILABLE' }
          });
        }
      }

      return existingOrder;
    });

    // Emit hanya ke tenant terkait
    if (orderData.tenantId) {
      emitToTenant(orderData.tenantId, 'order:void', { orderId, orderNumber: orderData.orderNumber });
    }
    if (orderData.tableId && orderData.tenantId) {
      emitToTenant(orderData.tenantId, 'table:update', { tableId: orderData.tableId });
    }

    // Audit Log: Order Void
    await AuditLogger.log({
      action: 'ORDER_VOID',
      resource: 'ORDER',
      resourceId: String(orderData.id),
      description: `Void pesanan #${orderData.orderNumber} senilai Rp ${orderData.total?.toLocaleString('id-ID') || 0}.`,
      oldValue: { status: orderData.status, total: orderData.total, orderNumber: orderData.orderNumber },
      newValue: { status: 'Void' },
      severity: 'CRITICAL'
    }, req);

    res.json({ message: 'Order berhasil dibatalkan dan stok telah dikembalikan' });
  } catch (error: any) {
    console.error('Void Error:', error);
    const statusCode = error?.statusCode || 500;
    res.status(statusCode).json({
      error: error?.statusCode ? error.message : 'Gagal membatalkan pesanan',
      ...(error?.code ? { code: error.code } : {})
    });
  }
});

// POST Split Order (Pecah bill meja)
router.post('/split', authenticateToken, requirePermission('pos.create'), async (req: Request, res: Response) => {
  try {
    const { tableId, splitItems } = req.body;
    const userId = (req as any).user.id;
    const numTableId = Number(tableId);

    if (!Number.isInteger(numTableId) || numTableId <= 0 || !splitItems || !Array.isArray(splitItems) || splitItems.length === 0) {
      return res.status(400).json({ error: 'Parameter tableId dan splitItems tidak valid' });
    }

    // Validasi qtyToMove > 0 & deduplikasi berdasarkan orderItemId agar tidak bisa split ganda
    const dedupMap = new Map<number, number>();
    for (const entry of splitItems) {
      const oiId = Number(entry?.orderItemId);
      const qMove = Number(entry?.qtyToMove);
      if (!Number.isInteger(oiId) || oiId <= 0 || !Number.isInteger(qMove) || qMove < 1) {
        return res.status(400).json({ error: 'orderItemId dan qtyToMove harus bilangan bulat positif (>= 1).', code: 'INVALID_SPLIT_QTY' });
      }
      dedupMap.set(oiId, (dedupMap.get(oiId) || 0) + qMove);
    }

    const user = (req as any).user;
    const tenantIdForSplit = user?.tenantId || (req as any).tenantId || null;
    if (!tenantIdForSplit) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }
    const settings = await prisma.settings.findFirst({ where: { tenantId: tenantIdForSplit } });
    const taxRate = settings?.taxRate ?? 0;
    const serviceChargeRate = settings?.serviceCharge ?? 0;
    const includeTax = settings?.includeTax ?? false;

    const result = await prisma.$transaction(async (tx) => {
      const orderNumber = await generateOrderNumber(tenantIdForSplit);

      const firstActiveOrder = await tx.order.findFirst({
        where: {
          tableId: numTableId,
          status: 'Pending',
          tenantId: tenantIdForSplit
        },
        orderBy: { id: 'asc' }
      });

      if (!firstActiveOrder) {
        throw createHttpError(404, 'Tidak ada pesanan aktif di meja ini');
      }

      const newOrder = await tx.order.create({
        data: {
          tenantId: firstActiveOrder.tenantId || null,
          outletId: firstActiveOrder.outletId || null,
          orderNumber,
          customerName: firstActiveOrder.customerName || 'Pelanggan Split',
          customerPhone: firstActiveOrder.customerPhone,
          customerId: firstActiveOrder.customerId,
          tableId: numTableId,
          userId,
          subtotal: 0,
          discount: 0,
          tax: 0,
          serviceCharge: 0,
          total: 0,
          status: 'Pending',
          kdsStatus: firstActiveOrder.kdsStatus
        }
      });

      let newSubtotal = 0;
      const originalParentDiscounts = new Map<number, number>();

      // 2. Pindahkan item (terdeduplikasi, validasi kepemilikan tenant & asal meja!)
      for (const [orderItemId, qtyToMove] of dedupMap.entries()) {
        const item = await tx.orderItem.findFirst({
          where: {
            id: orderItemId,
            order: { tenantId: tenantIdForSplit }
          },
          include: { order: true }
        });

        if (!item || item.order.tenantId !== tenantIdForSplit) {
          throw createHttpError(404, `Item dengan ID ${orderItemId} tidak ditemukan atau bukan milik tenant ini`);
        }
        if (item.order.tableId !== numTableId) {
          throw createHttpError(400, `Item dengan ID ${orderItemId} tidak berasal dari meja yang diminta.`);
        }
        if (item.order.status !== 'Pending') {
          throw createHttpError(400, `Order ${item.order.orderNumber} tidak aktif (Pending)`);
        }
        if (qtyToMove > item.qty) {
          throw createHttpError(400, `Kuantitas split (${qtyToMove}) melebihi kuantitas item (${item.qty})`);
        }

        if (!originalParentDiscounts.has(item.orderId)) {
          originalParentDiscounts.set(item.orderId, item.order.discount || 0);
        }

        newSubtotal += item.price * qtyToMove;

        if (qtyToMove === item.qty) {
          await tx.orderItem.update({
            where: { id: item.id },
            data: { orderId: newOrder.id }
          });
        } else {
          await tx.orderItem.update({
            where: { id: item.id },
            data: {
              qty: item.qty - qtyToMove,
              subtotal: item.price * (item.qty - qtyToMove)
            }
          });

          // Salin metadata KDS (stationTarget, kdsStatus, servedAt) & UOM/tier ke item pecahan baru
          await tx.orderItem.create({
            data: {
              tenantId: firstActiveOrder.tenantId || null,
              outletId: firstActiveOrder.outletId || null,
              orderId: newOrder.id,
              productId: item.productId,
              qty: qtyToMove,
              price: item.price,
              buyPrice: item.buyPrice,
              subtotal: item.price * qtyToMove,
              notes: item.notes,
              stationTarget: item.stationTarget,
              kdsStatus: item.kdsStatus,
              servedAt: item.servedAt,
              uomName: item.uomName,
              uomRatio: item.uomRatio,
              priceTierName: item.priceTierName
            }
          });
        }
      }

      // 3. Hitung ulang total untuk order-order asal (hormati includeTax & wariskan reservationId/dpApplied bila parent kosong)
      const allParentOrders = await tx.order.findMany({
        where: { tableId: numTableId, tenantId: tenantIdForSplit, status: 'Pending', id: { not: newOrder.id } },
        include: { items: true }
      });

      let totalDiscountTransferred = 0;
      let transferredReservationId: number | null = null;
      let transferredDpApplied = 0;

      for (const parent of allParentOrders) {
        const originalDiscount = originalParentDiscounts.get(parent.id) || 0;

        if (parent.items.length === 0) {
          totalDiscountTransferred += originalDiscount;
          if (parent.reservationId && !transferredReservationId) {
            transferredReservationId = parent.reservationId;
          }
          if (Number(parent.dpApplied || 0) > 0) {
            transferredDpApplied += Number(parent.dpApplied);
          }
          await tx.order.delete({ where: { id: parent.id } });
        } else {
          const sub = parent.items.reduce((sum, i) => sum + i.subtotal, 0);
          const originalSub = parent.subtotal > 0 ? parent.subtotal : sub;
          const proportionalDiscount = originalSub > 0
            ? Math.floor(originalDiscount * (sub / originalSub))
            : originalDiscount;

          const parentPricing = calculateOrderTotals(
            [{ price: sub, qty: 1 }],
            { discount: proportionalDiscount, taxRate, serviceChargeRate, includeTax }
          );

          await tx.order.update({
            where: { id: parent.id },
            data: {
              subtotal: parentPricing.subtotal,
              discount: parentPricing.discount,
              tax: parentPricing.tax,
              serviceCharge: parentPricing.serviceCharge,
              total: parentPricing.total
            }
          });

          totalDiscountTransferred += Math.max(0, originalDiscount - proportionalDiscount);
        }
      }

      // 4. Hitung total akhir newOrder menggunakan calculateOrderTotals (menghormati includeTax)
      const newOrderPricing = calculateOrderTotals(
        [{ price: newSubtotal, qty: 1 }],
        { discount: totalDiscountTransferred, taxRate, serviceChargeRate, includeTax }
      );

      const finalNewOrder = await tx.order.update({
        where: { id: newOrder.id },
        data: {
          subtotal: newOrderPricing.subtotal,
          discount: newOrderPricing.discount,
          tax: newOrderPricing.tax,
          serviceCharge: newOrderPricing.serviceCharge,
          total: newOrderPricing.total,
          ...(transferredReservationId ? { reservationId: transferredReservationId } : {}),
          ...(transferredDpApplied > 0 ? { dpApplied: transferredDpApplied } : {})
        },
        include: { items: true }
      });

      return finalNewOrder;
    });

    res.status(201).json(result);
  } catch (error: any) {
    console.error('Split Order Error:', error);
    const statusCode = error?.statusCode || 500;
    res.status(statusCode).json({ error: error.message || 'Gagal membagi pesanan' });
  }
});

// POST Move Table (Pindah Meja)
router.post('/move-table', authenticateToken, requirePermission('pos.create'), async (req: Request, res: Response) => {
  try {
    const { sourceTableId, targetTableId } = req.body;
    if (!sourceTableId || !targetTableId) {
      return res.status(400).json({ error: 'Parameter sourceTableId dan targetTableId wajib diisi' });
    }

    const sId = Number(sourceTableId);
    const tId = Number(targetTableId);

    if (sId === tId) {
      return res.status(400).json({ error: 'Meja asal dan meja tujuan tidak boleh sama' });
    }

    const user = (req as any).user;
    const moveTenantId = user?.tenantId || (req.headers['x-tenant-id'] as string) || null;
    if (!moveTenantId && !user?.isPlatformAdmin) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    // Validasi kepemilikan meja asal dan meja tujuan (Anti-IDOR)
    if (moveTenantId) {
      const [sourceTable, targetTable] = await Promise.all([
        prisma.table.findFirst({ where: { id: sId, tenantId: moveTenantId, deletedAt: null } }),
        prisma.table.findFirst({ where: { id: tId, tenantId: moveTenantId, deletedAt: null } })
      ]);
      if (!sourceTable || !targetTable) {
        return res.status(404).json({ error: 'Meja asal atau meja tujuan tidak ditemukan atau bukan milik tenant ini' });
      }
    }

    // 1. Pastikan meja tujuan aktif & kosong (terisolasi ke tenant aktif ini)
    const allActiveOrders = await prisma.order.findMany({
      where: {
        ...(moveTenantId ? { tenantId: moveTenantId } : {}),
        OR: [
          { status: 'Pending' },
          {
            status: 'Paid',
            kdsStatus: { in: ['Pending', 'Cooking', 'Ready'] }
          }
        ]
      },
      select: { id: true, tableId: true, joinedTableIds: true, tenantId: true }
    });

    const isTargetOccupied = allActiveOrders.some(o => {
      if (o.tableId === tId) return true;
      if (o.joinedTableIds) {
        try {
          const ids = typeof o.joinedTableIds === 'string' ? JSON.parse(o.joinedTableIds) : o.joinedTableIds;
          if (Array.isArray(ids) && ids.map(Number).includes(tId)) return true;
        } catch (e) { }
      }
      return false;
    });

    if (isTargetOccupied) {
      return res.status(400).json({ error: 'Meja tujuan sudah terisi pesanan aktif. Silakan gunakan fitur Gabung Meja.' });
    }

    // 2. Cari semua order aktif di meja asal (baik sebagai tableId utama ataupun joinedTableIds)
    const sourceActiveOrders = allActiveOrders.filter(o => {
      if (o.tableId === sId) return true;
      if (o.joinedTableIds) {
        try {
          const ids = typeof o.joinedTableIds === 'string' ? JSON.parse(o.joinedTableIds) : o.joinedTableIds;
          if (Array.isArray(ids) && ids.map(Number).includes(sId)) return true;
        } catch (e) { }
      }
      return false;
    });

    if (sourceActiveOrders.length === 0) {
      return res.status(400).json({ error: 'Tidak ada pesanan aktif di meja asal' });
    }

    // 3. Pindahkan order ke meja tujuan & sinkronkan Table.status secara atomik
    await prisma.$transaction(async (tx) => {
      for (const o of sourceActiveOrders) {
        if (o.tableId === sId) {
          await tx.order.update({
            where: { id: o.id },
            data: { tableId: tId }
          });
        } else if (o.joinedTableIds) {
          try {
            let ids = typeof o.joinedTableIds === 'string' ? JSON.parse(o.joinedTableIds) : o.joinedTableIds;
            if (Array.isArray(ids)) {
              ids = ids.map((id: any) => Number(id) === sId ? tId : Number(id));
              await tx.order.update({
                where: { id: o.id },
                data: { joinedTableIds: JSON.stringify(ids) }
              });
            }
          } catch (e) { }
        }
      }
      if (moveTenantId) {
        await tx.table.updateMany({ where: { id: sId, tenantId: moveTenantId }, data: { status: 'AVAILABLE' } });
        await tx.table.updateMany({ where: { id: tId, tenantId: moveTenantId }, data: { status: 'OCCUPIED' } });
      }
    });

    // Emit hanya ke tenant terkait
    if (moveTenantId) {
      emitToTenant(moveTenantId, 'order:new', { message: 'Table moved', sourceTableId: sId, targetTableId: tId });
      emitToTenant(moveTenantId, 'order:paid', { sourceTableId: sId, targetTableId: tId });
      emitToTenant(moveTenantId, 'kds:statusChanged', { message: 'Table moved KDS' });
    }

    res.json({ message: 'Meja berhasil dipindahkan', movedCount: sourceActiveOrders.length });
  } catch (error: any) {
    console.error('Move Table Error:', error);
    res.status(500).json({ error: error.message || 'Gagal memindahkan meja' });
  }
});

// POST Merge Table (Gabung Meja)
router.post('/merge-table', authenticateToken, requirePermission('pos.create'), async (req: Request, res: Response) => {
  try {
    const { sourceTableId, targetTableId } = req.body;
    if (!sourceTableId || !targetTableId) {
      return res.status(400).json({ error: 'Parameter sourceTableId dan targetTableId wajib diisi' });
    }

    const sId = Number(sourceTableId);
    const tId = Number(targetTableId);

    if (sId === tId) {
      return res.status(400).json({ error: 'Meja asal dan meja tujuan tidak boleh sama' });
    }

    const user = (req as any).user;
    const mergeTenantId = user?.tenantId || (req.headers['x-tenant-id'] as string) || null;
    if (!mergeTenantId && !user?.isPlatformAdmin) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    // Validasi kepemilikan meja asal dan meja tujuan (Anti-IDOR)
    if (mergeTenantId) {
      const [sourceTable, targetTable] = await Promise.all([
        prisma.table.findFirst({ where: { id: sId, tenantId: mergeTenantId, deletedAt: null } }),
        prisma.table.findFirst({ where: { id: tId, tenantId: mergeTenantId, deletedAt: null } })
      ]);
      if (!sourceTable || !targetTable) {
        return res.status(404).json({ error: 'Meja asal atau meja tujuan tidak ditemukan atau bukan milik tenant ini' });
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      // Cari semua order aktif milik tenant ini
      const allActiveOrders = await tx.order.findMany({
        where: {
          ...(mergeTenantId ? { tenantId: mergeTenantId } : {}),
          OR: [
            { status: 'Pending' },
            {
              status: 'Paid',
              kdsStatus: { in: ['Pending', 'Cooking', 'Ready'] }
            }
          ]
        },
        include: { items: true }
      });

      // Cari order aktif di meja asal
      const sourceActiveOrders = allActiveOrders.filter(o => {
        if (o.tableId === sId) return true;
        if (o.joinedTableIds) {
          try {
            const ids = typeof o.joinedTableIds === 'string' ? JSON.parse(o.joinedTableIds) : o.joinedTableIds;
            if (Array.isArray(ids) && ids.map(Number).includes(sId)) return true;
          } catch (e) { }
        }
        return false;
      });

      if (sourceActiveOrders.length === 0) {
        throw new Error('Tidak ada pesanan aktif di meja asal');
      }

      // Cari order aktif di meja tujuan
      const targetActiveOrders = allActiveOrders.filter(o => {
        if (o.tableId === tId) return true;
        if (o.joinedTableIds) {
          try {
            const ids = typeof o.joinedTableIds === 'string' ? JSON.parse(o.joinedTableIds) : o.joinedTableIds;
            if (Array.isArray(ids) && ids.map(Number).includes(tId)) return true;
          } catch (e) { }
        }
        return false;
      });

      // Jika meja tujuan kosong, lakukan pindah meja
      if (targetActiveOrders.length === 0) {
        for (const o of sourceActiveOrders) {
          if (o.tableId === sId) {
            await tx.order.update({
              where: { id: o.id },
              data: { tableId: tId }
            });
          }
        }
        if (mergeTenantId) {
          await tx.table.updateMany({ where: { id: sId, tenantId: mergeTenantId }, data: { status: 'AVAILABLE' } });
          await tx.table.updateMany({ where: { id: tId, tenantId: mergeTenantId }, data: { status: 'OCCUPIED' } });
        }
        return { type: 'move', count: sourceActiveOrders.length };
      }

      // Jika meja tujuan juga ada pesanan, gabungkan & sinkronkan status meja
      await tx.order.updateMany({
        where: { id: { in: sourceActiveOrders.map(o => o.id) } },
        data: { tableId: tId }
      });
      if (mergeTenantId) {
        await tx.table.updateMany({ where: { id: sId, tenantId: mergeTenantId }, data: { status: 'AVAILABLE' } });
        await tx.table.updateMany({ where: { id: tId, tenantId: mergeTenantId }, data: { status: 'OCCUPIED' } });
      }

      return { type: 'merge', count: sourceActiveOrders.length };
    });

    // Emit hanya ke tenant terkait
    if (mergeTenantId) {
      emitToTenant(mergeTenantId, 'order:new', { message: 'Table merged', sourceTableId: sId, targetTableId: tId });
      emitToTenant(mergeTenantId, 'order:paid', { sourceTableId: sId, targetTableId: tId });
      emitToTenant(mergeTenantId, 'kds:statusChanged', { message: 'Table merged KDS' });
    }

    res.json({
      message: result.type === 'move' ? 'Meja berhasil dipindahkan' : 'Meja berhasil digabungkan',
      type: result.type
    });
  } catch (error: any) {
    console.error('Merge Table Error:', error);
    res.status(500).json({ error: error.message || 'Gagal menggabungkan meja' });
  }
});


// PATCH /api/orders/:id/delivery-status (Update status kurir & pengantaran)
router.patch('/:id/delivery-status', authenticateToken, requirePermission('pos.create'), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = user?.tenantId || (req as any).tenantId;
    if (!tenantId && !user?.isPlatformAdmin) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }
    const orderId = Number(req.params.id);
    const {
      deliveryStatus,
      courierType,
      courierName,
      courierPhone,
      deliveryAddress,
      deliveryNotes,
      deliveryFee
    } = req.body;

    const existing = await prisma.order.findFirst({
      where: tenantId ? { id: orderId, tenantId } : { id: orderId }
    });

    if (!existing) {
      return res.status(404).json({ error: 'Pesanan tidak ditemukan' });
    }

    const ALLOWED_DELIVERY_STATUSES = new Set(['PENDING', 'COOKING', 'READY', 'ON_DELIVERY', 'DELIVERED']);
    if (deliveryStatus !== undefined && !ALLOWED_DELIVERY_STATUSES.has(String(deliveryStatus).toUpperCase())) {
      return res.status(400).json({ error: 'Status pengantaran tidak valid.', code: 'INVALID_DELIVERY_STATUS' });
    }

    const updateData: any = {
      ...(deliveryStatus ? { deliveryStatus: String(deliveryStatus).toUpperCase() } : {}),
      ...(courierType !== undefined ? { courierType: String(courierType).toUpperCase() === 'EXTERNAL' ? 'EXTERNAL' : 'INTERNAL' } : {}),
      ...(courierName !== undefined ? { courierName: String(courierName || '').trim() || null } : {}),
      ...(courierPhone !== undefined ? { courierPhone: String(courierPhone || '').trim() || null } : {}),
      ...(deliveryAddress !== undefined ? { deliveryAddress: String(deliveryAddress || '').trim() || null } : {}),
      ...(deliveryNotes !== undefined ? { deliveryNotes: String(deliveryNotes || '').trim() || null } : {}),
      ...(String(deliveryStatus || '').toUpperCase() === 'DELIVERED' ? { deliveredAt: existing.deliveredAt || new Date() } : {})
    };

    let feeChanged = false;
    if (deliveryFee !== undefined && deliveryFee !== null && String(deliveryFee).trim() !== '') {
      const parsedNewFee = Math.round(Number(deliveryFee));
      if (!Number.isFinite(parsedNewFee) || parsedNewFee < 0 || parsedNewFee > 10000000) {
        return res.status(400).json({ error: 'Nominal ongkir tidak valid (harus 0 s/d 10.000.000).', code: 'INVALID_DELIVERY_FEE' });
      }
      const oldFee = Math.max(0, Number(existing.deliveryFee || 0));
      if (parsedNewFee !== oldFee) {
        if (existing.status !== 'Pending') {
          return res.status(400).json({
            error: 'Ongkir tidak dapat diubah setelah pesanan berstatus Lunas atau Void.',
            code: 'CANNOT_EDIT_PAID_DELIVERY_FEE'
          });
        }
        const baseMenuTotal = Math.max(0, Number(existing.total || 0) - oldFee);
        updateData.deliveryFee = parsedNewFee;
        updateData.total = baseMenuTotal + parsedNewFee;
        feeChanged = true;
      }
    }

    const updated = await prisma.order.update({
      where: { id: orderId },
      data: updateData,
      include: {
        items: { include: { product: { select: { id: true, name: true, imageUrl: true } } } },
        customer: { select: { id: true, name: true, phone: true } },
        user: { select: { name: true, username: true } }
      }
    });

    if (feeChanged) {
      await AuditLogger.log({
        tenantId: existing.tenantId,
        action: 'DELIVERY_FEE_ADJUSTED',
        resource: 'ORDER',
        resourceId: String(updated.id),
        description: `Penyesuaian ongkir pesanan #${updated.orderNumber}: Rp ${Number(existing.deliveryFee || 0).toLocaleString('id-ID')} -> Rp ${Number(updated.deliveryFee || 0).toLocaleString('id-ID')} (Total baru: Rp ${Number(updated.total || 0).toLocaleString('id-ID')})`,
        oldValue: { deliveryFee: existing.deliveryFee, total: existing.total },
        newValue: { deliveryFee: updated.deliveryFee, total: updated.total },
        severity: 'WARNING'
      }, req);
    }

    const { emitToTenant, emitToTracking } = require('../index');
    if (updated.tenantId) {
      emitToTenant(updated.tenantId, 'order:delivery_updated', updated);
    }
    if (updated.trackingCode) {
      emitToTracking(updated.trackingCode, 'tracking:updated', {
        deliveryStatus: updated.deliveryStatus,
        courierType: updated.courierType,
        courierName: updated.courierName,
        courierPhone: updated.courierPhone,
        deliveryAddress: updated.deliveryAddress,
        deliveryNotes: updated.deliveryNotes,
        deliveryFee: updated.deliveryFee,
        total: updated.total,
        deliveredAt: updated.deliveredAt
      });
    }

    return res.json({ success: true, order: updated });
  } catch (err: any) {
    console.error('[Patch Delivery Status Error]:', err);
    return res.status(500).json({ error: 'Gagal memperbarui status pengantaran' });
  }
});

export default router;
