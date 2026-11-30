import prisma from '../db';
import { Router, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { authenticateToken, AuthRequest } from '../middlewares/authMiddleware';
import { getLocalDateRange, getCustomDateRange, getTodayDateStr } from '../utils/dateHelper';
import { TenantContext } from '../utils/tenantContext';
import { aiMenuOptimizerService } from '../services/AiMenuOptimizerService';

const router = Router();

// Helper untuk multi-tenant scoping
function getTenantId(req: Request): string | undefined {
  const user = (req as AuthRequest).user;
  return user?.tenantId || TenantContext.getTenantId() || (req.headers['x-tenant-id'] as string) || (req.query.tenantId as string);
}

/**
 * Fail-CLOSED: selalu membutuhkan tenantId. Jika undefined → throw error.
 * Mencegah full table scan lintas tenant saat context hilang.
 */
function tenantWhere(tenantId: string | undefined): { tenantId: string } {
  if (!tenantId) throw new Error('MISSING_TENANT_ID: Analytics query requires tenant context');
  return { tenantId };
}

/**
 * Guard helper — return 400 jika tenantId tidak ada.
 * Gunakan di awal setiap route handler sebelum query DB.
 */
function requireTenantId(req: Request, res: Response): string | null {
  const tenantId = getTenantId(req);
  if (!tenantId) {
    res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    return null;
  }
  return tenantId;
}

// Router-level fail-closed guard: all analytics endpoints require authentication & tenant context
router.use(authenticateToken);
router.use((req: Request, res: Response, next) => {
  const tenantId = getTenantId(req);
  if (!tenantId) {
    return res.status(400).json({ 
      error: 'Tenant context tidak tersedia. Silakan login ulang.', 
      code: 'MISSING_TENANT_CONTEXT' 
    });
  }
  next();
});

// Helper to group by date in local timezone (default WIB UTC+7)
function getPastDays(days: number, tzOffsetMinutes: number | string = -420) {
  let offset = -420;
  if (tzOffsetMinutes !== undefined && tzOffsetMinutes !== null && tzOffsetMinutes !== '') {
    const parsed = parseInt(String(tzOffsetMinutes), 10);
    if (!isNaN(parsed)) offset = parsed;
  }
  const result = [];
  const now = new Date();
  const localNow = new Date(now.getTime() - (offset * 60 * 1000));
  
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(localNow.getTime() - (i * 24 * 60 * 60 * 1000));
    const year = d.getUTCFullYear();
    const month = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    const dateStr = `${year}-${month}-${day}`;
    const { startUtc, endUtc } = getLocalDateRange(dateStr, offset);

    const tempDate = new Date(Date.UTC(year, d.getUTCMonth(), d.getUTCDate(), 12, 0, 0));
    const name = tempDate.toLocaleDateString('id-ID', { weekday: 'short', timeZone: 'UTC' });

    result.push({
      dateStr,
      startUtc,
      endUtc,
      name
    });
  }
  return result;
}

// Helper to classify food/div1 vs drink/div2 vs lainnya (netral / retail) per vertical
export function getCategoryGroup(prod: any, businessType: string = 'CAFE'): 'makanan' | 'minuman' | 'lainnya' {
  const target = (prod?.category?.printerTarget || '').toUpperCase();
  const cat = (prod?.category?.name || '').toLowerCase();
  const name = (prod?.name || '').toLowerCase();

  if (businessType === 'BENGKEL') {
    // Divisi 1: Jasa Servis & Mekanik
    if (
      cat.includes('jasa') || cat.includes('servis') || cat.includes('service') || 
      cat.includes('ongkos') || cat.includes('tune') || cat.includes('montir') ||
      name.includes('jasa') || name.includes('servis') || name.includes('ongkos') ||
      name.includes('tune up') || name.includes('ganti oli') || name.includes('stel')
    ) {
      return 'makanan'; // Memetakan ke Divisi 1 (Jasa)
    }

    // Divisi 2: Suku Cadang & Pelumas
    if (
      cat.includes('part') || cat.includes('sparepart') || cat.includes('oli') || 
      cat.includes('pelumas') || cat.includes('ban') || cat.includes('busi') ||
      cat.includes('kampas') || cat.includes('aki') || cat.includes('rantai') ||
      name.includes('oli') || name.includes('filter') || name.includes('busi') || 
      name.includes('kampas') || name.includes('ban') || name.includes('bearing') ||
      name.includes('roller') || name.includes('v-belt') || name.includes('aki')
    ) {
      return 'minuman'; // Memetakan ke Divisi 2 (Sparepart)
    }

    return 'lainnya'; // Divisi 3 (Aksesoris / Produk Tambahan)
  }

  if (businessType === 'RETAIL') {
    // Divisi 2: Grosir & Partai (Berdasarkan pack, dus, sak, karton)
    if (
      cat.includes('grosir') || cat.includes('partai') || cat.includes('dus') ||
      name.includes('dus') || name.includes('karton') || name.includes('sak') || 
      name.includes('ball') || name.includes('slop') || name.includes('karung')
    ) {
      return 'minuman'; // Memetakan ke Divisi 2 (Grosir)
    }

    // Divisi 3: Konsinyasi / Titipan
    if (cat.includes('titip') || cat.includes('konsinyasi') || cat.includes('netral')) {
      return 'lainnya';
    }

    return 'makanan'; // Memetakan ke Divisi 1 (Retail Eceran)
  }

  if (businessType === 'LAUNDRY') {
    // Divisi 1: Kiloan
    if (cat.includes('kilo') || name.includes('kilo') || name.includes('kg')) {
      return 'makanan';
    }
    // Divisi 2: Satuan & Dry Clean
    if (cat.includes('satuan') || cat.includes('dry') || cat.includes('bed cover') || name.includes('satuan') || name.includes('jas') || name.includes('sepatu')) {
      return 'minuman';
    }
    return 'lainnya';
  }

  if (businessType === 'RENTAL') {
    // Divisi 1: Sewa Busana
    if (cat.includes('baju') || cat.includes('busana') || cat.includes('gaun') || cat.includes('kebaya') || name.includes('sewa')) {
      return 'makanan';
    }
    // Divisi 2: Aksesoris & Rias
    if (cat.includes('aksesoris') || cat.includes('rias') || cat.includes('makeup') || name.includes('kalung') || name.includes('keris')) {
      return 'minuman';
    }
    return 'lainnya';
  }

  // --- DEFAULT CAFE / RESTO LOGIC ---
  // 1. Explicit Printer Target Priority
  if (target === 'BAR') return 'minuman';
  if (target === 'KITCHEN') return 'makanan';
  if (target === 'NONE' || target === 'CASHIER') return 'lainnya';

  // 2. Explicit Neutral / Retail Categories
  if (
    cat.includes('netral') || cat.includes('umum') || cat.includes('retail') ||
    cat.includes('titipan') || cat.includes('konsinyasi') || cat.includes('merchandise')
  ) {
    return 'lainnya';
  }

  // 3. Air Mineral / Kemasan Siap Saji (Unless explicitly assigned to BAR/KITCHEN)
  if (
    name.includes('air mineral') || name.includes('aqua') ||
    name.includes('minerale') || name.includes('cleo') ||
    name === 'mineral' || name === 'air putih' || cat.includes('air mineral')
  ) {
    return 'lainnya';
  }

  // 4. Drink Categories
  if (
    cat.includes('minum') || cat.includes('drink') || cat.includes('beverage') ||
    cat.includes('bevvies') || cat.includes('kopi') || cat.includes('coffee') ||
    cat.includes('tea') || cat.includes('teh') || cat.includes('jus') ||
    cat.includes('juice') || cat.includes('boba') || cat.includes('latte') ||
    cat.includes('mocktail') || cat.includes('float') || cat.includes('es ')
  ) return 'minuman';

  // 5. Food Categories
  if (
    cat.includes('makan') || cat.includes('food') || cat.includes('ramen') ||
    cat.includes('mie') || cat.includes('nasi') || cat.includes('salties') ||
    cat.includes('rice') || cat.includes('soup') || cat.includes('snack') ||
    cat.includes('dimsum') || cat.includes('bento') || cat.includes('dessert') ||
    cat.includes('pastry') || cat.includes('sweeties') || cat.includes('roti')
  ) return 'makanan';

  // 6. Name-based Classification
  if (
    name.includes('kopi') || name.includes('coffee') || name.includes('tea') ||
    name.includes('teh') || name.includes('jus') || name.includes('juice') ||
    name.includes('latte') || name.includes('espresso') || name.includes('susu') ||
    name.includes('ice') || name.includes('es ') || name.includes('drink') ||
    name.includes('sparkling') || name.includes('soda') || name.includes('softdrink')
  ) return 'minuman';

  return 'makanan';
}

// Helper to classify petty cash / expenses for profit sharing division
export function getExpenseDivision(cf: { category?: string; description?: string }, businessType: string = 'CAFE'): 'food' | 'drink' | 'shared_opex' {
  const cat = (cf.category || '').toLowerCase();
  const desc = (cf.description || '').toLowerCase();
  const text = `${cat} ${desc}`;

  if (businessType === 'BENGKEL') {
    // Divisi 1: Biaya operasional servis / pit
    if (text.includes('mekanik') || text.includes('pit') || text.includes('toolkit') || text.includes('alat bengkel')) {
      return 'food';
    }
    // Divisi 2: Belanja Suku Cadang & Pelumas
    if (text.includes('oli') || text.includes('sparepart') || text.includes('part') || text.includes('baut') || text.includes('carb cleaner') || text.includes('kurir')) {
      return 'drink';
    }
    return 'shared_opex';
  }

  if (businessType === 'RETAIL') {
    if (text.includes('grosir') || text.includes('dus') || text.includes('armada')) return 'drink';
    if (text.includes('kulakan') || text.includes('eceran')) return 'food';
    return 'shared_opex';
  }

  if (businessType === 'LAUNDRY') {
    if (text.includes('deterjen') || text.includes('parfum') || text.includes('pewangi')) return 'food';
    if (text.includes('dry clean') || text.includes('hanger') || text.includes('plastik')) return 'drink';
    return 'shared_opex';
  }

  // Kategori F&B eksplisit
  if (cat.includes('makanan') || cat.includes('dapur') || cat.includes('kitchen') || cat.includes('food')) return 'food';
  if (cat.includes('minuman') || cat.includes('bar') || cat.includes('drink') || cat.includes('beverage')) return 'drink';

  if (
    text.includes('minum') || text.includes('drink') || text.includes('bar') ||
    text.includes('kopi') || text.includes('coffee') || text.includes('susu') ||
    text.includes('syrup') || text.includes('sirup') || text.includes('teh') ||
    text.includes('tea') || text.includes('es batu') || text.includes('boba') ||
    text.includes('yakult') || text.includes('matcha') || text.includes('jus') ||
    text.includes('juice') || text.includes('beverage')
  ) {
    return 'drink';
  }

  if (
    text.includes('makan') || text.includes('food') || text.includes('dapur') ||
    text.includes('kitchen') || text.includes('bumbu') || text.includes('ayam') ||
    text.includes('daging') || text.includes('beef') || text.includes('ikan') ||
    text.includes('seafood') || text.includes('bawang') || text.includes('sayur') ||
    text.includes('mie') || text.includes('nasi') || text.includes('roti') ||
    text.includes('tepung') || text.includes('minyak') || text.includes('snack') ||
    text.includes('ramen') || text.includes('chashu') || text.includes('nori') ||
    text.includes('burger') || text.includes('pizza') || text.includes('pasta')
  ) {
    return 'food';
  }

  return 'shared_opex';
}

router.get('/sales-chart', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = getTenantId(req);
    const days = Number(req.query.days) || 7;
    const tzOffset = (req.query.tzOffset as string) || -420;
    const pastDays = getPastDays(days, tzOffset);
    const startDate = pastDays[0]?.startUtc || new Date();

    const orders = await prisma.order.findMany({
      where: {
        status: { not: 'Void' },
        createdAt: { gte: startDate },
        ...tenantWhere(tenantId)
      },
      select: { total: true, createdAt: true }
    });

    const chartData = pastDays.map(item => {
      const dailyOrders = orders.filter(o => 
        o.createdAt >= item.startUtc && o.createdAt <= item.endUtc
      );
      
      const totalSales = dailyOrders.reduce((sum, o) => sum + o.total, 0);
      
      return {
        name: item.name,
        date: item.dateStr,
        sales: totalSales
      };
    });

    res.json(chartData);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal memuat grafik penjualan' });
  }
});

router.get('/best-sellers', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = getTenantId(req);
    const orderItems = await prisma.orderItem.groupBy({
      by: ['productId'],
      where: tenantWhere(tenantId),
      _sum: {
        qty: true
      },
      orderBy: {
        _sum: {
          qty: 'desc'
        }
      },
      take: 20 // Take more to allow filtering out neutral products
    });

    const productIds = orderItems.map(item => item.productId);
    const products = await prisma.product.findMany({
      where: { 
        id: { in: productIds },
        ...tenantWhere(tenantId)
      }
    });

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { businessType: true }
    });
    const isCafe = !tenant?.businessType || tenant.businessType === 'CAFE';

    let bestSellers = orderItems
      .map(item => {
        const product = products.find(p => p.id === item.productId);
        const group = getCategoryGroup(product);
        return {
          id: item.productId,
          name: product?.name || 'Produk Dihapus',
          qty: item._sum.qty || 0,
          group
        };
      });

    if (isCafe) {
      const foodAndDrink = bestSellers.filter(item => item.group === 'makanan' || item.group === 'minuman');
      if (foodAndDrink.length > 0) {
        bestSellers = foodAndDrink;
      }
    }
    bestSellers = bestSellers.slice(0, 5);

    res.json(bestSellers);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal memuat best sellers' });
  }
});

router.get('/summary', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = getTenantId(req);
    const tzOffset = (req.query.tzOffset as string) || -420;
    const todayStr = getTodayDateStr(tzOffset);
    const { startUtc: todayStart, endUtc: todayEnd } = getLocalDateRange(todayStr, tzOffset);

    // 1. Fetch Today's Orders
    const todayOrders = await prisma.order.findMany({
      where: {
        status: { not: 'Void' },
        createdAt: { gte: todayStart, lte: todayEnd },
        ...tenantWhere(tenantId)
      },
      include: {
        items: {
          include: { product: true }
        }
      }
    });

    let totalRevenue = 0;
    let totalDeliveryFeeInternal = 0;
    let totalDeliveryFeeExternal = 0;
    let deliveryOrderCount = 0;
    let totalHpp = 0;
    let totalServiceTime = 0;
    let servedCount = 0;

    // Payment methods map
    const paymentMethods: Record<string, number> = {
      'Tunai': 0,
      'QRIS': 0,
      'Kartu': 0,
      'Split': 0
    };

    // Hourly sales map (Initialize hours 00:00 to 23:00)
    const hourlySalesMap: Record<string, number> = {};
    for (let h = 0; h < 24; h++) {
      const label = `${h.toString().padStart(2, '0')}:00`;
      hourlySalesMap[label] = 0;
    }

    let parsedOffset = -420;
    if (tzOffset !== undefined && tzOffset !== null && tzOffset !== '') {
      const parsed = parseInt(String(tzOffset), 10);
      if (!isNaN(parsed)) parsedOffset = parsed;
    }

    todayOrders.forEach(order => {
      const fee = order.orderType === 'Delivery' ? Math.max(0, Number(order.deliveryFee || 0)) : 0;
      const menuRevenue = Math.max(0, Number(order.total || 0) - fee);
      totalRevenue += menuRevenue;
      if (order.orderType === 'Delivery') {
        deliveryOrderCount += 1;
        if (String(order.courierType || '').toUpperCase() === 'EXTERNAL') {
          totalDeliveryFeeExternal += fee;
        } else {
          totalDeliveryFeeInternal += fee;
        }
      }
      
      // Calculate HPP
      order.items.forEach(item => {
        totalHpp += (item.buyPrice || 0) * item.qty;
      });

      // Calculate Service Time for Served orders (in minutes)
      if (order.kdsStatus === 'Served') {
        const diffMs = order.updatedAt.getTime() - order.createdAt.getTime();
        const diffMins = Math.max(1, Math.floor(diffMs / 60000));
        totalServiceTime += diffMins;
        servedCount++;
      }

      // Payment method breakdown
      if (order.paymentMethod) {
        let pm = order.paymentMethod.trim();
        if (pm.toLowerCase() === 'cash' || pm === 'Tunai') {
          pm = 'Tunai';
        } else if (pm.toLowerCase() === 'card' || pm === 'Kartu') {
          pm = 'Kartu';
        } else if (pm.startsWith('Split')) {
          pm = 'Split';
        }
        paymentMethods[pm] = (paymentMethods[pm] || 0) + order.total;
      }

      // Hourly sales breakdown in local timezone
      const orderLocalTime = new Date(order.createdAt.getTime() - (parsedOffset * 60 * 1000));
      const hour = orderLocalTime.getUTCHours();
      const hourLabel = `${hour.toString().padStart(2, '0')}:00`;
      hourlySalesMap[hourLabel] += order.total;
    });

    const totalProfit = totalRevenue - totalHpp;
    const totalTransactions = todayOrders.length;
    const avgServiceTime = servedCount > 0 ? Math.round(totalServiceTime / servedCount) : 0;

    // Format hourly sales for recharts
    const hourlySales = Object.entries(hourlySalesMap).map(([hour, sales]) => ({
      hour,
      sales
    })).sort((a, b) => a.hour.localeCompare(b.hour));

    // 2. Fetch Table Occupancy
    const totalTables = await prisma.table.count({
      where: tenantWhere(tenantId)
    });
    const activeUnpaidOrders = await prisma.order.findMany({
      where: {
        status: 'Pending',
        tableId: { not: null },
        ...tenantWhere(tenantId)
      },
      select: {
        tableId: true
      }
    });
    
    // Get unique table IDs that have pending orders
    const occupiedTableIds = new Set(activeUnpaidOrders.map(o => o.tableId));
    const occupiedTablesCount = occupiedTableIds.size;

    // 3. Fetch Low Stock Products
    const lowStockProducts = await prisma.product.findMany({
      where: {
        stock: { lte: 10 },
        status: 'Aktif',
        ...tenantWhere(tenantId)
      },
      select: {
        id: true,
        name: true,
        stock: true,
        imageUrl: true
      },
      take: 5,
      orderBy: {
        stock: 'asc'
      }
    });

    // 4. Fetch 5 Recent Transactions
    const recentTransactions = await prisma.order.findMany({
      where: tenantWhere(tenantId),
      take: 5,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        orderNumber: true,
        customerName: true,
        total: true,
        paymentMethod: true,
        status: true,
        createdAt: true
      }
    });

    // 5. Fetch 5 Recent Stock Mutations
    const recentStockLogs = await prisma.ingredientLog.findMany({
      where: tenantWhere(tenantId),
      take: 5,
      orderBy: { createdAt: 'desc' },
      include: {
        ingredient: {
          select: {
            name: true,
            unit: true
          }
        }
      }
    });

    // 6. Fetch Active Cashier Shift
    const activeShift = await prisma.shift.findFirst({
      where: { 
        status: { in: ['Open', 'OPEN'] },
        ...tenantWhere(tenantId)
      },
      include: {
        user: { select: { id: true, name: true, username: true, role: true } }
      }
    });

    // 7. Fetch Today's Crew on Duty (Live Attendances)
    const todayAttendances = await prisma.attendance.findMany({
      where: { 
        date: todayStr,
        ...tenantWhere(tenantId)
      },
      include: {
        user: { select: { id: true, name: true, username: true, role: true } }
      },
      orderBy: { clockIn: 'asc' }
    });

    // 8. Active Kitchen Orders in KDS
    const activeKitchenOrdersCount = await prisma.order.count({
      where: {
        status: { not: 'Void' },
        kdsStatus: { in: ['Pending', 'Cooking'] },
        createdAt: { gte: todayStart, lte: todayEnd },
        ...tenantWhere(tenantId)
      }
    });

    // 9. Daily Omzet Bonus Tier Calculation (FASE 1: Tanpa hardcode Rp 2.5 Juta — murni dari Settings per tenant)
    let activeTiers: any[] = [];
    const settings = await prisma.settings.findFirst({
      where: tenantWhere(tenantId)
    });
    if (settings?.dailyOmzetTiers) {
      try {
        const parsed = JSON.parse(settings.dailyOmzetTiers);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const sorted = [...parsed].sort((a: any, b: any) => {
            const aMin = Number(a.min ?? a.minOmzet ?? 0);
            const bMin = Number(b.min ?? b.minOmzet ?? 0);
            return aMin - bMin;
          });
          activeTiers = sorted;
        }
      } catch (e) {}
    }

    const isTargetConfigured = Boolean(settings?.enableDailyOmzetBonus) && activeTiers.length > 0;
    let currentTier: any = activeTiers[0] || null;
    let nextTier: any = activeTiers[0] || null;

    for (let i = 0; i < activeTiers.length; i++) {
      const t = activeTiers[i];
      const tMin = Number(t.min ?? t.minOmzet ?? 0);
      if (totalRevenue >= tMin) {
        currentTier = t;
        nextTier = activeTiers[i + 1] || null;
      }
    }

    const nextGoalAmount = isTargetConfigured && nextTier ? Number(nextTier.min ?? nextTier.minOmzet ?? 0) : null;
    const currentTierMin = isTargetConfigured && currentTier && totalRevenue >= Number(currentTier.min ?? currentTier.minOmzet ?? 0)
      ? Number(currentTier.min ?? currentTier.minOmzet ?? 0)
      : 0;
    const remainingToNext = nextGoalAmount ? Math.max(0, nextGoalAmount - totalRevenue) : 0;
    
    let progressPercent = isTargetConfigured ? 100 : 0;
    if (isTargetConfigured && nextGoalAmount && nextGoalAmount > currentTierMin) {
      const range = nextGoalAmount - currentTierMin;
      const progress = totalRevenue - currentTierMin;
      progressPercent = Math.min(100, Math.max(0, Math.round((progress / range) * 100)));
    }

    const omzetBonusTier = {
      configured: isTargetConfigured,
      enabled: Boolean(settings?.enableDailyOmzetBonus) && isTargetConfigured,
      currentBonus: isTargetConfigured && currentTier && totalRevenue >= Number(currentTier.min ?? currentTier.minOmzet ?? 0)
        ? Number(currentTier.bonus || 0)
        : 0,
      currentTierLabel: !isTargetConfigured
        ? 'Target Omzet Belum Diatur'
        : (currentTier && totalRevenue >= Number(currentTier.min ?? currentTier.minOmzet ?? 0))
          ? (currentTier.label || `Tier ≥ Rp ${(currentTierMin / 1000000).toFixed(1)} Juta`)
          : 'Menuju Target Tier 1',
      nextGoalAmount,
      remainingToNext,
      nextTierBonus: isTargetConfigured && nextTier ? Number(nextTier.bonus || 0) : 0,
      progressPercent
    };

    // 10. Cash vs Digital breakdown
    const totalCashRevenue = paymentMethods['Tunai'] || 0;
    const totalDigitalRevenue = (paymentMethods['QRIS'] || 0) + (paymentMethods['Kartu'] || 0) + (paymentMethods['Split'] || 0);

    // 11. Delivery Orders Summary (Surat Jalan - Retail & Toko Grosir)
    let deliveryOrdersSummary = { pending: 0, inTransit: 0, delivered: 0 };
    try {
      const [pendingDO, inTransitDO, deliveredDO] = await Promise.all([
        prisma.deliveryOrder.count({
          where: {
            status: { in: ['PENDING', 'LOADING'] },
            ...tenantWhere(tenantId)
          }
        }),
        prisma.deliveryOrder.count({
          where: {
            status: 'IN_TRANSIT',
            ...tenantWhere(tenantId)
          }
        }),
        prisma.deliveryOrder.count({
          where: {
            status: 'DELIVERED',
            deliveredAt: { gte: todayStart, lte: todayEnd },
            ...tenantWhere(tenantId)
          }
        })
      ]);
      deliveryOrdersSummary = { pending: pendingDO, inTransit: inTransitDO, delivered: deliveredDO };
    } catch (_) {}

    // 12. AR (Bon Tempo / Piutang Pelanggan) Summary
    let arSummary = { totalActive: 0, totalOverdue: 0, overdueCount: 0, activeCount: 0 };
    try {
      const unpaidDebts = await prisma.debt.findMany({
        where: {
          status: { not: 'Lunas' },
          ...tenantWhere(tenantId)
        },
        select: {
          amount: true,
          remaining: true,
          dueDate: true
        }
      });
      const nowDate = new Date();
      unpaidDebts.forEach(d => {
        const rem = Number(d.remaining ?? d.amount ?? 0);
        arSummary.totalActive += rem;
        arSummary.activeCount += 1;
        if (d.dueDate && new Date(d.dueDate) < nowDate) {
          arSummary.totalOverdue += rem;
          arSummary.overdueCount += 1;
        }
      });
    } catch (_) {}

    res.json({
      revenue: totalRevenue,
      menuRevenue: totalRevenue,
      deliveryFeeSummary: {
        deliveryOrderCount,
        internal: totalDeliveryFeeInternal,
        external: totalDeliveryFeeExternal,
        total: totalDeliveryFeeInternal + totalDeliveryFeeExternal,
        grossCollected: totalRevenue + totalDeliveryFeeInternal + totalDeliveryFeeExternal
      },
      profit: totalProfit,
      transactions: totalTransactions,
      averageServiceTime: avgServiceTime,
      paymentMethods,
      cashBreakdown: {
        cash: totalCashRevenue,
        digital: totalDigitalRevenue
      },
      hourlySales,
      tableOccupancy: {
        occupied: occupiedTablesCount,
        total: totalTables,
        percentage: totalTables > 0 ? Math.round((occupiedTablesCount / totalTables) * 100) : 0
      },
      lowStockProducts,
      recentTransactions,
      recentStockLogs,
      activeShift,
      crewOnDuty: todayAttendances,
      kitchenQueue: activeKitchenOrdersCount,
      omzetBonusTier,
      deliveryOrdersSummary,
      arSummary
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal memuat summary dashboard' });
  }
});

// GET Laporan Lengkap (Custom Date Range)
router.get('/reports', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = getTenantId(req);
    const { startDate, endDate, tzOffset } = req.query;
    
    const todayStr = getTodayDateStr(tzOffset as string || -420);
    const sStr = (startDate as string) || todayStr;
    const eStr = (endDate as string) || sStr;
    const { startUtc: start, endUtc: end } = getCustomDateRange(sStr, eStr, tzOffset as string || -420);

    // 1. Fetch Orders in range
    const orders = await prisma.order.findMany({
      where: {
        status: { not: 'Void' },
        createdAt: {
          gte: start,
          lte: end
        },
        ...tenantWhere(tenantId)
      },
      include: {
        items: {
          include: {
            product: {
              include: { category: true }
            }
          }
        }
      }
    });

    // 2. Fetch CashFlows in range
    const cashFlows = await prisma.cashFlow.findMany({
      where: {
        date: { gte: start, lte: end },
        ...tenantWhere(tenantId)
      }
    });

    let totalRevenue = 0;
    let totalDeliveryFeeInternal = 0;
    let totalDeliveryFeeExternal = 0;
    let deliveryOrderCount = 0;
    let totalHpp = 0;
    let totalDiscounts = 0;
    let totalTax = 0;
    let totalServiceCharge = 0;
    const transactionsCount = orders.length;

    const paymentMethods: Record<string, { count: number, amount: number }> = {
      'Tunai': { count: 0, amount: 0 },
      'QRIS': { count: 0, amount: 0 },
      'Kartu': { count: 0, amount: 0 },
      'Split': { count: 0, amount: 0 }
    };

    const categoryMap: Record<string, { qty: number, revenue: number }> = {};
    const productMap: Record<number, { name: string, category: string, group?: string, isNeutral?: boolean, qty: number, revenue: number, cost: number }> = {};

    let periodDineIn = 0;
    let periodTakeaway = 0;
    let periodDelivery = 0;
    let periodQrisTotal = 0;
    let periodQrisCount = 0;

    // Food vs Drink tracking objects
    const foodStats = { revenue: 0, qty: 0, cost: 0, profit: 0, margin: 0, percentage: 0 };
    const drinkStats = { revenue: 0, qty: 0, cost: 0, profit: 0, margin: 0, percentage: 0 };
    const otherStats = { revenue: 0, qty: 0, cost: 0, profit: 0, margin: 0, percentage: 0 };

    orders.forEach(order => {
      const fee = order.orderType === 'Delivery' ? Math.max(0, Number(order.deliveryFee || 0)) : 0;
      const menuRev = Math.max(0, Number(order.total || 0) - fee);
      totalRevenue += menuRev;
      totalDiscounts += order.discount;
      totalTax += order.tax;
      totalServiceCharge += order.serviceCharge;

      if (order.orderType === 'Delivery') {
        deliveryOrderCount += 1;
        if (String(order.courierType || '').toUpperCase() === 'EXTERNAL') {
          totalDeliveryFeeExternal += fee;
        } else {
          totalDeliveryFeeInternal += fee;
        }
        periodDelivery += menuRev;
      } else if (order.tableId !== null) {
        periodDineIn += menuRev;
      } else {
        periodTakeaway += menuRev;
      }

      // Payments breakdown
      let pm = order.paymentMethod || 'Tunai';
      pm = pm.trim();
      if (pm.toLowerCase() === 'cash' || pm === 'Tunai') {
        pm = 'Tunai';
      } else if (pm.toLowerCase() === 'card' || pm === 'Kartu') {
        pm = 'Kartu';
      } else if (pm.startsWith('Split')) {
        pm = 'Split';
      }

      if (!paymentMethods[pm]) {
        paymentMethods[pm] = { count: 0, amount: 0 };
      }
      paymentMethods[pm].count++;
      paymentMethods[pm].amount += order.total;

      if (pm === 'QRIS') {
        periodQrisTotal += order.total;
        periodQrisCount++;
      }

      // Items breakdown
      order.items.forEach(item => {
        const buyPrice = item.buyPrice || item.product?.buyPrice || 0;
        const itemCost = buyPrice * item.qty;
        totalHpp += itemCost;

        const group = getCategoryGroup(item.product);
        if (group === 'makanan') {
          foodStats.revenue += item.subtotal;
          foodStats.qty += item.qty;
          foodStats.cost += itemCost;
        } else if (group === 'minuman') {
          drinkStats.revenue += item.subtotal;
          drinkStats.qty += item.qty;
          drinkStats.cost += itemCost;
        } else {
          otherStats.revenue += item.subtotal;
          otherStats.qty += item.qty;
          otherStats.cost += itemCost;
        }

        // Category breakdown
        const catName = item.product?.category?.name || 'Lain-lain';
        if (!categoryMap[catName]) {
          categoryMap[catName] = { qty: 0, revenue: 0 };
        }
        categoryMap[catName].qty += item.qty;
        categoryMap[catName].revenue += item.subtotal;

        // Product breakdown
        const pId = item.productId;
        if (!productMap[pId]) {
          productMap[pId] = {
            name: item.product?.name || 'Produk Dihapus',
            category: catName,
            group,
            isNeutral: group === 'lainnya',
            qty: 0,
            revenue: 0,
            cost: 0
          };
        }
        productMap[pId].qty += item.qty;
        productMap[pId].revenue += item.subtotal;
        productMap[pId].cost += itemCost;
      });
    });

    const totalProfit = totalRevenue - totalHpp;

    // Calculate margins and percentages for Food vs Drink
    foodStats.profit = foodStats.revenue - foodStats.cost;
    foodStats.margin = foodStats.revenue > 0 ? Math.round((foodStats.profit / foodStats.revenue) * 100) : 0;
    foodStats.percentage = totalRevenue > 0 ? Math.round((foodStats.revenue / totalRevenue) * 100) : 0;

    drinkStats.profit = drinkStats.revenue - drinkStats.cost;
    drinkStats.margin = drinkStats.revenue > 0 ? Math.round((drinkStats.profit / drinkStats.revenue) * 100) : 0;
    drinkStats.percentage = totalRevenue > 0 ? Math.round((drinkStats.revenue / totalRevenue) * 100) : 0;

    otherStats.profit = otherStats.revenue - otherStats.cost;
    otherStats.margin = otherStats.revenue > 0 ? Math.round((otherStats.profit / otherStats.revenue) * 100) : 0;
    otherStats.percentage = totalRevenue > 0 ? Math.round((otherStats.revenue / totalRevenue) * 100) : 0;

    const categoryBreakdown = {
      food: foodStats,
      drink: drinkStats,
      other: otherStats
    };

    // Format category & product lists
    const categoriesReport = Object.entries(categoryMap).map(([name, data]) => ({
      name,
      qty: data.qty,
      revenue: data.revenue
    }));

    const productsReport = Object.entries(productMap).map(([id, data]) => {
      const profit = data.revenue - data.cost;
      const margin = data.revenue > 0 ? Math.round((profit / data.revenue) * 100) : 0;
      return {
        id: Number(id),
        name: data.name,
        category: data.category,
        group: data.group,
        isNeutral: data.isNeutral,
        qty: data.qty,
        revenue: data.revenue,
        cost: data.cost,
        profit,
        margin
      };
    }).sort((a, b) => b.qty - a.qty);

    // 2. Fetch Shifts in range (both closed and currently open shifts)
    const rawShifts = await prisma.shift.findMany({
      where: {
        OR: [
          {
            waktuTutup: {
              gte: start,
              lte: end
            }
          },
          {
            status: 'Open',
            waktuBuka: {
              gte: start,
              lte: end
            }
          }
        ],
        ...tenantWhere(tenantId)
      },
      include: {
        user: { select: { name: true } }
      },
      orderBy: { waktuBuka: 'desc' }
    });

    // Enrich shifts dengan perhitungan omzet kas dan non-tunai akurat dari transaksi
    const shifts = rawShifts.map(s => {
      const sStart = s.waktuBuka;
      const sEnd = s.waktuTutup || new Date();
      const inShift = (d: Date | null) => d != null && d >= sStart && d <= sEnd;
      const sOrders = orders.filter(o => inShift(o.paidAt ?? o.createdAt));
      
      let cash = 0;
      let nonCash = 0;
      sOrders.forEach(o => {
        const pm = (o.paymentMethod || '').trim().toLowerCase();
        if (pm === 'cash' || pm === 'tunai') {
          cash += o.total;
        } else if (pm.startsWith('split')) {
          const match = pm.match(/tunai\s+(?:rp)+\s*([\d\.]+)/i);
          const cAmt = match && match[1] ? Number(match[1].replace(/\./g, '')) || 0 : 0;
          cash += cAmt;
          nonCash += Math.max(0, o.total - cAmt);
        } else {
          nonCash += o.total;
        }
      });

      // Fallback rekonsiliasi jika tidak ada order tertaut tapi terdapat saldo sistem
      if (cash === 0 && (s.saldoSistem || 0) > (s.saldoAwal || 0)) {
        cash = Math.max(0, (s.saldoSistem || 0) - (s.saldoAwal || 0));
      }

      const sysBalance = s.saldoSistem !== null && s.saldoSistem !== undefined
        ? s.saldoSistem
        : (s.saldoAwal || 0) + cash;

      return {
        ...s,
        saldoSistem: sysBalance,
        cashSales: cash,
        nonCashSales: nonCash
      };
    });

    // 3. TODAY'S RECAP (Independent of filters)
    const { startUtc: todayStart, endUtc: todayEnd } = getLocalDateRange(todayStr, tzOffset as string || -420);

    const todayOrders = await prisma.order.findMany({
      where: {
        status: { not: 'Void' },
        createdAt: { gte: todayStart, lte: todayEnd },
        ...tenantWhere(tenantId)
      },
      include: {
        items: { include: { product: true } }
      }
    });

    let todayRevenue = 0;
    let todayQris = 0;
    let todayCashSales = 0;
    let todayQtySold = 0;

    todayOrders.forEach(o => {
      todayRevenue += o.total;
      if (o.paymentMethod === 'QRIS') todayQris += o.total;
      if (o.paymentMethod === 'Tunai' || o.paymentMethod === 'Cash') todayCashSales += o.total;
      o.items.forEach(item => {
        todayQtySold += item.qty;
      });
    });

    // Pending unpaid orders
    const pendingOrders = await prisma.order.findMany({
      where: { 
        status: 'Pending',
        ...tenantWhere(tenantId)
      }
    });
    const pendingBillsAmount = pendingOrders.reduce((sum, o) => sum + o.total, 0);
    const pendingBillsCount = pendingOrders.length;

    // Today's Petty cash
    const todayCashflows = await prisma.cashFlow.findMany({
      where: { 
        date: { gte: todayStart, lte: todayEnd },
        ...tenantWhere(tenantId)
      }
    });
    const todayExpenses = todayCashflows.filter(cf => cf.type === 'Pengeluaran').reduce((sum, cf) => sum + cf.amount, 0);
    const todayOtherIncomes = todayCashflows.filter(cf => cf.type === 'Pemasukan').reduce((sum, cf) => sum + cf.amount, 0);

    // Opening Cash of active shift
    const activeShift = await prisma.shift.findFirst({
      where: { 
        status: 'Open',
        ...tenantWhere(tenantId)
      }
    });
    const openingCash = activeShift?.saldoAwal || 0;
    const cashInDrawerEst = todayCashSales + openingCash - todayExpenses;

    const todayRecap = {
      revenue: todayRevenue,
      pendingAmount: pendingBillsAmount,
      pendingCount: pendingBillsCount,
      expenses: todayExpenses,
      cashInDrawer: cashInDrawerEst,
      qtySold: todayQtySold,
      otherIncomes: todayOtherIncomes,
      qris: todayQris
    };

    // 4. PERIOD RECAP (Calculated over selected range)
    const periodExpenses = cashFlows.filter(cf => cf.type === 'Pengeluaran').reduce((sum, cf) => sum + cf.amount, 0);
    const periodNetIncome = totalRevenue - totalHpp - periodExpenses;

    // Calculate revenue breakdown by category name
    const revenueBreakdown = {
      makanan: foodStats.revenue,
      minuman: drinkStats.revenue,
      dessert: (categoryMap['Dessert']?.revenue || 0) + (categoryMap['Pastry']?.revenue || 0) + (categoryMap['Sweeties']?.revenue || 0),
      other: otherStats.revenue
    };

    // Calculate Growth vs previous period
    const periodLength = end.getTime() - start.getTime();
    const prevStart = new Date(start.getTime() - periodLength);
    const prevEnd = new Date(start.getTime() - 1);

    const prevOrders = await prisma.order.findMany({
      where: {
        status: { not: 'Void' },
        createdAt: { gte: prevStart, lte: prevEnd },
        ...tenantWhere(tenantId)
      },
      select: { total: true }
    });
    const prevRevenue = prevOrders.reduce((sum, o) => sum + o.total, 0);
    let growthPercent = 0;
    if (prevRevenue > 0) {
      growthPercent = ((totalRevenue - prevRevenue) / prevRevenue) * 100;
    } else if (totalRevenue > 0) {
      growthPercent = 100;
    }

    const periodRecap = {
      netIncome: periodNetIncome,
      revenue: totalRevenue,
      expenses: periodExpenses,
      revenueBreakdown,
      growth: growthPercent,
      dineIn: periodDineIn,
      takeaway: periodTakeaway,
      delivery: periodDelivery,
      deliveryFeeInternal: totalDeliveryFeeInternal,
      deliveryFeeExternal: totalDeliveryFeeExternal,
      deliveryFeeTotal: totalDeliveryFeeInternal + totalDeliveryFeeExternal,
      qrisTotal: periodQrisTotal,
      qrisCount: periodQrisCount
    };

    // 5. DAILY TIMELINE BREAKDOWN (For line charting and detailed table logs)
    const dailyTimeline: any[] = [];
    const [sy, sm, sd] = sStr.split('-').map(Number);
    const [ey, em, ed] = eStr.split('-').map(Number);
    const iterDate = new Date(Date.UTC(sy, sm - 1, sd));
    const endDateObj = new Date(Date.UTC(ey, em - 1, ed));

    while (iterDate <= endDateObj) {
      const iy = iterDate.getUTCFullYear();
      const im = String(iterDate.getUTCMonth() + 1).padStart(2, '0');
      const id = String(iterDate.getUTCDate()).padStart(2, '0');
      const dayDateStr = `${iy}-${im}-${id}`;
      const { startUtc: dayStart, endUtc: dayEnd } = getLocalDateRange(dayDateStr, tzOffset as string || -420);

      const dayOrders = orders.filter(o => o.createdAt >= dayStart && o.createdAt <= dayEnd);
      const dayExpenses = cashFlows.filter(cf => cf.type === 'Pengeluaran' && cf.date >= dayStart && cf.date <= dayEnd).reduce((sum, cf) => sum + cf.amount, 0);

      let dayMakanan = 0;
      let dayMakananHpp = 0;
      let dayMinuman = 0;
      let dayMinumanHpp = 0;
      let dayTotal = 0;
      let dayHpp = 0;

      dayOrders.forEach(o => {
        dayTotal += o.total;
        o.items.forEach(item => {
          const buyPrice = item.buyPrice || item.product?.buyPrice || 0;
          const cost = buyPrice * item.qty;
          dayHpp += cost;

          const grp = getCategoryGroup(item.product);
          if (grp === 'makanan') {
            dayMakanan += item.subtotal;
            dayMakananHpp += cost;
          } else if (grp === 'minuman') {
            dayMinuman += item.subtotal;
            dayMinumanHpp += cost;
          }
        });
      });

      const dayGrossProfit = dayTotal - dayHpp;
      const dayNetProfit = dayTotal - dayHpp - dayExpenses;
      const dayGrossMargin = dayTotal > 0 ? Math.round((dayGrossProfit / dayTotal) * 100) : 0;
      const dayNetMargin = dayTotal > 0 ? Math.round((dayNetProfit / dayTotal) * 100) : 0;

      dailyTimeline.push({
        dateLabel: iterDate.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', timeZone: 'UTC' }),
        dateRaw: dayDateStr,
        makanan: dayMakanan,
        makananHpp: dayMakananHpp,
        minuman: dayMinuman,
        minumanHpp: dayMinumanHpp,
        total: dayTotal,
        hpp: dayHpp,
        expenses: dayExpenses,
        grossProfit: dayGrossProfit,
        profit: dayNetProfit,
        margin: dayGrossMargin,
        netMargin: dayNetMargin,
        count: dayOrders.length
      });

      iterDate.setUTCDate(iterDate.getUTCDate() + 1);
    }

    const grossMargin = totalRevenue > 0 ? Math.round((totalProfit / totalRevenue) * 100) : 0;
    const netMargin = totalRevenue > 0 ? Math.round((periodNetIncome / totalRevenue) * 100) : 0;
    const hppPercentage = totalRevenue > 0 ? Math.round((totalHpp / totalRevenue) * 100) : 0;

    res.json({
      summary: {
        revenue: totalRevenue,
        menuRevenue: totalRevenue,
        deliveryOrderCount,
        deliveryFeeInternal: totalDeliveryFeeInternal,
        deliveryFeeExternal: totalDeliveryFeeExternal,
        deliveryFeeTotal: totalDeliveryFeeInternal + totalDeliveryFeeExternal,
        grossCollected: totalRevenue + totalDeliveryFeeInternal + totalDeliveryFeeExternal,
        profit: totalProfit,
        netIncome: periodNetIncome,
        hpp: totalHpp,
        grossMargin,
        netMargin,
        hppPercentage,
        transactionsCount,
        discounts: totalDiscounts,
        tax: totalTax,
        serviceCharge: totalServiceCharge
      },
      categoryBreakdown,
      paymentMethods,
      categories: categoriesReport,
      products: productsReport,
      shifts,
      todayRecap,
      periodRecap,
      dailyTimeline
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal memuat laporan lengkap' });
  }
});

const getPettyCashAccount = (category: string, type: 'Pemasukan' | 'Pengeluaran'): string => {
  const cat = category.toLowerCase().trim();
  if (type === 'Pemasukan') {
    if (cat.includes('ampas') || cat.includes('kopi')) {
      return '4-3100 - Pendapatan Penjualan Ampas Kopi';
    }
    if (cat.includes('merchandise') || cat.includes('kaos') || cat.includes('barang')) {
      return '4-3200 - Pendapatan Penjualan Merchandise';
    }
    return `4-3000 - Pendapatan Lain-lain (${category})`;
  } else {
    if (cat.includes('bahan') || cat.includes('baku') || cat.includes('kopi') || cat.includes('susu') || cat.includes('sirup')) {
      return '6-1100 - Beban Bahan Baku & Pendukung';
    }
    if (cat.includes('listrik') || cat.includes('token') || cat.includes('air') || cat.includes('internet') || cat.includes('wifi')) {
      return '6-1200 - Beban Utilitas (Listrik/Air/Internet)';
    }
    if (cat.includes('gas') || cat.includes('es') || cat.includes('tisu') || cat.includes('sedotan') || cat.includes('habis pakai')) {
      return '6-1300 - Beban Perlengkapan & Bahan Habis Pakai';
    }
    if (cat.includes('sewa')) {
      return '6-1400 - Beban Sewa Tempat';
    }
    if (cat.includes('perawatan') || cat.includes('servis') || cat.includes('alat') || cat.includes('mesin')) {
      return '6-1500 - Beban Pemeliharaan & Perawatan Alat';
    }
    return `6-1000 - Beban Operasional Lainnya (${category})`;
  }
};

// GET Laporan Akuntansi General (Laba Rugi, Arus Kas, Jurnal Ledger)
router.get('/accounting', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = getTenantId(req);
    const { startDate, endDate, tzOffset } = req.query;

    const todayStr = getTodayDateStr(tzOffset as string || -420);
    const sStr = (startDate as string) || todayStr;
    const eStr = (endDate as string) || sStr;
    const { startUtc: start, endUtc: end } = getCustomDateRange(sStr, eStr, tzOffset as string || -420);

    // 1. Fetch Orders in range
    const orders = await prisma.order.findMany({
      where: {
        status: { not: 'Void' },
        createdAt: { gte: start, lte: end },
        ...tenantWhere(tenantId)
      },
      include: {
        items: {
          include: {
            product: true
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    // 2. Fetch Approved CashFlows in range (exclude PENDING/REJECTED)
    const cashFlows = await prisma.cashFlow.findMany({
      where: {
        date: { gte: start, lte: end },
        status: 'APPROVED',
        ...tenantWhere(tenantId)
      },
      orderBy: { date: 'desc' }
    });

    // 3. Fetch Closed Shifts in range
    const shifts = await prisma.shift.findMany({
      where: {
        status: 'Closed',
        waktuTutup: { gte: start, lte: end },
        ...tenantWhere(tenantId)
      },
      include: {
        user: { select: { name: true } }
      }
    });

    // --- Kalkulasi Laba Rugi (Profit & Loss) ---
    let salesRevenue = 0;
    let deliveryFeeInternal = 0;
    let deliveryFeeExternal = 0;
    let salesDiscount = 0;
    let salesTax = 0;
    let salesService = 0;
    let totalHpp = 0;

    orders.forEach(o => {
      const fee = o.orderType === 'Delivery' ? Math.max(0, Number(o.deliveryFee || 0)) : 0;
      const menuRevenue = Math.max(0, Number(o.total || 0) - fee);
      salesRevenue += menuRevenue;
      if (fee > 0) {
        if (String(o.courierType || '').toUpperCase() === 'EXTERNAL') {
          deliveryFeeExternal += fee;
        } else {
          deliveryFeeInternal += fee;
        }
      }
      salesDiscount += o.discount;
      salesTax += o.tax;
      salesService += o.serviceCharge;

      o.items.forEach(item => {
        totalHpp += (item.buyPrice || 0) * item.qty;
      });
    });

    let otherRevenue = 0;
    let opexAmount = 0;
    const opexBreakdown: Record<string, number> = {};
    const otherRevenueBreakdown: Record<string, number> = {};

    // Kecualikan entri rekap shift internal, pelunasan piutang, dan uang muka/refund DP reservasi agar tidak terjadi double-counting dengan omset Order
    const isExcludedFromPnL = (cf: any): boolean => {
      if (cf.cashPocket === 'SHIFT_RECAP') return true;
      const cat = String(cf.category || '').trim().toLowerCase();
      return (
        cat.startsWith('saldo awal shift') ||
        cat.startsWith('omset pos') ||
        cat.startsWith('penutupan shift') ||
        cat.startsWith('rekap shift') ||
        cat.startsWith('setoran shift') ||
        cat.startsWith('uang muka reservasi') ||
        cat.startsWith('dp reservasi') ||
        cat.startsWith('refund dp reservasi') ||
        cat.startsWith('pelunasan piutang') ||
        cat.startsWith('pembayaran piutang')
      );
    };

    cashFlows.forEach(cf => {
      if (isExcludedFromPnL(cf)) return;
      if (cf.type === 'Pemasukan') {
        otherRevenue += cf.amount;
        const cat = cf.category || 'Lain-lain';
        otherRevenueBreakdown[cat] = (otherRevenueBreakdown[cat] || 0) + cf.amount;
      } else {
        opexAmount += cf.amount;
        const cat = cf.category || 'Lain-lain';
        opexBreakdown[cat] = (opexBreakdown[cat] || 0) + cf.amount;
      }
    });

    let shiftShortage = 0;
    let shiftOverage = 0;

    shifts.forEach(s => {
      if (s.selisih && s.selisih !== 0) {
        if (s.selisih < 0) {
          shiftShortage += Math.abs(s.selisih);
        } else {
          shiftOverage += s.selisih;
        }
      }
    });

    const operatingRevenue = salesRevenue + deliveryFeeInternal + otherRevenue + shiftOverage;
    const grossProfit = operatingRevenue - totalHpp;
    const operatingExpenses = opexAmount + shiftShortage;
    const netIncome = grossProfit - operatingExpenses;

    const profitLoss = {
      operatingRevenue,
      salesRevenue,
      deliveryFeeRevenue: deliveryFeeInternal,
      deliveryFeeExternal,
      otherRevenue,
      otherRevenueBreakdown,
      shiftOverage,
      cogs: totalHpp,
      grossProfit,
      operatingExpenses,
      opexAmount,
      opexBreakdown,
      shiftShortage,
      netIncome
    };


    // --- Kalkulasi Arus Kas (Cash Flow - Direct Method) ---
    const cashFlow = {
      inflow: {
        salesReceipts: salesRevenue,
        deliveryReceipts: deliveryFeeInternal,
        otherReceipts: otherRevenue,
        overages: shiftOverage,
        total: salesRevenue + deliveryFeeInternal + otherRevenue + shiftOverage
      },
      outflow: {
        opexPayments: opexAmount,
        shortages: shiftShortage,
        total: opexAmount + shiftShortage
      },
      netCashFlow: (salesRevenue + deliveryFeeInternal + otherRevenue + shiftOverage) - (opexAmount + shiftShortage)
    };

    // --- Generator Jurnal Akuntansi (General Ledger Journals) ---
    const journals: any[] = [];

    // Jurnal untuk Penjualan Kasir & HPP
    orders.forEach(o => {
      const fee = o.orderType === 'Delivery' ? Math.max(0, Number(o.deliveryFee || 0)) : 0;
      const isExternalCourier = String(o.courierType || '').toUpperCase() === 'EXTERNAL';
      // 1. Jurnal Pembayaran Penjualan
      journals.push({
        date: o.createdAt,
        reference: `ORD-${o.orderNumber}`,
        description: `Penjualan Kasir - Order #${o.orderNumber}`,
        lines: [
          { account: '1-1000 - Kas & Setara Kas', debit: o.total, credit: 0 },
          ...(o.discount > 0 ? [{ account: '6-2000 - Beban Diskon Penjualan', debit: o.discount, credit: 0 }] : []),
          { account: '4-1000 - Pendapatan Penjualan', debit: 0, credit: o.subtotal },
          ...(o.tax > 0 ? [{ account: '2-1000 - Utang Pajak Restoran (PB1)', debit: 0, credit: o.tax }] : []),
          ...(o.serviceCharge > 0 ? [{ account: '4-2000 - Pendapatan Service Charge', debit: 0, credit: o.serviceCharge }] : []),
          ...(fee > 0
            ? [{
                account: isExternalCourier
                  ? '2-2000 - Titipan Ongkir Kurir Eksternal'
                  : '4-3000 - Pendapatan Ongkir (Kurir Internal)',
                debit: 0,
                credit: fee
              }]
            : [])
        ]
      });

      // 2. Jurnal HPP Penjualan (jika produk memiliki harga beli)
      let orderHpp = 0;
      o.items.forEach(item => {
        orderHpp += (item.buyPrice || 0) * item.qty;
      });

      if (orderHpp > 0) {
        journals.push({
          date: o.createdAt,
          reference: `COGS-${o.orderNumber}`,
          description: `Pencatatan HPP Penjualan - Order #${o.orderNumber}`,
          lines: [
            { account: '5-1000 - Harga Pokok Penjualan (HPP)', debit: orderHpp, credit: 0 },
            { account: '1-2000 - Persediaan Bahan Baku', debit: 0, credit: orderHpp }
          ]
        });
      }
    });

    // Jurnal untuk Petty Cash (CashFlow)
    cashFlows.forEach(cf => {
      if (cf.type === 'Pemasukan') {
        journals.push({
          date: cf.date,
          reference: `CF-IN-${cf.id}`,
          description: `Petty Cash Masuk - ${cf.description} (${cf.category})`,
          lines: [
            { account: '1-1000 - Kas & Setara Kas', debit: cf.amount, credit: 0 },
            { account: getPettyCashAccount(cf.category, 'Pemasukan'), debit: 0, credit: cf.amount }
          ]
        });
      } else {
        journals.push({
          date: cf.date,
          reference: `CF-OUT-${cf.id}`,
          description: `Petty Cash Keluar - ${cf.description} (${cf.category})`,
          lines: [
            { account: getPettyCashAccount(cf.category, 'Pengeluaran'), debit: cf.amount, credit: 0 },
            { account: '1-1000 - Kas & Setara Kas', debit: 0, credit: cf.amount }
          ]
        });
      }
    });

    // Jurnal untuk Audit Selisih Kasir
    shifts.forEach(s => {
      if (s.selisih && s.selisih !== 0) {
        const isNegative = s.selisih < 0;
        const absSelisih = Math.abs(s.selisih);
        journals.push({
          date: s.waktuTutup || new Date(),
          reference: `SHIFT-AUD-${s.id}`,
          description: `Audit Selisih Kasir Shift #${s.id} - ${s.user?.name}`,
          lines: isNegative ? [
            { account: '6-3000 - Beban Selisih Kasir (Shortage)', debit: absSelisih, credit: 0 },
            { account: '1-1000 - Kas & Setara Kas', debit: 0, credit: absSelisih }
          ] : [
            { account: '1-1000 - Kas & Setara Kas', debit: absSelisih, credit: 0 },
            { account: '4-4000 - Pendapatan Selisih Kasir (Overage)', debit: 0, credit: absSelisih }
          ]
        });
      }
    });

    // Urutkan jurnal dari tanggal terbaru
    journals.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    res.json({
      profitLoss,
      cashFlow,
      journals
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal memuat data akuntansi' });
  }
});

// GET Laporan Mutasi & Valuasi Stok Bahan Baku
router.get('/inventory', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = getTenantId(req);
    const { startDate, endDate, tzOffset } = req.query;

    const todayStr = getTodayDateStr(tzOffset as string || -420);
    const sStr = (startDate as string) || todayStr;
    const eStr = (endDate as string) || sStr;
    const { startUtc: start, endUtc: end } = getCustomDateRange(sStr, eStr, tzOffset as string || -420);

    // 1. Fetch all ingredients
    const ingredients = await prisma.ingredient.findMany({
      where: tenantWhere(tenantId),
      include: {
        supplier: { select: { name: true } }
      },
      orderBy: { name: 'asc' }
    });

    // 2. Fetch all logs in the period
    const logs = await prisma.ingredientLog.findMany({
      where: {
        createdAt: { gte: start, lte: end },
        ...tenantWhere(tenantId)
      }
    });

    // 3. Fetch all logs after end date to calculate starting/ending stocks relative to current stock
    const postPeriodLogs = await prisma.ingredientLog.findMany({
      where: {
        createdAt: { gt: end },
        ...tenantWhere(tenantId)
      }
    });

    const report = ingredients.map(ing => {
      // Sum of changes after the end of our period
      const changesAfterPeriod = postPeriodLogs
        .filter(l => l.ingredientId === ing.id)
        .reduce((sum, l) => sum + l.change, 0);

      // Ending stock of the period
      const stockAkhir = ing.stock - changesAfterPeriod;

      // Filter logs during the period
      const periodLogs = logs.filter(l => l.ingredientId === ing.id);

      // Calculate categories of changes in period
      let masuk = 0;
      let keluarProduksi = 0;
      let keluarRusak = 0;
      let penyesuaian = 0;

      periodLogs.forEach(l => {
        if (l.type === 'Restock' || l.type === 'PO') {
          masuk += l.change;
        } else if (l.type === 'Produksi') {
          keluarProduksi += Math.abs(l.change);
        } else if (l.type === 'Rusak') {
          keluarRusak += Math.abs(l.change);
        } else if (l.type === 'Penyesuaian') {
          penyesuaian += l.change;
        } else {
          if (l.change > 0) {
            masuk += l.change;
          } else {
            keluarRusak += Math.abs(l.change);
          }
        }
      });

      // Starting stock of the period
      const sumPeriodChanges = periodLogs.reduce((sum, l) => sum + l.change, 0);
      const stockAwal = stockAkhir - sumPeriodChanges;
      const totalValuation = stockAkhir * (ing.buyPrice || 0);

      return {
        id: ing.id,
        name: ing.name,
        unit: ing.unit,
        minStock: ing.minStock,
        buyPrice: ing.buyPrice,
        supplierName: ing.supplier?.name || '—',
        stockAwal,
        masuk,
        keluarProduksi,
        keluarRusak,
        penyesuaian,
        stockAkhir,
        totalValuation
      };
    });

    // Summary calculations
    const totalAssetValuation = report.reduce((sum, item) => sum + item.totalValuation, 0);
    const criticalItemsCount = report.filter(item => item.stockAkhir <= item.minStock).length;
    const totalMutationsCount = logs.length;

    res.json({
      summary: {
        totalAssetValuation,
        criticalItemsCount,
        totalMutationsCount
      },
      inventory: report
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal memuat laporan stok' });
  }
});

// GET Laporan Detail Menu & Valuasi Persediaan Barang Jadi
router.get('/product-details', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = getTenantId(req);
    const products = await prisma.product.findMany({
      where: tenantWhere(tenantId),
      include: {
        category: true
      },
      orderBy: { name: 'asc' }
    });

    const report = products.map(p => {
      const buyPrice = p.buyPrice || 0;
      const sellPrice = p.sellPrice || 0;
      const stock = p.stock || 0;
      const marginNominal = sellPrice - buyPrice;
      const marginPercent = sellPrice > 0 ? Math.round((marginNominal / sellPrice) * 100) : 0;
      const totalAssetValuation = stock * buyPrice;
      const totalPotentialSales = stock * sellPrice;

      return {
        id: p.id,
        barcode: p.barcode || '—',
        name: p.name,
        categoryName: p.category?.name || '—',
        buyPrice,
        sellPrice,
        stock,
        minStock: p.minStock,
        status: p.status,
        marginNominal,
        marginPercent,
        totalAssetValuation,
        totalPotentialSales
      };
    });

    const totalAssetValuation = report.reduce((sum, item) => sum + item.totalAssetValuation, 0);
    const totalPotentialSales = report.reduce((sum, item) => sum + item.totalPotentialSales, 0);
    const criticalProductsCount = report.filter(item => item.stock <= item.minStock).length;

    res.json({
      summary: {
        totalAssetValuation,
        totalPotentialSales,
        criticalProductsCount
      },
      products: report
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal memuat laporan detail barang jadi' });
  }
});

// GET Laporan Bagi Hasil (Profit Sharing 80:20 / Custom)
router.get('/profit-sharing', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = getTenantId(req);
    const { startDate, endDate, tzOffset } = req.query;

    const todayStr = getTodayDateStr(tzOffset as string || -420);
    const sStr = (startDate as string) || todayStr;
    const eStr = (endDate as string) || sStr;
    const { startUtc: start, endUtc: end } = getCustomDateRange(sStr, eStr, tzOffset as string || -420);

    // 1. Fetch settings & tenant profile
    const [settings, tenant] = await Promise.all([
      prisma.settings.findFirst({ where: tenantWhere(tenantId) }),
      prisma.tenant.findUnique({ where: { id: tenantId }, select: { businessType: true, name: true } })
    ]);
    const bType = tenant?.businessType || 'CAFE';

    const ownerPct = settings?.profitSharingOwnerPercent ?? 80;
    const ramenPct = settings?.profitSharingRamenPercent ?? 20;
    const drinkPct = settings?.profitSharingDrinkPercent ?? 20;
    const opexMode = settings?.profitSharingOpexMode ?? 'BEFORE_SPLIT'; // 'BEFORE_SPLIT', 'OWNER_COVERED', 'SPLIT_50_50'

    // Owner portion per division (each division is an independent 100% pool)
    const ownerFoodPct = Math.max(0, 100 - ramenPct);
    const ownerDrinkPct = Math.max(0, 100 - drinkPct);

    // 2. Fetch Orders in range
    const orders = await prisma.order.findMany({
      where: {
        status: { not: 'Void' },
        createdAt: { gte: start, lte: end },
        ...tenantWhere(tenantId)
      },
      include: {
        items: {
          include: {
            product: {
              include: { category: true }
            }
          }
        }
      }
    });

    // 3. Fetch CashFlows (Expenses) in range
    const cashFlows = await prisma.cashFlow.findMany({
      where: {
        date: { gte: start, lte: end },
        ...tenantWhere(tenantId)
      }
    });

    // Division sales aggregation
    let foodRevenue = 0;
    let foodHpp = 0;
    let foodQty = 0;

    let drinkRevenue = 0;
    let drinkHpp = 0;
    let drinkQty = 0;

    let otherRevenue = 0;
    let otherHpp = 0;
    let otherQty = 0;

    orders.forEach(order => {
      order.items.forEach(item => {
        const buyPrice = item.buyPrice || item.product?.buyPrice || 0;
        const itemCost = buyPrice * item.qty;
        const grp = getCategoryGroup(item.product, bType);

        if (grp === 'makanan') {
          foodRevenue += item.subtotal;
          foodHpp += itemCost;
          foodQty += item.qty;
        } else if (grp === 'minuman') {
          drinkRevenue += item.subtotal;
          drinkHpp += itemCost;
          drinkQty += item.qty;
        } else {
          otherRevenue += item.subtotal;
          otherHpp += itemCost;
          otherQty += item.qty;
        }
      });
    });

    const totalGrossRevenue = foodRevenue + drinkRevenue + otherRevenue;

    // Categorize Expenses from CashFlow
    let foodDirectExpense = 0;
    let drinkDirectExpense = 0;
    let otherDirectExpense = 0;
    let sharedOpex = 0;
    const expenseList: any[] = [];

    cashFlows.forEach(cf => {
      if (cf.type === 'Pengeluaran') {
        const division = getExpenseDivision(cf, bType);
        if (division === 'food') {
          foodDirectExpense += cf.amount;
        } else if (division === 'drink') {
          drinkDirectExpense += cf.amount;
        } else {
          sharedOpex += cf.amount;
        }
        expenseList.push({
          id: cf.id,
          date: cf.date,
          category: cf.category,
          description: cf.description,
          amount: cf.amount,
          division
        });
      }
    });

    // Calculate Division Net Profits based on opexMode
    // HPP riil bahan resep + pengeluaran belanja langsung kasir/dapur
    const foodTotalExpense = foodHpp + foodDirectExpense;
    const drinkTotalExpense = drinkHpp + drinkDirectExpense;
    const otherTotalExpense = otherHpp + otherDirectExpense;

    const foodGrossProfit = foodRevenue - foodTotalExpense;
    const drinkGrossProfit = drinkRevenue - drinkTotalExpense;
    const otherGrossProfit = otherRevenue - otherTotalExpense;

    let foodSharedOpexPortion = 0;
    let drinkSharedOpexPortion = 0;
    let ownerSharedOpexPortion = 0;

    let foodNetProfit = foodGrossProfit;
    let drinkNetProfit = drinkGrossProfit;
    const otherNetProfit = otherGrossProfit;

    let ownerFoodShare = 0;
    let pjFoodShare = 0;
    let ownerDrinkShare = 0;
    let pjDrinkShare = 0;
    const ownerOtherShare = otherNetProfit; // 100% Owner
    const pjOtherShare = 0;

    if (opexMode === 'BEFORE_SPLIT') {
      const totalDivRevenue = (foodRevenue + drinkRevenue) || 1;
      foodSharedOpexPortion = sharedOpex * (foodRevenue / totalDivRevenue);
      drinkSharedOpexPortion = sharedOpex * (drinkRevenue / totalDivRevenue);

      const foodNetAfterOpex = foodGrossProfit - foodSharedOpexPortion;
      const drinkNetAfterOpex = drinkGrossProfit - drinkSharedOpexPortion;

      foodNetProfit = foodNetAfterOpex;
      drinkNetProfit = drinkNetAfterOpex;

      ownerFoodShare = foodNetAfterOpex * (ownerFoodPct / 100);
      pjFoodShare = foodNetAfterOpex * (ramenPct / 100);

      ownerDrinkShare = drinkNetAfterOpex * (ownerDrinkPct / 100);
      pjDrinkShare = drinkNetAfterOpex * (drinkPct / 100);
    } else if (opexMode === 'OWNER_COVERED') {
      ownerSharedOpexPortion = sharedOpex;

      pjFoodShare = foodGrossProfit * (ramenPct / 100);
      const rawOwnerFood = foodGrossProfit * (ownerFoodPct / 100);

      pjDrinkShare = drinkGrossProfit * (drinkPct / 100);
      const rawOwnerDrink = drinkGrossProfit * (ownerDrinkPct / 100);

      ownerFoodShare = rawOwnerFood - (sharedOpex * (foodRevenue / ((foodRevenue + drinkRevenue) || 1)));
      ownerDrinkShare = rawOwnerDrink - (sharedOpex * (drinkRevenue / ((foodRevenue + drinkRevenue) || 1)));
    } else {
      // SPLIT_50_50
      ownerSharedOpexPortion = sharedOpex * 0.5;
      foodSharedOpexPortion = sharedOpex * 0.25;
      drinkSharedOpexPortion = sharedOpex * 0.25;

      pjFoodShare = (foodGrossProfit * (ramenPct / 100)) - foodSharedOpexPortion;
      pjDrinkShare = (drinkGrossProfit * (drinkPct / 100)) - drinkSharedOpexPortion;

      ownerFoodShare = (foodGrossProfit * (ownerFoodPct / 100)) - (sharedOpex * 0.25);
      ownerDrinkShare = (drinkGrossProfit * (ownerDrinkPct / 100)) - (sharedOpex * 0.25);
    }

    const totalOwnerProfit = ownerFoodShare + ownerDrinkShare + ownerOtherShare;
    const totalPjRamenProfit = pjFoodShare;
    const totalPjDrinkProfit = pjDrinkShare;
    const totalNetProfit = totalOwnerProfit + totalPjRamenProfit + totalPjDrinkProfit;

    // Daily breakdown for profit sharing table/chart
    const dailyBreakdown: any[] = [];
    const [sy, sm, sd] = sStr.split('-').map(Number);
    const [ey, em, ed] = eStr.split('-').map(Number);
    const iterDate = new Date(Date.UTC(sy, sm - 1, sd));
    const endDateObj = new Date(Date.UTC(ey, em - 1, ed));

    while (iterDate <= endDateObj) {
      const iy = iterDate.getUTCFullYear();
      const im = String(iterDate.getUTCMonth() + 1).padStart(2, '0');
      const id = String(iterDate.getUTCDate()).padStart(2, '0');
      const dayDateStr = `${iy}-${im}-${id}`;
      const { startUtc: dayStart, endUtc: dayEnd } = getLocalDateRange(dayDateStr, tzOffset as string || -420);

      const dayOrders = orders.filter(o => o.createdAt >= dayStart && o.createdAt <= dayEnd);
      const dayCashFlows = cashFlows.filter(cf => cf.date >= dayStart && cf.date <= dayEnd && cf.type === 'Pengeluaran');

      let dFoodRev = 0;
      let dFoodHpp = 0;
      let dDrinkRev = 0;
      let dDrinkHpp = 0;
      let dOtherRev = 0;
      let dOtherHpp = 0;

      dayOrders.forEach(o => {
        o.items.forEach(item => {
          const buyPrice = item.buyPrice || item.product?.buyPrice || 0;
          const cost = buyPrice * item.qty;
          const grp = getCategoryGroup(item.product);
          if (grp === 'makanan') {
            dFoodRev += item.subtotal;
            dFoodHpp += cost;
          } else if (grp === 'minuman') {
            dDrinkRev += item.subtotal;
            dDrinkHpp += cost;
          } else {
            dOtherRev += item.subtotal;
            dOtherHpp += cost;
          }
        });
      });

      let dFoodExp = 0;
      let dDrinkExp = 0;
      let dOtherExp = 0;
      let dSharedOpex = 0;

      dayCashFlows.forEach(cf => {
        const div = getExpenseDivision(cf);
        if (div === 'food') dFoodExp += cf.amount;
        else if (div === 'drink') dDrinkExp += cf.amount;
        else dSharedOpex += cf.amount;
      });

      const dFoodCost = dFoodHpp + dFoodExp;
      const dDrinkCost = dDrinkHpp + dDrinkExp;
      const dOtherCost = dOtherHpp + dOtherExp;
      const dFoodNet = dFoodRev - dFoodCost;
      const dDrinkNet = dDrinkRev - dDrinkCost;
      const dOtherNet = dOtherRev - dOtherCost;

      dailyBreakdown.push({
        date: dayDateStr,
        dateLabel: iterDate.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', timeZone: 'UTC' }),
        dayName: iterDate.toLocaleDateString('id-ID', { weekday: 'long', timeZone: 'UTC' }),
        foodRevenue: dFoodRev,
        foodExpense: dFoodCost,
        foodNet: dFoodNet,
        foodPjShare: dFoodNet * (ramenPct / 100),
        foodOwnerShare: dFoodNet * (ownerFoodPct / 100),
        drinkRevenue: dDrinkRev,
        drinkExpense: dDrinkCost,
        drinkNet: dDrinkNet,
        drinkPjShare: dDrinkNet * (drinkPct / 100),
        drinkOwnerShare: dDrinkNet * (ownerDrinkPct / 100),
        otherRevenue: dOtherRev,
        otherExpense: dOtherCost,
        otherNet: dOtherNet,
        otherOwnerShare: dOtherNet,
        sharedOpex: dSharedOpex,
        totalOmzet: dFoodRev + dDrinkRev + dOtherRev,
        ownerShareTotal: (dFoodNet * (ownerFoodPct / 100)) + (dDrinkNet * (ownerDrinkPct / 100)) + dOtherNet - (opexMode === 'OWNER_COVERED' ? dSharedOpex : 0)
      });

      iterDate.setUTCDate(iterDate.getUTCDate() + 1);
    }

    let div1Title = 'Divisi Makanan (Kitchen)';
    let div1Pj = 'PJ Makanan';
    let div2Title = 'Divisi Minuman (Bar)';
    let div2Pj = 'PJ Minuman';
    let div3Title = 'Produk Netral / Retail';

    if (bType === 'BENGKEL') {
      div1Title = 'Divisi Jasa Servis & Mekanik';
      div1Pj = 'PJ Servis';
      div2Title = 'Divisi Suku Cadang & Pelumas';
      div2Pj = 'PJ Sparepart';
      div3Title = 'Aksesoris & Produk Tambahan';
    } else if (bType === 'RETAIL') {
      div1Title = 'Divisi Retail & Eceran';
      div1Pj = 'PJ Retail';
      div2Title = 'Divisi Grosir & Partai';
      div2Pj = 'PJ Grosir';
      div3Title = 'Barang Konsinyasi & Lainnya';
    } else if (bType === 'LAUNDRY') {
      div1Title = 'Divisi Laundry Kiloan';
      div1Pj = 'PJ Kiloan';
      div2Title = 'Divisi Laundry Satuan & Dry Clean';
      div2Pj = 'PJ Satuan';
      div3Title = 'Konsumabel & Pewangi';
    } else if (bType === 'RENTAL') {
      div1Title = 'Divisi Sewa Busana Adat';
      div1Pj = 'PJ Busana';
      div2Title = 'Divisi Aksesoris & Rias';
      div2Pj = 'PJ Aksesoris';
      div3Title = 'Denda & Deposit';
    }

    const defaultStoreLabel = 
      bType === 'BENGKEL' ? 'Bengkel' :
      bType === 'RETAIL' ? 'Toko' :
      bType === 'LAUNDRY' ? 'Laundry' :
      bType === 'RENTAL' ? 'Sanggar' : 'Resto';
    const storeLabel = settings?.storeName || tenant?.name || defaultStoreLabel;

    res.json({
      businessType: bType,
      div1Title,
      div1Pj,
      div2Title,
      div2Pj,
      div3Title,
      period: { startDate: sStr, endDate: eStr },
      config: {
        ownerPct,
        ownerFoodPct,
        ownerDrinkPct,
        ramenPct,
        drinkPct,
        opexMode
      },
      foodDivision: {
        name: `${storeLabel} (${div1Title})`,
        title: div1Title,
        pjTitle: div1Pj,
        revenue: foodRevenue,
        hpp: foodHpp,
        directExpense: foodDirectExpense,
        totalExpense: foodTotalExpense,
        grossProfit: foodGrossProfit,
        sharedOpexPortion: foodSharedOpexPortion,
        netProfit: foodNetProfit,
        ownerShare: ownerFoodShare,
        pjShare: pjFoodShare,
        ownerPct: ownerFoodPct,
        profitSharingPct: ramenPct,
        qtySold: foodQty,
        percentage: totalGrossRevenue > 0 ? Math.round((foodRevenue / totalGrossRevenue) * 100) : 0
      },
      drinkDivision: {
        name: `${storeLabel} (${div2Title})`,
        title: div2Title,
        pjTitle: div2Pj,
        revenue: drinkRevenue,
        hpp: drinkHpp,
        directExpense: drinkDirectExpense,
        totalExpense: drinkTotalExpense,
        grossProfit: drinkGrossProfit,
        sharedOpexPortion: drinkSharedOpexPortion,
        netProfit: drinkNetProfit,
        ownerShare: ownerDrinkShare,
        pjShare: pjDrinkShare,
        ownerPct: ownerDrinkPct,
        profitSharingPct: drinkPct,
        qtySold: drinkQty,
        percentage: totalGrossRevenue > 0 ? Math.round((drinkRevenue / totalGrossRevenue) * 100) : 0
      },
      otherDivision: {
        name: div3Title.toUpperCase(),
        title: div3Title,
        revenue: otherRevenue,
        hpp: otherHpp,
        directExpense: otherDirectExpense,
        totalExpense: otherTotalExpense,
        grossProfit: otherGrossProfit,
        netProfit: otherNetProfit,
        ownerShare: ownerOtherShare,
        pjShare: pjOtherShare,
        ownerPct: 100,
        profitSharingPct: 0,
        qtySold: otherQty,
        percentage: totalGrossRevenue > 0 ? Math.round((otherRevenue / totalGrossRevenue) * 100) : 0
      },
      sharedOpex: {
        total: sharedOpex,
        ownerPortion: ownerSharedOpexPortion,
        foodPortion: foodSharedOpexPortion,
        drinkPortion: drinkSharedOpexPortion,
        items: expenseList
      },
      summary: {
        businessType: bType,
        div1Title,
        div1Pj,
        div2Title,
        div2Pj,
        div3Title,
        totalRevenue: totalGrossRevenue,
        grandTotalRevenue: totalGrossRevenue,
        totalDirectExpense: foodTotalExpense + drinkTotalExpense + otherTotalExpense,
        totalSharedOpex: sharedOpex,
        sharedOpexTotal: sharedOpex,
        totalExpense: foodTotalExpense + drinkTotalExpense + otherTotalExpense + sharedOpex,
        grandTotalExpense: foodTotalExpense + drinkTotalExpense + otherTotalExpense + sharedOpex,
        totalNetProfit,
        grandTotalNetProfit: totalNetProfit,
        ownerShare: totalOwnerProfit,
        totalOwnerShare: totalOwnerProfit,
        pjRamenShare: totalPjRamenProfit,
        pjDrinkShare: totalPjDrinkProfit,
        pjDiv1Share: totalPjRamenProfit,
        pjDiv2Share: totalPjDrinkProfit,
        totalPjShare: totalPjRamenProfit + totalPjDrinkProfit,
        opexMode,
        food: {
          title: div1Title,
          pjTitle: div1Pj,
          revenue: foodRevenue,
          expense: foodTotalExpense,
          grossNet: foodGrossProfit,
          sharedOpexDeduction: foodSharedOpexPortion,
          finalNet: foodNetProfit,
          ownerShare: ownerFoodShare,
          pjShare: pjFoodShare,
          profitSharingPct: ramenPct,
          ownerPct: ownerFoodPct
        },
        drink: {
          title: div2Title,
          pjTitle: div2Pj,
          revenue: drinkRevenue,
          expense: drinkTotalExpense,
          grossNet: drinkGrossProfit,
          sharedOpexDeduction: drinkSharedOpexPortion,
          finalNet: drinkNetProfit,
          ownerShare: ownerDrinkShare,
          pjShare: pjDrinkShare,
          profitSharingPct: drinkPct,
          ownerPct: ownerDrinkPct
        },
        other: {
          title: div3Title,
          revenue: otherRevenue,
          expense: otherTotalExpense,
          grossNet: otherGrossProfit,
          finalNet: otherNetProfit,
          ownerShare: ownerOtherShare,
          pjShare: pjOtherShare,
          profitSharingPct: 0,
          ownerPct: 100
        }
      },
      dailyBreakdown
    });

  } catch (error) {
    console.error('Profit sharing report error:', error);
    res.status(500).json({ error: 'Gagal memuat laporan bagi hasil' });
  }
});

// GET Matrix Bonus Harian Omzet Karyawan & Rekap Absensi
router.get('/daily-omzet-bonus', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = getTenantId(req);
    const { startDate, endDate, tzOffset } = req.query;

    const todayStr = getTodayDateStr(tzOffset as string || -420);
    const sStr = (startDate as string) || todayStr;
    const eStr = (endDate as string) || sStr;
    const { startUtc: start, endUtc: end } = getCustomDateRange(sStr, eStr, tzOffset as string || -420);

    // 1. Fetch settings & bonus tiers
    const settings = await prisma.settings.findFirst({
      where: tenantWhere(tenantId)
    });
    const enableDailyOmzetBonus = settings?.enableDailyOmzetBonus ?? true;
    
    let tiers: Array<{ minOmzet: number; bonus: number; label?: string }> = [];

    if (settings?.dailyOmzetTiers) {
      try {
        const parsed = JSON.parse(settings.dailyOmzetTiers);
        if (Array.isArray(parsed) && parsed.length > 0) {
          tiers = parsed;
        }
      } catch (e) {
        console.error('Error parsing dailyOmzetTiers:', e);
      }
    }

    // Sort tiers descending by minOmzet
    tiers.sort((a, b) => Number(b.minOmzet) - Number(a.minOmzet));

    // 2. Fetch all active employees (excluding Admin, Super Admin, and Owner for staff rewards document)
    const userFilter: any = {
      status: { not: 'Nonaktif' },
      NOT: [
        { role: { in: ['Admin', 'admin', 'Super Admin', 'superadmin', 'Owner', 'owner'] } },
        { username: { in: ['admin', 'superadmin', 'owner'] } }
      ]
    };
    if (tenantId) {
      userFilter.memberships = { some: { tenantId, status: 'ACTIVE' } };
    }
    const users = await prisma.user.findMany({
      where: userFilter,
      select: {
        id: true,
        name: true,
        username: true,
        role: true,
        employmentType: true,
        status: true
      },
      orderBy: [
        { employmentType: 'asc' },
        { role: 'asc' },
        { name: 'asc' }
      ]
    });

    // 3. Fetch orders and attendances in date range
    const orders = await prisma.order.findMany({
      where: {
        status: { not: 'Void' },
        createdAt: { gte: start, lte: end },
        ...tenantWhere(tenantId)
      },
      select: {
        id: true,
        total: true,
        createdAt: true
      }
    });

    const attendances = await prisma.attendance.findMany({
      where: {
        date: { gte: sStr, lte: eStr },
        ...tenantWhere(tenantId)
      }
    });

    // 4. Generate Daily Matrix
    const days: any[] = [];
    const employeeSummaryMap: Record<number, {
      user: any;
      totalBonus: number;
      presentCount: number;
      lateCount: number;
      offCount: number;
      leaveCount: number;
      alphaCount: number;
      dwCount: number;
    }> = {};

    users.forEach(u => {
      employeeSummaryMap[u.id] = {
        user: u,
        totalBonus: 0,
        presentCount: 0,
        lateCount: 0,
        offCount: 0,
        leaveCount: 0,
        alphaCount: 0,
        dwCount: 0
      };
    });

    const [sy, sm, sd] = sStr.split('-').map(Number);
    const [ey, em, ed] = eStr.split('-').map(Number);
    const iterDate = new Date(Date.UTC(sy, sm - 1, sd));
    const endDateObj = new Date(Date.UTC(ey, em - 1, ed));

    let totalBonusAllEmployees = 0;

    while (iterDate <= endDateObj) {
      const iy = iterDate.getUTCFullYear();
      const im = String(iterDate.getUTCMonth() + 1).padStart(2, '0');
      const id = String(iterDate.getUTCDate()).padStart(2, '0');
      const dayDateStr = `${iy}-${im}-${id}`;
      const { startUtc: dayStart, endUtc: dayEnd } = getLocalDateRange(dayDateStr, tzOffset as string || -420);

      // Orders for this day
      const dayOrders = orders.filter(o => o.createdAt >= dayStart && o.createdAt <= dayEnd);
      const grossOmzet = dayOrders.reduce((sum, o) => sum + o.total, 0);

      // Match tier
      let matchedTier = null;
      let tierBonus = 0;
      if (enableDailyOmzetBonus) {
        for (const t of tiers) {
          if (grossOmzet >= Number(t.minOmzet)) {
            matchedTier = t;
            tierBonus = Number(t.bonus);
            break;
          }
        }
      }

      // Attendances for this day
      const dayAttendances = attendances.filter(a => a.date === dayDateStr);
      const employeeAttendanceRecord: Record<number, {
        status: string;
        bonus: number;
        clockIn?: string;
        clockOut?: string;
        lateMinutes?: number;
        displayBadge: string;
      }> = {};

      users.forEach(u => {
        const att = dayAttendances.find(a => a.userId === u.id);
        const empType = u.employmentType || 'FULL_TIME';
        const summary = employeeSummaryMap[u.id];

        let status = 'LIBUR';
        let bonus = 0;
        let displayBadge = 'LIBUR';

        if (att) {
          const rawStatus = (att.status || '').toUpperCase();
          if (rawStatus === 'HADIR' || rawStatus === 'PRESENT') {
            if (empType === 'FULL_TIME') {
              status = 'HADIR';
              bonus = tierBonus;
              displayBadge = bonus > 0 ? `+${bonus.toLocaleString('id-ID')}` : 'HADIR';
              summary.presentCount++;
              summary.totalBonus += bonus;
              totalBonusAllEmployees += bonus;
            } else if (empType === 'DAILY_WORKER') {
              status = 'DW';
              bonus = 0;
              displayBadge = 'DW';
              summary.dwCount++;
            } else {
              status = 'HADIR';
              bonus = 0;
              displayBadge = 'HADIR';
              summary.presentCount++;
            }
          } else if (rawStatus === 'TERLAMBAT' || rawStatus === 'LATE') {
            if (empType === 'FULL_TIME') {
              status = 'TERLAMBAT';
              bonus = tierBonus;
              displayBadge = bonus > 0 ? `+${bonus.toLocaleString('id-ID')}` : 'TELAT';
              summary.lateCount++;
              summary.presentCount++;
              summary.totalBonus += bonus;
              totalBonusAllEmployees += bonus;
            } else if (empType === 'DAILY_WORKER') {
              status = 'DW';
              bonus = 0;
              displayBadge = 'DW';
              summary.dwCount++;
            } else {
              status = 'TERLAMBAT';
              bonus = 0;
              displayBadge = 'TELAT';
              summary.lateCount++;
              summary.presentCount++;
            }
          } else if (rawStatus === 'IZIN' || rawStatus === 'LEAVE') {
            status = 'IZIN';
            displayBadge = 'IZIN';
            summary.leaveCount++;
          } else if (rawStatus === 'SAKIT' || rawStatus === 'SICK') {
            status = 'SAKIT';
            displayBadge = 'SAKIT';
            summary.leaveCount++;
          } else if (rawStatus === 'CUTI') {
            status = 'CUTI';
            displayBadge = 'CUTI';
            summary.leaveCount++;
          } else {
            status = 'LIBUR';
            displayBadge = 'LIBUR';
            summary.offCount++;
          }
        } else {
          status = 'LIBUR';
          displayBadge = 'LIBUR';
          summary.offCount++;
        }

        employeeAttendanceRecord[u.id] = {
          status,
          bonus,
          clockIn: att?.clockIn ? att.clockIn.toISOString() : undefined,
          clockOut: att?.clockOut ? att.clockOut.toISOString() : undefined,
          lateMinutes: att?.lateMinutes || 0,
          displayBadge
        };
      });

      days.push({
        date: dayDateStr,
        dayName: iterDate.toLocaleDateString('id-ID', { weekday: 'long', timeZone: 'UTC' }),
        dateLabel: iterDate.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', timeZone: 'UTC' }),
        grossOmzet,
        matchedTier,
        tierBonus,
        employeeAttendance: employeeAttendanceRecord
      });

      iterDate.setUTCDate(iterDate.getUTCDate() + 1);
    }

    // 5. Fetch active employee loans
    const activeLoans = await prisma.employeeLoan.findMany({
      where: {
        status: 'Belum Lunas',
        ...tenantWhere(tenantId)
      },
      include: {
        payments: true
      },
      orderBy: { date: 'desc' }
    });

    const employeeSummaries = Object.values(employeeSummaryMap).map(s => {
      const userLoans = activeLoans.filter(l => l.userId === s.user.id);
      const kasbonOutstanding = userLoans.reduce((sum, l) => sum + (l.remaining || 0), 0);

      return {
        userId: s.user.id,
        name: s.user.name,
        username: s.user.username,
        role: s.user.role,
        employmentType: s.user.employmentType,
        totalBonus: s.totalBonus,
        presentCount: s.presentCount,
        lateCount: s.lateCount,
        offCount: s.offCount,
        leaveCount: s.leaveCount,
        alphaCount: s.alphaCount,
        dwCount: s.dwCount,
        kasbonOutstanding,
        activeLoans: userLoans
      };
    });

    const totalKasbonOutstandingAll = activeLoans.reduce((sum, l) => sum + (l.remaining || 0), 0);

    res.json({
      period: { startDate: sStr, endDate: eStr, totalDays: days.length },
      enableDailyOmzetBonus,
      tiers,
      employees: users,
      days,
      employeeSummaries,
      totalBonusAll: totalBonusAllEmployees,
      totalKasbonOutstandingAll
    });

  } catch (error) {
    console.error('Daily omzet bonus report error:', error);
    res.status(500).json({ error: 'Gagal memuat laporan bonus harian omzet' });
  }
});

// ─── POST /api/analytics/queue-export: Background Heavy Report Generation ───
router.post('/queue-export', async (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantId(req, res);
    if (!tenantId) return;

    const { reportType, format, startDate, endDate, outletId } = req.body;
    const user = (req as AuthRequest).user;

    const { enqueueReportGeneration } = await import('../queues/reportQueue');
    const job = await enqueueReportGeneration({
      tenantId,
      reportType: reportType || 'SALES_SUMMARY',
      format: format || 'JSON',
      startDate,
      endDate,
      outletId,
      requestedByUserId: user?.id
    });

    res.status(202).json({
      success: true,
      status: 'QUEUED',
      jobId: job.id,
      message: `Laporan ${reportType || 'SALES_SUMMARY'} sedang diproses di background queue. Anda akan diberitahu saat file siap.`
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Gagal mendaftarkan antrean laporan' });
  }
});

// ─── GET /api/analytics/download-report/:tenantId/:filename: Download Generated Report ───
router.get('/download-report/:tenantId/:filename', async (req: Request, res: Response) => {
  try {
    const activeTenantId = requireTenantId(req, res);
    if (!activeTenantId) return;

    const { tenantId, filename } = req.params;

    // Strict multi-tenant security check: ensure user only downloads reports belonging to their tenant
    if (activeTenantId !== tenantId) {
      return res.status(403).json({ error: 'Akses ditolak: Anda tidak memiliki izin mengunduh file tenant lain', code: 'CROSS_TENANT_FORBIDDEN' });
    }

    const safeFilename = path.basename(String(filename));
    const filePath = path.resolve(process.cwd(), 'uploads', 'reports', 'temp', String(tenantId), safeFilename);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'File laporan tidak ditemukan atau sudah kedaluwarsa' });
    }

    res.download(filePath, safeFilename);
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Gagal mengunduh file laporan' });
  }
});

// ─── GET /api/analytics/ai-menu-advisor: AI Menu Engineering & Profit Protection Advisor ───
router.get('/ai-menu-advisor', async (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantId(req, res);
    if (!tenantId) return;

    const forceRefresh = req.query.refresh === 'true';
    const result = await aiMenuOptimizerService.analyzeMenu(tenantId, forceRefresh);

    res.json(result);
  } catch (error: any) {
    console.error('[AI Menu Advisor] Error:', error);
    res.status(500).json({
      error: error.message || 'Gagal memproses analisis AI Menu Advisor',
      code: 'AI_MENU_ADVISOR_ERROR'
    });
  }
});

export default router;


