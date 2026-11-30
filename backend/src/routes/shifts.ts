import { Router, Request, Response } from 'express';
import prisma from '../db';
import { authenticateToken, requirePermission, requireRole } from '../middlewares/authMiddleware';
import { io, emitToTenant } from '../index';
import { AuditLogger } from '../services/AuditLogger';
import { featureService } from '../services/FeatureService';

const router = Router();

const DEMO_USERNAMES = new Set([
  'kopinusa',
  'jakartamotor',
  'sabarjaya',
  'laundry1',
  'sewabajubodo',
  'owner_rental',
  'admin'
]);
const DEMO_TENANT_SLUGS = new Set([
  'kopinusa',
  'jakartamotor',
  'sabarjaya',
  'laundry1',
  'sewabajubodo'
]);

// Helper untuk menghitung jumlah bersih hak kas kafe saat pelunasan Order:
// - Dikurangi DP reservasi (sudah masuk CashFlow saat booking)
// - Dikurangi ongkir kurir EKSTERNAL (titipan kurir, bukan pendapatan kas laci kafe; kurir INTERNAL tetap masuk kas)
const getNetOrderAmount = (o: any): number => {
  const externalCourierFee =
    o?.orderType === 'Delivery' && String(o?.courierType || '').toUpperCase() === 'EXTERNAL'
      ? Math.max(0, Number(o?.deliveryFee || 0))
      : 0;
  return Math.max(0, Number(o?.total || 0) - Number(o?.dpApplied || 0) - externalCourierFee);
};

// Shared helpers untuk menghitung porsi kas per metode pembayaran
const getCashPortion = (paymentMethod: string | null, total: number): number => {
  if (!paymentMethod) return 0;
  const pm = paymentMethod.trim();
  if (pm.toLowerCase() === 'cash' || pm.toLowerCase() === 'tunai') return total;
  if (pm.startsWith('Split')) {
    const match = pm.match(/Tunai\s+(?:Rp)+\s*([\d\.]+)/i);
    if (match && match[1]) return Number(match[1].replace(/\./g, '')) || 0;
  }
  return 0;
};

const getNonCashPortion = (paymentMethod: string | null, total: number): number => {
  if (!paymentMethod) return 0;
  const pm = paymentMethod.trim();
  const lp = pm.toLowerCase();
  if (lp === 'cash' || lp === 'tunai') return 0;
  if (lp === 'piutang') return 0;
  if (lp === 'qris' || lp === 'debit' || lp === 'transfer' || lp === 'credit' || lp === 'non-tunai') return total;
  if (pm.startsWith('Split')) {
    const cashMatch = pm.match(/Tunai\s+(?:Rp)+\s*([\d\.]+)/i);
    const cashAmt = cashMatch ? Number(cashMatch[1].replace(/\./g, '')) || 0 : 0;
    return Math.max(0, total - cashAmt);
  }
  return total;
};

// Helper identifikasi kategori penjualan layanan vertikal non-Order (Bengkel SPK & Laundry)
const isVerticalSalesCategory = (category: string | null | undefined): boolean => {
  if (!category) return false;
  const c = category.toLowerCase();
  return c.includes('penjualan_spk') || c.includes('penjualan spk') || c.includes('laundry');
};

// Get active shift for logged in user (or any active open shift in tenant)
const handleGetActiveShift = async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia' });
    }
    const tenantCondition = { tenantId };

    const activeShift = await prisma.shift.findFirst({
      where: {
        status: { in: ['Open', 'OPEN'] },
        ...tenantCondition
      },
      include: {
        user: { select: { id: true, name: true, username: true, role: true } },
        outlet: { select: { id: true, name: true } }
      },
      orderBy: { id: 'desc' }
    });
    res.json(activeShift);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal mengecek shift aktif' });
  }
};

router.get('/current', authenticateToken, handleGetActiveShift);
router.get('/active', authenticateToken, handleGetActiveShift);


// Get all shifts (for admin / supervisor history) â€” dengan rekap finansial lengkap
router.get('/', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia' });
    }
    const tenantCondition = { tenantId };

    const shifts = await prisma.shift.findMany({
      where: tenantCondition,
      include: { user: { select: { name: true } } },
      orderBy: { id: 'desc' }
    });

    if (shifts.length === 0) return res.json([]);

    // Tentukan rentang tanggal keseluruhan untuk fetch data sekaligus (efisien / batch)
    const now = new Date();
    const earliestOpen = shifts.reduce((min, s) => s.waktuBuka < min ? s.waktuBuka : min, shifts[0].waktuBuka);
    const latestClose = shifts.reduce((max, s) => {
      const t = s.waktuTutup || now;
      return t > max ? t : max;
    }, shifts[0].waktuTutup || now);

    // Fetch semua order, cashflow, debtpayment dalam rentang tenant ini sekaligus (efisien / batch)
    const [allOrders, allCashFlows, allDebtPayments] = await Promise.all([
      prisma.order.findMany({
        where: {
          tenantId,
          OR: [
            { paidAt: { gte: earliestOpen, lte: latestClose } },
            { paidAt: null, createdAt: { gte: earliestOpen, lte: latestClose } }
          ]
        },
        select: { status: true, paymentMethod: true, total: true, dpApplied: true, orderType: true, courierType: true, deliveryFee: true, paidAt: true, createdAt: true }
      }),
      prisma.cashFlow.findMany({
        where: { tenantId, date: { gte: earliestOpen, lte: latestClose } },
        select: { type: true, amount: true, category: true, date: true, cashPocket: true, status: true }
      }),
      prisma.debtPayment.findMany({
        where: { tenantId, createdAt: { gte: earliestOpen, lte: latestClose } },
        select: { paymentMethod: true, amountPaid: true, createdAt: true }
      })
    ]);

    // Hitung data finansial per shift
    const enrichedShifts = shifts.map(shift => {
      // Proteksi jika waktu buka dan tutup terbalik karena timezone/device clock
      const rawStart = new Date(shift.waktuBuka).getTime();
      const rawEnd = new Date(shift.waktuTutup || now).getTime();
      const shiftStart = new Date(Math.min(rawStart, rawEnd));
      const shiftEnd = new Date(Math.max(rawStart, rawEnd));

      const inRange = (ts: Date | null | undefined): boolean => {
        if (!ts) return false;
        const t = new Date(ts).getTime();
        return t >= shiftStart.getTime() && t <= shiftEnd.getTime();
      };

      // Order dalam shift ini
      const shiftOrders = allOrders.filter(o => inRange(o.paidAt ?? o.createdAt));
      const paidOrders = shiftOrders.filter(o => o.status === 'Paid');
      const voidOrders = shiftOrders.filter(o => o.status === 'Void');

      const cashSales = paidOrders.reduce((s, o) => s + getCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);
      const nonCashSales = paidOrders.reduce((s, o) => s + getNonCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);
      const voidCount = voidOrders.length;
      const voidCashTotal = voidOrders.reduce((s, o) => s + getCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);
      const voidNonCashTotal = voidOrders.reduce((s, o) => s + getNonCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);

      // CashFlow dalam shift ini - Hanya uang laci (pocket = DRAWER atau LACI_KASIR) yang mempengaruhi rekonsiliasi laci kasir
      const shiftCashFlows = allCashFlows.filter(cf => inRange(cf.date));
      const isDrawerCashItem = (cf: any) => {
        if (cf.cashPocket === 'BANK_ACCOUNT') return false;
        if (cf.cashPocket === 'LACI_KASIR' || (cf as any).pocket === 'DRAWER') return true;
        if (!cf.cashPocket) {
          const cat = (cf.category || '').toLowerCase();
          return !cat.includes('non-tunai') && !cat.includes('transfer') && !cat.includes('qris') && !cat.includes('debit');
        }
        return false;
      };
      const isElectronicInItem = (cf: any) => {
        if (cf.cashPocket === 'BANK_ACCOUNT') return true;
        const cat = (cf.category || '').toLowerCase();
        return cat.includes('non-tunai') || cat.includes('transfer') || cat.includes('qris') || cat.includes('debit');
      };

      // Pisahkan antara omzet penjualan kasir layanan (Bengkel/Laundry) dengan kas petty cash murni
      const verticalCashSales = shiftCashFlows
        .filter(cf => cf.type === 'Pemasukan' && isVerticalSalesCategory(cf.category) && isDrawerCashItem(cf))
        .reduce((s, cf) => s + cf.amount, 0);
      const verticalNonCashSales = shiftCashFlows
        .filter(cf => cf.type === 'Pemasukan' && isVerticalSalesCategory(cf.category) && isElectronicInItem(cf))
        .reduce((s, cf) => s + cf.amount, 0);

      const manualCashIn = shiftCashFlows
        .filter(cf => cf.type === 'Pemasukan' && cf.category !== 'Pembayaran Piutang' && !isVerticalSalesCategory(cf.category) && isDrawerCashItem(cf))
        .reduce((s, cf) => s + cf.amount, 0);
      const manualCashOut = shiftCashFlows
        .filter(cf => cf.type === 'Pengeluaran' && isDrawerCashItem(cf) && cf.status === 'APPROVED')
        .reduce((s, cf) => s + cf.amount, 0);
      const manualNonCashIn = shiftCashFlows
        .filter(cf => cf.type === 'Pemasukan' && cf.category !== 'Pembayaran Piutang' && !isVerticalSalesCategory(cf.category) && isElectronicInItem(cf))
        .reduce((s, cf) => s + cf.amount, 0);

      // Debt payments dalam shift ini
      const shiftDebtPayments = allDebtPayments.filter(dp => inRange(dp.createdAt));
      const cashDebtIncome = shiftDebtPayments
        .filter(dp => dp.paymentMethod.toLowerCase() === 'tunai' || dp.paymentMethod.toLowerCase() === 'cash')
        .reduce((s, dp) => s + dp.amountPaid, 0);
      const nonCashDebtIncome = shiftDebtPayments
        .filter(dp => dp.paymentMethod.toLowerCase() !== 'tunai' && dp.paymentMethod.toLowerCase() !== 'cash')
        .reduce((s, dp) => s + dp.amountPaid, 0);

      const totalCashSales = cashSales + verticalCashSales;
      const totalNonCashSales = nonCashSales + verticalNonCashSales;

      return {
        ...shift,
        cashSales: totalCashSales,
        nonCashSales: totalNonCashSales + manualNonCashIn,
        voidCount,
        voidCashTotal,
        voidNonCashTotal,
        manualCashIn,
        manualCashOut,
        cashDebtIncome,
        nonCashDebtIncome
      };
    });

    res.json(enrichedShifts);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal mengambil data shift' });
  }
});

// Open a new shift
router.post('/open', authenticateToken, requirePermission('shifts.manage'), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const userId = user.id;
    const tenantId = user.tenantId;
    const { saldoAwal } = req.body;

    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const parsedSaldoAwal = saldoAwal !== undefined && saldoAwal !== null && saldoAwal !== '' ? Number(saldoAwal) : 0;
    if (!Number.isFinite(parsedSaldoAwal) || parsedSaldoAwal < 0) {
      return res.status(400).json({ error: 'Modal awal kasir (saldoAwal) harus berupa angka >= 0.', code: 'INVALID_SALDO_AWAL' });
    }

    // FASE 2: Validasi Dua Arah (Buka Shift Kasir Butuh Clock-In Aktif — dikecualikan HANYA untuk akun/tenant Demo terverifikasi di server, bukan flag client!)
    const [settings, tenant] = await Promise.all([
      prisma.settings.findFirst({ where: { tenantId } }),
      prisma.tenant.findUnique({ where: { id: tenantId }, select: { slug: true } })
    ]);
    const isDemoAccount =
      DEMO_USERNAMES.has(String(user.username || '').toLowerCase()) ||
      DEMO_TENANT_SLUGS.has(String(tenant?.slug || '').toLowerCase()) ||
      Boolean(user.isPlatformAdmin) ||
      String(user.role || '').toUpperCase() === 'SUPERADMIN';

    const hasAttendanceFeature = await featureService.isEnabled(tenantId, 'hr.attendance');
    if (settings?.enableAttendance !== false && hasAttendanceFeature && !isDemoAccount) {
      const activeAttendance = await prisma.attendance.findFirst({
        where: {
          tenantId,
          userId,
          clockOut: null
        },
        orderBy: { id: 'desc' }
      });

      if (!activeAttendance) {
        return res.status(400).json({
          error: 'Anda belum melakukan presensi masuk (Clock-In) hari ini. Silakan Clock-In terlebih dahulu sebelum membuka shift kasir.',
          code: 'CLOCK_IN_REQUIRED_FOR_SHIFT',
          clockInRequired: true
        });
      }
    }

    // Resolve default outlet if available
    let outletId = user.outletId;
    if (!outletId && tenantId) {
      const firstOutlet = await prisma.outlet.findFirst({
        where: { tenantId, status: 'ACTIVE' },
        select: { id: true }
      });
      outletId = firstOutlet?.id || null;
    }

    // Anti-TOCTOU double-open shift: serialize per-tenant dengan advisory transaction lock + cek di dalam transaksi
    const shift = await prisma.$transaction(async (tx) => {
      try {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`shift_open:${tenantId}`}))`;
      } catch (_) {
        // Fallback aman jika berjalan di SQLite standalone
      }

      const existingActive = await tx.shift.findFirst({
        where: {
          status: { in: ['Open', 'OPEN'] },
          tenantId
        },
        include: {
          user: { select: { id: true, name: true, username: true } }
        }
      });

      if (existingActive) {
        const err: any = new Error(`Masih ada shift yang aktif (dibuka oleh ${existingActive.user?.name || existingActive.user?.username || 'Kasir'}). Harap tutup shift sebelumnya.`);
        err.statusCode = 400;
        err.activeShift = existingActive;
        throw err;
      }

      return tx.shift.create({
        data: {
          tenantId: tenantId || null,
          outletId: outletId || null,
          userId,
          saldoAwal: parsedSaldoAwal,
          status: 'Open'
        },
        include: {
          user: { select: { name: true, username: true } }
        }
      });
    });

    // Emit real-time event — HANYA ke tenant terkait (tidak global)
    if (tenantId) {
      emitToTenant(tenantId, 'shift:status_change', { status: 'Open', shift });
      emitToTenant(tenantId, 'shift:opened', { shift });
    }

    await AuditLogger.log({
      tenantId,
      outletId,
      userId,
      userName: user.name,
      userRole: user.role,
      action: 'SHIFT_OPEN',
      resource: 'SHIFT',
      resourceId: String(shift.id),
      description: `Membuka shift kasir #${shift.id} dengan modal awal Rp ${shift.saldoAwal.toLocaleString('id-ID')}.`,
      newValue: { saldoAwal: shift.saldoAwal, status: 'Open' },
      severity: 'INFO'
    }, req);

    res.status(201).json(shift);
  } catch (error: any) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        error: error.message,
        ...(error.activeShift ? { activeShift: error.activeShift } : {})
      });
    }
    console.error(error);
    res.status(500).json({ error: 'Gagal membuka shift' });
  }
});

// GET current shift summary (pre-reconciliation)
router.get('/current-summary', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const activeShift = await prisma.shift.findFirst({
      where: {
        status: { in: ['Open', 'OPEN'] },
        tenantId
      },
      include: { user: { select: { name: true, username: true } } }
    });

    if (!activeShift) {
      return res.status(404).json({ error: 'Tidak ada shift aktif' });
    }

    // Gunakan paidAt jika tersedia, fallback ke createdAt untuk order lama
    const activeOrders = await prisma.order.findMany({
      where: {
        status: 'Paid',
        tenantId,
        OR: [
          { paidAt: { gte: activeShift.waktuBuka } },
          { paidAt: null, createdAt: { gte: activeShift.waktuBuka } }
        ]
      }
    });

    const cashSalesIncome = activeOrders.reduce((sum, o) => sum + getCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);
    const nonCashSalesIncome = activeOrders.reduce((sum, o) => sum + getNonCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);

    // Hitung transaksi Void selama shift
    const voidOrders = await prisma.order.findMany({
      where: {
        status: 'Void',
        tenantId,
        OR: [
          { paidAt: { gte: activeShift.waktuBuka } },
          { createdAt: { gte: activeShift.waktuBuka } }
        ]
      }
    });
    const voidCashTotal = voidOrders.reduce((sum, o) => sum + getCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);
    const voidNonCashTotal = voidOrders.reduce((sum, o) => sum + getNonCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);

    const cashFlows = await prisma.cashFlow.findMany({
      where: { tenantId, date: { gte: activeShift.waktuBuka } }
    });

    const debtPayments = await prisma.debtPayment.findMany({
      where: { tenantId, createdAt: { gte: activeShift.waktuBuka } }
    });

    const cashDebtIncome = debtPayments
      .filter(dp => dp.paymentMethod.toLowerCase() === 'tunai' || dp.paymentMethod.toLowerCase() === 'cash')
      .reduce((sum, dp) => sum + dp.amountPaid, 0);

    const nonCashDebtIncome = debtPayments
      .filter(dp => dp.paymentMethod.toLowerCase() !== 'tunai' && dp.paymentMethod.toLowerCase() !== 'cash')
      .reduce((sum, dp) => sum + dp.amountPaid, 0);

    const isDrawerCash = (cf: any) => {
      if (cf.cashPocket === 'BANK_ACCOUNT') return false;
      if (cf.cashPocket === 'LACI_KASIR' || (cf as any).pocket === 'DRAWER') return true;
      if (!cf.cashPocket) {
        const cat = (cf.category || '').toLowerCase();
        return !cat.includes('non-tunai') && !cat.includes('transfer') && !cat.includes('qris') && !cat.includes('debit');
      }
      return false;
    };

    const isElectronicIn = (cf: any) => {
      if (cf.cashPocket === 'BANK_ACCOUNT') return true;
      const cat = (cf.category || '').toLowerCase();
      return cat.includes('non-tunai') || cat.includes('transfer') || cat.includes('qris') || cat.includes('debit');
    };

    // Pisahkan antara omzet penjualan kasir layanan (Bengkel/Laundry) dengan kas petty cash murni
    const verticalCashSales = cashFlows
      .filter(cf => cf.type === 'Pemasukan' && isVerticalSalesCategory(cf.category) && isDrawerCash(cf))
      .reduce((sum, cf) => sum + cf.amount, 0);
    const verticalNonCashSales = cashFlows
      .filter(cf => cf.type === 'Pemasukan' && isVerticalSalesCategory(cf.category) && isElectronicIn(cf))
      .reduce((sum, cf) => sum + cf.amount, 0);

    const manualCashIn = cashFlows
      .filter(cf => cf.type === 'Pemasukan' && cf.category !== 'Pembayaran Piutang' && !isVerticalSalesCategory(cf.category) && isDrawerCash(cf))
      .reduce((sum, cf) => sum + cf.amount, 0);
    const manualCashOut = cashFlows
      .filter(cf => cf.type === 'Pengeluaran' && isDrawerCash(cf) && cf.status === 'APPROVED')
      .reduce((sum, cf) => sum + cf.amount, 0);
    const manualNonCashIn = cashFlows
      .filter(cf => cf.type === 'Pemasukan' && cf.category !== 'Pembayaran Piutang' && !isVerticalSalesCategory(cf.category) && isElectronicIn(cf))
      .reduce((sum, cf) => sum + cf.amount, 0);

    const totalCashSales = cashSalesIncome + verticalCashSales;
    const totalNonCashSales = nonCashSalesIncome + verticalNonCashSales;

    // Catatan: totalCashSales menghitung pesanan berstatus 'Paid' dan pembayaran SPK/Laundry tunai
    const expectedCash = activeShift.saldoAwal + totalCashSales + cashDebtIncome + manualCashIn - manualCashOut;
    const expectedNonCash = totalNonCashSales + nonCashDebtIncome + manualNonCashIn;

    // Periksa konfigurasi Blind Cash Drawer Count dari Settings
    const settings = await prisma.settings.findFirst({
      where: { tenantId }
    });
    const enableBlindClose = (settings as any)?.enableBlindClose ?? false;
    const userRole = ((req as any).user?.role || '').toLowerCase();
    const isBlindMode = enableBlindClose && (userRole === 'kasir' || userRole === 'cashier');

    // Jika Kasir dan Blind Mode aktif: Lindungi data keuangan agar kasir wajib hitung fisik secara objektif
    if (isBlindMode) {
      return res.json({
        activeShift: {
          id: activeShift.id,
          userId: activeShift.userId,
          user: activeShift.user,
          waktuBuka: activeShift.waktuBuka,
          status: activeShift.status
        },
        isBlindMode: true,
        enableBlindClose: true,
        message: 'Mode Blind Count aktif: Hitung kas fisik di laci tanpa melihat estimasi sistem.'
      });
    }

    const internalDeliveryFeeTotal = activeOrders
      .filter(o => o.orderType === 'Delivery' && String(o.courierType || 'INTERNAL').toUpperCase() !== 'EXTERNAL')
      .reduce((sum, o) => sum + Math.max(0, Number(o.deliveryFee || 0)), 0);
    const externalDeliveryFeeTotal = activeOrders
      .filter(o => o.orderType === 'Delivery' && String(o.courierType || '').toUpperCase() === 'EXTERNAL')
      .reduce((sum, o) => sum + Math.max(0, Number(o.deliveryFee || 0)), 0);
    const codPendingOrders = await prisma.order.findMany({
      where: { tenantId, orderType: 'Delivery', status: 'Pending' },
      select: { total: true }
    });
    const codPendingCount = codPendingOrders.length;
    const codPendingTotal = codPendingOrders.reduce((s, o) => s + Math.max(0, Number(o.total || 0)), 0);

    res.json({
      activeShift,
      isBlindMode: false,
      enableBlindClose,
      expectedCash,
      expectedNonCash,
      cashSales: totalCashSales,
      nonCashSales: totalNonCashSales,
      voidCount: voidOrders.length,
      voidCashTotal,
      voidNonCashTotal,
      manualCashIn,
      manualCashOut,
      cashDebtIncome,
      nonCashDebtIncome,
      internalDeliveryFeeTotal,
      externalDeliveryFeeTotal,
      codPendingCount,
      codPendingTotal
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal memuat ringkasan shift' });
  }
});

router.post('/close', authenticateToken, requirePermission('shifts.manage'), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }
    const { saldoFisikLaci, cashDenominations, denominations, catatan, varianceReason, forceClose } = req.body;

    const roleUpper = String(user?.role || '').toUpperCase();
    const isSupervisor = Boolean(
      user?.isPlatformAdmin || ['SUPERADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'MANAJER'].includes(roleUpper)
    );

    if (forceClose && !isSupervisor) {
      return res.status(403).json({
        error: 'Akses Ditolak: Hanya Owner, Admin, atau Manager yang berwenang melakukan forceClose saat masih ada pesanan tertunda.',
        code: 'FORCE_CLOSE_FORBIDDEN'
      });
    }

    const parsedFisik = saldoFisikLaci !== undefined && saldoFisikLaci !== null && saldoFisikLaci !== '' ? Number(saldoFisikLaci) : 0;
    if (!Number.isFinite(parsedFisik) || parsedFisik < 0) {
      return res.status(400).json({ error: 'Saldo fisik laci (saldoFisikLaci) harus berupa angka >= 0.', code: 'INVALID_SALDO_FISIK' });
    }

    // Fail-closed: ambil shift aktif hanya milik tenant ini
    const activeShift = await prisma.shift.findFirst({
      where: {
        status: { in: ['Open', 'OPEN'] },
        tenantId
      }
    });

    if (!activeShift) {
      return res.status(400).json({ error: 'Tidak ada shift yang aktif untuk ditutup.' });
    }

    // Verifikasi kepemilikan shift: kasir hanya boleh menutup shift miliknya sendiri (Supervisor boleh menutup shift siapa pun)
    if (activeShift.userId !== user.id && !isSupervisor) {
      return res.status(403).json({
        error: 'Akses Ditolak: Anda tidak dapat menutup shift milik kasir lain. Hubungi Manager/Owner jika diperlukan.',
        code: 'SHIFT_CLOSE_FORBIDDEN'
      });
    }

    // 1. Proteksi Pesanan Belum Lunas â€” hanya order tenant ini
    const pendingOrders = await prisma.order.findMany({
      where: {
        status: 'Pending',
        tenantId,
        createdAt: { gte: activeShift.waktuBuka }
      },
      include: { table: true }
    });

    if (pendingOrders.length > 0 && !forceClose) {
      const pendingTableNames = pendingOrders.map(o => o.table?.tableNo ? `Meja ${o.table.tableNo}` : `#${o.orderNumber}`).join(', ');
      return res.status(400).json({
        error: `Masih terdapat ${pendingOrders.length} pesanan aktif belum lunas (${pendingTableNames}). Harap selesaikan pembayaran terlebih dahulu sebelum menutup shift.`,
        hasPendingOrders: true,
        pendingOrdersCount: pendingOrders.length,
        pendingTables: pendingTableNames
      });
    }

    // Proteksi rentang waktu
    const shiftOpenTime = new Date(activeShift.waktuBuka);
    const shiftCloseTime = new Date();
    const effectiveStart = shiftOpenTime < shiftCloseTime ? shiftOpenTime : shiftCloseTime;
    const effectiveEnd = shiftOpenTime < shiftCloseTime ? shiftCloseTime : shiftOpenTime;

    // Ambil order LUNAS milik tenant ini selama shift berlangsung
    const activeOrders = await prisma.order.findMany({
      where: {
        status: 'Paid',
        tenantId,
        OR: [
          { paidAt: { gte: effectiveStart, lte: effectiveEnd } },
          { paidAt: null, createdAt: { gte: effectiveStart, lte: effectiveEnd } }
        ]
      }
    });

    const cashSalesIncome = activeOrders.reduce((sum, o) => sum + getCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);
    const nonCashSalesIncome = activeOrders.reduce((sum, o) => sum + getNonCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);

    // Hitung transaksi Void tenant ini selama shift
    const voidOrders = await prisma.order.findMany({
      where: {
        status: 'Void',
        tenantId,
        OR: [
          { paidAt: { gte: activeShift.waktuBuka } },
          { createdAt: { gte: activeShift.waktuBuka } }
        ]
      }
    });
    const voidCashTotal = voidOrders.reduce((sum, o) => sum + getCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);
    const voidNonCashTotal = voidOrders.reduce((sum, o) => sum + getNonCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);

    // Hitung pengeluaran/pemasukan manual kas tenant ini
    const cashFlows = await prisma.cashFlow.findMany({
      where: {
        tenantId,
        date: { gte: activeShift.waktuBuka }
      }
    });

    const debtPayments = await prisma.debtPayment.findMany({
      where: {
        tenantId,
        createdAt: { gte: activeShift.waktuBuka }
      }
    });

    const cashDebtIncome = debtPayments
      .filter(dp => dp.paymentMethod.toLowerCase() === 'tunai' || dp.paymentMethod.toLowerCase() === 'cash')
      .reduce((sum, dp) => sum + dp.amountPaid, 0);

    const nonCashDebtIncome = debtPayments
      .filter(dp => dp.paymentMethod.toLowerCase() !== 'tunai' && dp.paymentMethod.toLowerCase() !== 'cash')
      .reduce((sum, dp) => sum + dp.amountPaid, 0);

    const isDrawerCash = (cf: any) => {
      if (cf.cashPocket === 'BANK_ACCOUNT') return false;
      if (cf.cashPocket === 'LACI_KASIR' || (cf as any).pocket === 'DRAWER') return true;
      if (!cf.cashPocket) {
        const cat = (cf.category || '').toLowerCase();
        return !cat.includes('non-tunai') && !cat.includes('transfer') && !cat.includes('qris') && !cat.includes('debit');
      }
      return false;
    };

    const isElectronicIn = (cf: any) => {
      if (cf.cashPocket === 'BANK_ACCOUNT') return true;
      const cat = (cf.category || '').toLowerCase();
      return cat.includes('non-tunai') || cat.includes('transfer') || cat.includes('qris') || cat.includes('debit');
    };

    // Pisahkan antara omzet penjualan kasir layanan (Bengkel/Laundry) dengan kas petty cash murni
    const verticalCashSales = cashFlows
      .filter(cf => cf.type === 'Pemasukan' && isVerticalSalesCategory(cf.category) && isDrawerCash(cf))
      .reduce((sum, cf) => sum + cf.amount, 0);
    const verticalNonCashSales = cashFlows
      .filter(cf => cf.type === 'Pemasukan' && isVerticalSalesCategory(cf.category) && isElectronicIn(cf))
      .reduce((sum, cf) => sum + cf.amount, 0);

    const manualCashIn = cashFlows
      .filter(cf => cf.type === 'Pemasukan' && cf.category !== 'Pembayaran Piutang' && !isVerticalSalesCategory(cf.category) && isDrawerCash(cf))
      .reduce((sum, cf) => sum + cf.amount, 0);
    const manualCashOut = cashFlows
      .filter(cf => cf.type === 'Pengeluaran' && isDrawerCash(cf) && cf.status === 'APPROVED')
      .reduce((sum, cf) => sum + cf.amount, 0);
    const manualNonCashIn = cashFlows
      .filter(cf => cf.type === 'Pemasukan' && cf.category !== 'Pembayaran Piutang' && !isVerticalSalesCategory(cf.category) && isElectronicIn(cf))
      .reduce((sum, cf) => sum + cf.amount, 0);

    const totalCashSales = cashSalesIncome + verticalCashSales;
    const totalNonCashSales = nonCashSalesIncome + verticalNonCashSales;

    // Periksa setting Blind Count
    const settings = await prisma.settings.findFirst({
      where: { tenantId }
    });
    const enableBlindClose = (settings as any)?.enableBlindClose ?? false;
    const userRole = ((req as any).user?.role || '').toLowerCase();
    const isBlindMode = enableBlindClose && (userRole === 'kasir' || userRole === 'cashier');

    // Saldo sistem kas dihitung dari kas masuk bersih yang sah (Void otomatis sudah tidak masuk di cashSalesIncome)
    const saldoSistem = activeShift.saldoAwal + totalCashSales + cashDebtIncome + manualCashIn - manualCashOut;
    const saldoElektronik = totalNonCashSales + nonCashDebtIncome + manualNonCashIn;
    const fisikLaci = parsedFisik;
    const selisih = Math.round((fisikLaci - saldoSistem) * 100) / 100;

    const rawDenom = denominations || cashDenominations;
    const rawReason = varianceReason || catatan;

    const userId = (req as any).user.id;
    const shiftTenantId = activeShift.tenantId || tenantId || null;
    const shiftOutletId = activeShift.outletId || null;
    const closeTime = new Date();

    // Atomic shift close + CashFlow recap (anti-TOCTOU double-close & double CashFlow entries!)
    const closedShift = await prisma.$transaction(async (tx) => {
      const claimed = await tx.shift.updateMany({
        where: {
          id: activeShift.id,
          tenantId,
          status: { in: ['Open', 'OPEN'] }
        },
        data: {
          waktuTutup: closeTime,
          saldoSistem,
          saldoElektronik,
          saldoFisikLaci: fisikLaci,
          selisih,
          denominations: rawDenom ? (typeof rawDenom === 'string' ? rawDenom : JSON.stringify(rawDenom)) : null,
          varianceReason: rawReason ? String(rawReason).trim() : null,
          status: 'Closed'
        }
      });

      if (claimed.count === 0) {
        const err: any = new Error('Shift ini sudah ditutup sebelumnya oleh permintaan lain.');
        err.statusCode = 409;
        err.code = 'SHIFT_ALREADY_CLOSED';
        throw err;
      }

      const updatedShift = await tx.shift.findFirst({
        where: { id: activeShift.id, tenantId },
        include: {
          user: { select: { name: true, username: true } }
        }
      });

      // Pisahkan cashPocket: gunakan 'SHIFT_RECAP' / 'BANK_ACCOUNT' agar TIDAK mencemari saldo KAS_OPERASIONAL (Petty Cash)
      const cashFlowEntries: any[] = [];

      if (activeShift.saldoAwal > 0) {
        cashFlowEntries.push({
          tenantId: shiftTenantId,
          outletId: shiftOutletId,
          type: 'Pemasukan',
          category: 'Saldo Awal Shift',
          cashPocket: 'SHIFT_RECAP',
          status: 'APPROVED',
          amount: activeShift.saldoAwal,
          description: `Modal awal kasir saat buka shift — tutup shift #${activeShift.id}`,
          userId,
          date: activeShift.waktuBuka
        });
      }

      if (cashSalesIncome > 0) {
        cashFlowEntries.push({
          tenantId: shiftTenantId,
          outletId: shiftOutletId,
          type: 'Pemasukan',
          category: 'Omset POS - Tunai',
          cashPocket: 'SHIFT_RECAP',
          status: 'APPROVED',
          amount: cashSalesIncome,
          description: `Omset penjualan tunai (${activeOrders.filter(o => getCashPortion(o.paymentMethod, getNetOrderAmount(o)) > 0).length} transaksi) — shift #${activeShift.id}`,
          userId,
          date: closeTime
        });
      }

      if (nonCashSalesIncome > 0) {
        cashFlowEntries.push({
          tenantId: shiftTenantId,
          outletId: shiftOutletId,
          type: 'Pemasukan',
          category: 'Omset POS - Non Tunai (QRIS/Transfer)',
          cashPocket: 'BANK_ACCOUNT',
          status: 'APPROVED',
          amount: nonCashSalesIncome,
          description: `Omset penjualan non-tunai/QRIS/transfer — shift #${activeShift.id} (tidak mempengaruhi kas laci)`,
          userId,
          date: closeTime
        });
      }

      if (cashDebtIncome > 0) {
        cashFlowEntries.push({
          tenantId: shiftTenantId,
          outletId: shiftOutletId,
          type: 'Pemasukan',
          category: 'Pelunasan Piutang - Tunai',
          cashPocket: 'SHIFT_RECAP',
          status: 'APPROVED',
          amount: cashDebtIncome,
          description: `Pembayaran piutang tunai yang diterima — shift #${activeShift.id}`,
          userId,
          date: closeTime
        });
      }

      if (cashFlowEntries.length > 0) {
        await tx.cashFlow.createMany({ data: cashFlowEntries });
      }

      return updatedShift!;
    });

    // Emit hanya ke tenant terkait â€” tidak global
    if (tenantId) {
      emitToTenant(tenantId, 'shift:status_change', { status: 'Closed', shift: closedShift });
      emitToTenant(tenantId, 'shift:closed', { shift: closedShift });
    }

    // Jika terjadi selisih kas, broadcast alert ke Owner / Admin — hanya tenant ini
    if (Math.abs(selisih) > 0) {
      const alertData = {
        shiftId: closedShift.id,
        cashierName: closedShift.user?.name || 'Kasir',
        selisih,
        saldoSistem,
        saldoFisikLaci: fisikLaci,
        waktuTutup: closedShift.waktuTutup,
        isBlindCount: isBlindMode
      };
      if (tenantId) {
        emitToTenant(tenantId, 'shift:discrepancy_alert', alertData);
      }
    }

    await AuditLogger.log({
      tenantId: shiftTenantId,
      outletId: shiftOutletId,
      action: 'SHIFT_CLOSE',
      resource: 'SHIFT',
      resourceId: String(closedShift.id),
      description: `Tutup shift kasir #${closedShift.id}: Sistem Rp ${saldoSistem.toLocaleString('id-ID')}, Fisik Laci Rp ${fisikLaci.toLocaleString('id-ID')}, Selisih Rp ${selisih.toLocaleString('id-ID')}.`,
      newValue: {
        saldoSistem,
        saldoFisikLaci: fisikLaci,
        selisih,
        saldoElektronik,
        voidCount: voidOrders.length
      },
      severity: Math.abs(selisih) > 0 ? 'WARNING' : 'INFO'
    }, req);

    // Jika Kasir menutup shift dalam Blind Mode: Jangan bocorkan angka sistem dan selisih
    if (isBlindMode) {
      return res.json({
        id: closedShift.id,
        userId: closedShift.userId,
        status: closedShift.status,
        waktuBuka: closedShift.waktuBuka,
        waktuTutup: closedShift.waktuTutup,
        saldoFisikLaci: closedShift.saldoFisikLaci,
        cashDenominations: closedShift.denominations,
        catatan: closedShift.varianceReason,
        isBlindCount: true,
        message: 'Shift berhasil ditutup. Rekonsiliasi fisik laci telah tercatat dan diverifikasi ke sistem pusat.'
      });
    }

    res.json({
      ...closedShift,
      cashSales: cashSalesIncome,
      nonCashSales: nonCashSalesIncome,
      voidCount: voidOrders.length,
      voidCashTotal,
      voidNonCashTotal,
      manualCashIn,
      manualCashOut,
      cashDebtIncome,
      nonCashDebtIncome
    });
  } catch (error: any) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    console.error(error);
    res.status(500).json({ error: 'Gagal menutup shift' });
  }
});

// ─── Force Close & Auto-Cutoff EOD Shift ──────────────────────────────────────

export async function runShiftAutoCutoff(targetTenantId?: string): Promise<{ count: number }> {
  try {
    const sixteenHoursAgo = new Date(Date.now() - (16 * 60 * 60 * 1000));
    const whereClause: any = {
      status: { in: ['Open', 'OPEN'] },
      waktuBuka: { lt: sixteenHoursAgo }
    };
    if (targetTenantId) {
      whereClause.tenantId = targetTenantId;
    }

    const openShifts = await prisma.shift.findMany({
      where: whereClause,
      include: { user: true }
    });

    if (openShifts.length === 0) return { count: 0 };

    let closedCount = 0;

    for (const shift of openShifts) {
      const now = new Date();
      const shiftTenantId = shift.tenantId;
      if (!shiftTenantId) continue;

      // Ambil order hanya milik tenant shift ini
      const activeOrders = await prisma.order.findMany({
        where: {
          status: 'Paid',
          tenantId: shiftTenantId,
          OR: [
            { paidAt: { gte: shift.waktuBuka, lte: now } },
            { paidAt: null, createdAt: { gte: shift.waktuBuka, lte: now } }
          ]
        }
      });

      const cashSales = activeOrders.reduce((sum, o) => sum + getCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);
      const nonCashSales = activeOrders.reduce((sum, o) => sum + getNonCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);

      const cashFlows = await prisma.cashFlow.findMany({
        where: {
          tenantId: shiftTenantId,
          date: { gte: shift.waktuBuka, lte: now }
        }
      });
      const manualCashIn = cashFlows
        .filter(cf => cf.type === 'Pemasukan' && cf.category !== 'Pembayaran Piutang' && (cf.cashPocket === 'LACI_KASIR' || (cf as any).pocket === 'DRAWER' || !cf.cashPocket))
        .reduce((sum, cf) => sum + cf.amount, 0);
      const manualCashOut = cashFlows
        .filter(cf => cf.type === 'Pengeluaran' && (cf.cashPocket === 'LACI_KASIR' || (cf as any).pocket === 'DRAWER' || !cf.cashPocket) && cf.status === 'APPROVED')
        .reduce((sum, cf) => sum + cf.amount, 0);

      const debtPayments = await prisma.debtPayment.findMany({
        where: {
          tenantId: shiftTenantId,
          createdAt: { gte: shift.waktuBuka, lte: now }
        }
      });
      const cashDebtIncome = debtPayments
        .filter(dp => dp.paymentMethod.toLowerCase() === 'tunai' || dp.paymentMethod.toLowerCase() === 'cash')
        .reduce((sum, dp) => sum + dp.amountPaid, 0);

      const expectedCash = shift.saldoAwal + cashSales + cashDebtIncome + manualCashIn - manualCashOut;
      const expectedNonCash = nonCashSales;

      // Tandai AUTO_CLOSED_UNVERIFIED tanpa menulis saldoFisikLaci/selisih = 0 palsu!
      const claimed = await prisma.shift.updateMany({
        where: {
          id: shift.id,
          tenantId: shiftTenantId,
          status: { in: ['Open', 'OPEN'] }
        },
        data: {
          waktuTutup: now,
          status: 'AUTO_CLOSED_UNVERIFIED',
          saldoSistem: expectedCash,
          saldoElektronik: expectedNonCash,
          saldoFisikLaci: null,
          selisih: null,
          varianceReason: 'Auto-cutoff EOD sistem (belum diverifikasi fisik laci oleh supervisor)'
        }
      });

      if (claimed.count > 0) {
        closedCount++;
        const closed = await prisma.shift.findFirst({ where: { id: shift.id, tenantId: shiftTenantId } });
        if (closed) {
          emitToTenant(shiftTenantId, 'shift:status_change', { status: 'AUTO_CLOSED_UNVERIFIED', shift: closed });
          emitToTenant(shiftTenantId, 'shift:closed', { shift: closed });
        }
      }
    }

    console.log(`[Auto-EOD Cutoff] Berhasil menutup ${closedCount} shift kasir gantung secara otomatis${targetTenantId ? ` (tenant: ${targetTenantId})` : ''}.`);
    return { count: closedCount };
  } catch (error) {
    console.error('Error running shift auto cutoff:', error);
    return { count: 0 };
  }
}

// POST Force Close Shift by Admin / Supervisor
router.post('/:id/force-close', authenticateToken, async (req: Request, res: Response) => {
  try {
    const shiftId = Number(req.params.id);
    const { saldoFisikLaci = 0, catatan = '' } = req.body;
    const userRole = ((req as any).user?.role || '').toLowerCase();

    if (!['admin', 'owner', 'superadmin', 'manager', 'supervisor'].includes(userRole)) {
      return res.status(403).json({ error: 'Hanya Admin/Owner yang berwenang melakukan Force Close Shift.' });
    }

    const user = (req as any).user;
    const tenantId = user?.tenantId;
    if (!tenantId && !user?.isPlatformAdmin) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const shiftWhere: any = { id: shiftId };
    if (tenantId) shiftWhere.tenantId = tenantId;
    const shift = await prisma.shift.findFirst({
      where: shiftWhere,
      include: { user: true }
    });

    if (!shift) {
      return res.status(404).json({ error: 'Shift tidak ditemukan' });
    }

    if (shift.status === 'Closed') {
      return res.status(400).json({ error: 'Shift ini sudah dalam status tertutup.' });
    }

    const shiftOpenTime = new Date(shift.waktuBuka);
    const shiftCloseTime = new Date();
    const effectiveStart = shiftOpenTime < shiftCloseTime ? shiftOpenTime : shiftCloseTime;
    const effectiveEnd = shiftOpenTime < shiftCloseTime ? shiftCloseTime : shiftOpenTime;

    const shiftForceTenantId = shift.tenantId;
    if (!shiftForceTenantId) {
      return res.status(400).json({ error: 'Shift tidak terikat pada tenant yang valid.' });
    }

    // Ambil order hanya milik tenant shift ini
    const activeOrders = await prisma.order.findMany({
      where: {
        status: 'Paid',
        tenantId: shiftForceTenantId,
        OR: [
          { paidAt: { gte: effectiveStart, lte: effectiveEnd } },
          { paidAt: null, createdAt: { gte: effectiveStart, lte: effectiveEnd } }
        ]
      }
    });

    const cashSalesIncome = activeOrders.reduce((sum, o) => sum + getCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);
    const nonCashSalesIncome = activeOrders.reduce((sum, o) => sum + getNonCashPortion(o.paymentMethod, getNetOrderAmount(o)), 0);

    const cashFlows = await prisma.cashFlow.findMany({
      where: {
        tenantId: shiftForceTenantId,
        date: { gte: effectiveStart, lte: effectiveEnd }
      }
    });

    const debtPayments = await prisma.debtPayment.findMany({
      where: {
        tenantId: shiftForceTenantId,
        createdAt: { gte: effectiveStart, lte: effectiveEnd }
      }
    });

    const cashDebtIncome = debtPayments
      .filter(dp => dp.paymentMethod.toLowerCase() === 'tunai' || dp.paymentMethod.toLowerCase() === 'cash')
      .reduce((sum, dp) => sum + dp.amountPaid, 0);

    const isDrawerItem = (cf: any) => cf.cashPocket === 'LACI_KASIR' || (cf as any).pocket === 'DRAWER' || !cf.cashPocket;
    const isElectronicItem = (cf: any) => cf.cashPocket === 'BANK_ACCOUNT' || !isDrawerItem(cf);

    const verticalCashSales = cashFlows
      .filter(cf => cf.type === 'Pemasukan' && isVerticalSalesCategory(cf.category) && isDrawerItem(cf))
      .reduce((sum, cf) => sum + cf.amount, 0);
    const verticalNonCashSales = cashFlows
      .filter(cf => cf.type === 'Pemasukan' && isVerticalSalesCategory(cf.category) && isElectronicItem(cf))
      .reduce((sum, cf) => sum + cf.amount, 0);

    const manualCashIn = cashFlows
      .filter(cf => cf.type === 'Pemasukan' && cf.category !== 'Pembayaran Piutang' && !isVerticalSalesCategory(cf.category) && isDrawerItem(cf))
      .reduce((sum, cf) => sum + cf.amount, 0);
    const manualCashOut = cashFlows
      .filter(cf => cf.type === 'Pengeluaran' && isDrawerItem(cf) && cf.status === 'APPROVED')
      .reduce((sum, cf) => sum + cf.amount, 0);

    const totalCashSales = cashSalesIncome + verticalCashSales;
    const totalNonCashSales = nonCashSalesIncome + verticalNonCashSales;

    const expectedCash = shift.saldoAwal + totalCashSales + cashDebtIncome + manualCashIn - manualCashOut;
    const expectedNonCash = totalNonCashSales;

    const actualCash = Number(saldoFisikLaci);
    const selisih = actualCash - expectedCash;

    const closedShift = await prisma.shift.update({
      where: { id: shiftId },
      data: {
        waktuTutup: shiftCloseTime,
        status: 'Closed',
        saldoSistem: expectedCash,
        saldoElektronik: expectedNonCash,
        saldoFisikLaci: actualCash,
        selisih
      },
      include: {
        user: { select: { name: true, username: true } }
      }
    });

    // Emit hanya ke tenant shift yang bersangkutan
    if (shiftForceTenantId) {
      emitToTenant(shiftForceTenantId, 'shift:status_change', { status: 'Closed', shift: closedShift });
      emitToTenant(shiftForceTenantId, 'shift:closed', { shift: closedShift });
    }

    await AuditLogger.log({
      tenantId: shiftForceTenantId,
      action: 'SHIFT_FORCE_CLOSE',
      resource: 'SHIFT',
      resourceId: String(shiftId),
      description: `Force close shift #${shiftId} oleh Admin/Manager (Fisik: Rp ${actualCash.toLocaleString('id-ID')}, Selisih: Rp ${selisih.toLocaleString('id-ID')}).`,
      newValue: { expectedCash, saldoFisikLaci: actualCash, selisih },
      severity: 'CRITICAL'
    }, req);

    res.json({
      message: `Shift #${shiftId} berhasil ditutup paksa oleh Admin`,
      shift: closedShift,
      expectedCash,
      saldoFisikLaci: actualCash,
      selisih
    });
  } catch (error) {
    console.error('Error force closing shift:', error);
    res.status(500).json({ error: 'Gagal melakukan force close shift' });
  }
});

// POST Manual Trigger Auto Cutoff Shift — Terisolasi ketat per tenant & khusus Owner/Admin/Manager
router.post('/auto-cutoff', authenticateToken, requireRole('SUPERADMIN', 'OWNER', 'ADMIN', 'Admin', 'MANAGER', 'MANAJER'), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const isPlatformAdmin = Boolean(user?.isPlatformAdmin || String(user?.role || '').toUpperCase() === 'SUPERADMIN');
    const targetTenantId = isPlatformAdmin ? (req.body?.tenantId || user?.tenantId || undefined) : user?.tenantId;

    if (!isPlatformAdmin && !targetTenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const result = await runShiftAutoCutoff(targetTenantId);
    res.json({ message: `Auto Cut-off selesai. ${result.count} shift gantung tertutup otomatis (menunggu verifikasi fisik).`, result });
  } catch (error) {
    res.status(500).json({ error: 'Gagal menjalankan auto-cutoff shift' });
  }
});

export default router;

