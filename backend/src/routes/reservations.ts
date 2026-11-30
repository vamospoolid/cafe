import prisma from '../db';
import { Router, Request, Response } from 'express';
import { authenticateToken, AuthRequest, requirePermission, requireRole } from '../middlewares/authMiddleware';
import { requireFeature } from '../middlewares/featureMiddleware';
import { TenantContext } from '../utils/tenantContext';
import { whatsAppTriggerService } from '../services/WhatsAppTriggerService';
import { cacheService } from '../services/CacheService';
import { emitToTenant } from '../index';
import { generateOrderNumber } from './orders';
import { isReservationWithinActiveWindow } from '../utils/tableStatus';
import { getTodayDateStr, getLocalMinutesSinceMidnight } from '../utils/dateHelper';
import { AuditLogger } from '../services/AuditLogger';
import { validateRequestBody } from '../utils/requestValidator';

const router = Router();

function getTenantId(req: Request): string | undefined {
  const user = (req as AuthRequest).user;
  return user?.tenantId || TenantContext.getTenantId() || (req.headers['x-tenant-id'] as string) || (req.query.tenantId as string);
}

function tenantWhere(tenantId: string | undefined): { tenantId: string } {
  if (!tenantId) throw new Error('MISSING_TENANT_ID: Reservation query requires tenant context');
  return { tenantId };
}

// Router-level fail-closed guard: all reservation operations require authentication, feature gate & tenant context
router.use(authenticateToken);
router.use(requireFeature('pos.reservations'));
router.use(async (req: Request, res: Response, next) => {
  const tenantId = getTenantId(req);
  if (!tenantId) {
    return res.status(400).json({ 
      error: 'Tenant context tidak tersedia. Silakan login ulang.', 
      code: 'MISSING_TENANT_CONTEXT' 
    });
  }

  try {
    const businessType = await cacheService.remember(
      `cache:tenant:businessType:${tenantId}`,
      300,
      async () => {
        const tenant = await prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { businessType: true }
        });
        return tenant?.businessType || 'CAFE';
      }
    );

    if (businessType !== 'CAFE') {
      if (req.method === 'GET') {
        return res.json([]);
      }
      return res.status(403).json({
        error: 'Fitur reservasi meja hanya tersedia untuk profil usaha Kafe / Restoran.',
        currentBusinessType: businessType
      });
    }
    next();
  } catch (err) {
    console.error('Reservation Vertical Guard error:', err);
    next();
  }
});

router.get('/', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = getTenantId(req);
    const { date, status } = req.query;
    
    const whereClause: any = {
      ...tenantWhere(tenantId)
    };
    if (date) whereClause.date = date; // date is stored as string YYYY-MM-DD
    if (status) whereClause.status = status;

    const reservations = await prisma.reservation.findMany({
      where: whereClause,
      include: {
        table: true,
        orders: {
          select: { id: true, orderNumber: true, status: true, total: true, dpApplied: true }
        }
      },
      orderBy: [{ date: 'asc' }, { time: 'asc' }]
    });

    res.json(reservations);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal mengambil data reservasi' });
  }
});

router.post(
  '/',
  authenticateToken,
  requirePermission('reservations.manage'),
  validateRequestBody({
    customerName: { required: true, type: 'string', minLength: 1, maxLength: 120, message: 'Nama pelanggan wajib diisi.' },
    phone: { required: true, type: 'string', minLength: 6, maxLength: 30, message: 'Nomor telepon/WhatsApp wajib diisi.' },
    date: { required: true, type: 'string', minLength: 8, maxLength: 20, message: 'Tanggal reservasi wajib diisi (YYYY-MM-DD).' },
    time: { required: true, type: 'string', minLength: 4, maxLength: 10, message: 'Jam kedatangan wajib diisi (HH:mm).' },
    guests: { type: 'number', min: 1, max: 200 },
    dpAmount: { type: 'number', min: 0 }
  }),
  async (req: Request, res: Response) => {
  try {
    const user = (req as AuthRequest).user;
    const tenantId = user?.tenantId || TenantContext.getTenantId() || (req.headers['x-tenant-id'] as string);
    let outletId = user?.outletId || null;
    const { customerName, phone, date, time, tableId, guests, dpAmount, paymentMethod, notes } = req.body;
    const userId = user?.id || 1;

    // Validasi kepemilikan meja pada tenant
    if (tableId) {
      const tableCheck = await prisma.table.findFirst({
        where: { id: Number(tableId), ...tenantWhere(tenantId) }
      });
      if (!tableCheck) {
        return res.status(400).json({ error: 'Meja tidak ditemukan pada outlet Anda.' });
      }
      if (!outletId && tableCheck.outletId) {
        outletId = tableCheck.outletId;
      }
    }

    // Validasi anti-double booking – cek konflik meja pada tanggal & jam yang sama dalam tenant yang sama
    if (tableId && date && time) {
      const conflict = await prisma.reservation.findFirst({
        where: {
          tableId: Number(tableId),
          date: date,
          time: time,
          status: { notIn: ['Lunas', 'Cancelled', 'No-Show', 'Dibatalkan'] },
          ...tenantWhere(tenantId)
        }
      });
      if (conflict) {
        return res.status(409).json({
          error: `Meja sudah dipesan oleh ${conflict.customerName} pada tanggal dan jam yang sama. Silakan pilih meja atau waktu yang berbeda.`
        });
      }
    }

    const dp = Math.max(0, Number(dpAmount) || 0);
    const normalizedPm = paymentMethod || 'Transfer';

    const reservation = await prisma.$transaction(async (tx) => {
      const settings = await tx.settings.findFirst({ where: { tenantId } });
      const tz = settings?.timezone || 'Asia/Jakarta';
      const todayStr = getTodayDateStr(tz);
      const nowMinutes = getLocalMinutesSinceMidnight(tz);
      const windowBefore = settings?.reservationWindowMinutes ?? 120;

      // Buat reservasi
      const newReservation = await tx.reservation.create({
        data: {
          tenantId,
          outletId,
          customerName,
          phone,
          date,
          time,
          tableId: Number(tableId),
          guests: Number(guests) || 2,
          dpAmount: dp,
          paymentMethod: normalizedPm,
          status: dp > 0 ? 'DP Dibayar' : 'Booking',
          dpRefundStatus: 'NONE',
          notes
        },
        include: { table: true }
      });

      // FASE 2: Jika waktu kedatangan masuk dalam jendela reservasi hari ini (dan meja belum OCCUPIED), ubah status meja otomatis ke RESERVED
      if (tableId && isReservationWithinActiveWindow(date, time, todayStr, nowMinutes, windowBefore)) {
        const activeOrderOnTable = await tx.order.count({
          where: {
            tenantId,
            tableId: Number(tableId),
            status: 'Pending'
          }
        });
        if (activeOrderOnTable === 0) {
          await tx.table.updateMany({
            where: { id: Number(tableId), tenantId },
            data: { status: 'RESERVED' }
          });
        }
      }

      // Catat DP ke CashFlow agar kas terlacak di laporan keuangan & segregasi Tunai (LACI_KASIR) vs Non-Tunai (KAS_OPERASIONAL)
      if (dp > 0) {
        const pm = normalizedPm.toLowerCase();
        const isCash = pm === 'cash' || pm === 'tunai';
        const dpCategory = isCash ? 'Uang Muka Reservasi - Tunai' : 'Uang Muka Reservasi - Non-Tunai';

        await tx.cashFlow.create({
          data: {
            tenantId,
            outletId,
            type: 'Pemasukan',
            category: dpCategory,
            amount: dp,
            cashPocket: isCash ? 'LACI_KASIR' : 'BANK_ACCOUNT',
            status: 'APPROVED',
            description: `DP Reservasi #${newReservation.id} (${isCash ? 'Tunai' : 'Non-Tunai'}): ${customerName} – Meja ${newReservation.table?.tableNo || tableId} (${date} ${time})`,
            userId
          }
        });
      }

      return newReservation;
    });

    if (tenantId) {
      emitToTenant(tenantId, 'table:update', { tableId: reservation.tableId });
      whatsAppTriggerService.triggerReservationConfirmation(reservation.id, tenantId).catch(err => {
        console.warn('[WhatsApp Trigger] Gagal trigger konfirmasi reservasi:', err.message);
      });
    }

    res.status(201).json(reservation);
  } catch (error: any) {
    console.error(error);
    res.status(500).json({ error: error.message || 'Gagal membuat reservasi' });
  }
});

// ─── FASE 2: POST /api/reservations/:id/check-in ("Check-In Tamu") ─────────────
// Membuka Order aktif di meja reservasi, mengउबah status meja menjadi OCCUPIED,
// dan mengkreditkan dpAmount sebagai pembayaran awal (dpApplied) tanpa menggandakan CashFlow.
router.post('/:id/check-in', authenticateToken, requirePermission('reservations.manage'), async (req: Request, res: Response) => {
  try {
    const user = (req as AuthRequest).user;
    const tenantId = getTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const resId = Number(req.params.id);
    if (!Number.isInteger(resId) || resId <= 0) {
      return res.status(400).json({ error: 'ID reservasi tidak valid.' });
    }

    const reservation = await prisma.reservation.findFirst({
      where: { id: resId, tenantId },
      include: { table: true }
    });

    if (!reservation) {
      return res.status(404).json({ error: 'Data reservasi tidak ditemukan pada kafe ini' });
    }

    if (['Cancelled', 'No-Show', 'Lunas', 'Dibatalkan'].includes(reservation.status)) {
      return res.status(400).json({ error: `Reservasi dengan status "${reservation.status}" tidak dapat melakukan Check-In.` });
    }

    const settings = await prisma.settings.findFirst({ where: { tenantId } });
    const orderNumber = await generateOrderNumber(tenantId, settings?.timezone || 'Asia/Jakarta');

    const result = await prisma.$transaction(async (tx) => {
      // Anti-TOCTOU: cek order aktif & klaim transisi status Checked-In secara atomik di dalam transaksi
      const existingOrder = await tx.order.findFirst({
        where: {
          tenantId,
          reservationId: reservation.id,
          status: { not: 'Void' }
        }
      });
      if (existingOrder) {
        const err: any = new Error('Reservasi ini sudah melakukan Check-In dan memiliki pesanan aktif.');
        err.statusCode = 409;
        err.code = 'RESERVATION_ALREADY_CHECKED_IN';
        throw err;
      }

      const dpCredit = reservation.dpRefundStatus === 'NONE' ? Math.max(0, Number(reservation.dpAmount) || 0) : 0;

      // 1. Atomic claim: hanya 1 request konkuren yang berhasil mengubah status ke Checked-In
      const claimed = await tx.reservation.updateMany({
        where: {
          id: reservation.id,
          tenantId,
          status: { notIn: ['Checked-In', 'Lunas', 'Cancelled', 'No-Show', 'Dibatalkan'] }
        },
        data: {
          status: 'Checked-In',
          checkedInAt: new Date(),
          dpRefundStatus: dpCredit > 0 ? 'CREDITED_TO_ORDER' : reservation.dpRefundStatus
        }
      });
      if (claimed.count === 0) {
        const err: any = new Error('Reservasi ini sudah diproses Check-In atau statusnya telah berubah.');
        err.statusCode = 409;
        err.code = 'RESERVATION_ALREADY_CHECKED_IN';
        throw err;
      }

      const updatedReservation = await tx.reservation.findFirst({
        where: { id: reservation.id, tenantId },
        include: { table: true }
      });

      // 2. Ubah status meja menjadi OCCUPIED
      await tx.table.updateMany({
        where: { id: reservation.tableId, tenantId },
        data: { status: 'OCCUPIED' }
      });

      // 3. Buka Order di meja tersebut dengan kredit dpApplied
      const createdOrder = await tx.order.create({
        data: {
          tenantId,
          outletId: reservation.outletId || user?.outletId || null,
          orderNumber,
          customerName: reservation.customerName,
          customerPhone: reservation.phone,
          tableId: reservation.tableId,
          reservationId: reservation.id,
          dpApplied: dpCredit,
          userId: user?.id || 1,
          subtotal: 0,
          discount: 0,
          tax: 0,
          serviceCharge: 0,
          total: 0,
          orderType: 'Dine In',
          status: 'Pending',
          kdsStatus: 'Pending'
        },
        include: { table: true, items: true }
      });

      return { updatedReservation, createdOrder };
    });

    emitToTenant(tenantId, 'table:update', { tableId: reservation.tableId });
    emitToTenant(tenantId, 'order:new', {
      orderId: result.createdOrder.id,
      orderNumber: result.createdOrder.orderNumber,
      tableId: reservation.tableId,
      tableNo: reservation.table?.tableNo || null,
      type: 'RESERVATION_CHECKIN'
    });

    return res.status(201).json({
      message: `Check-In tamu "${reservation.customerName}" berhasil. Order #${result.createdOrder.orderNumber} telah dibuka di Meja ${reservation.table?.tableNo || reservation.tableId}${reservation.dpAmount > 0 ? ` dengan kredit DP Rp ${reservation.dpAmount.toLocaleString('id-ID')}` : ''}.`,
      reservation: result.updatedReservation,
      order: result.createdOrder
    });
  } catch (error: any) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    console.error('[Reservations] Check-In error:', error);
    return res.status(500).json({ error: error.message || 'Gagal memproses Check-In reservasi' });
  }
});

// ─── FASE 2: POST /api/reservations/:id/cancel (Batal / No-Show + Kebijakan DP) ───
router.post('/:id/cancel', authenticateToken, requireRole('SUPERADMIN', 'OWNER', 'ADMIN', 'Admin', 'MANAGER', 'MANAJER'), async (req: Request, res: Response) => {
  try {
    const user = (req as AuthRequest).user;
    const tenantId = getTenantId(req);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const resId = Number(req.params.id);
    const { reason = 'CANCELLED', refundAction, refundAmount } = req.body || {};

    const reservation = await prisma.reservation.findFirst({
      where: { id: resId, tenantId },
      include: { table: true }
    });

    if (!reservation) {
      return res.status(404).json({ error: 'Data reservasi tidak ditemukan' });
    }

    if (['Checked-In', 'Lunas'].includes(reservation.status)) {
      return res.status(400).json({
        error: `Reservasi berstatus "${reservation.status}" tidak dapat dibatalkan langsung. Silakan lakukan Void pada pesanan terkait terlebih dahulu.`,
        code: 'CANNOT_CANCEL_CHECKED_IN_RESERVATION'
      });
    }

    if (['Cancelled', 'No-Show', 'Dibatalkan'].includes(reservation.status)) {
      return res.status(400).json({ error: `Reservasi sudah berstatus "${reservation.status}"` });
    }

    const settings = await prisma.settings.findFirst({ where: { tenantId } });
    const tenantPolicy = settings?.reservationDpPolicy || 'FORFEIT_ON_NOSHOW'; // FORFEIT_ON_NOSHOW | REFUNDABLE

    const isNoShow = String(reason).toUpperCase() === 'NO_SHOW';
    const finalStatus = isNoShow ? 'No-Show' : 'Cancelled';

    // Tentukan apakah DP di-refund atau hangus (forfeit) berdasarkan input eksplisit atau kebijakan default tenant
    let shouldRefund = false;
    if (refundAction) {
      shouldRefund = String(refundAction).toUpperCase() === 'REFUND';
    } else {
      shouldRefund = !isNoShow && tenantPolicy === 'REFUNDABLE';
    }

    const dp = Math.max(0, Number(reservation.dpAmount) || 0);
    if (refundAmount !== undefined && (!Number.isFinite(Number(refundAmount)) || Number(refundAmount) < 0)) {
      return res.status(400).json({ error: 'Nominal refundAmount tidak valid.' });
    }
    const actualRefundAmount = shouldRefund
      ? Math.max(0, Math.min(dp, refundAmount !== undefined ? Number(refundAmount) : dp))
      : 0;

    const updated = await prisma.$transaction(async (tx) => {
      const targetDpRefundStatus = dp > 0
        ? (shouldRefund && actualRefundAmount > 0 ? 'REFUNDED' : 'FORFEITED')
        : reservation.dpRefundStatus;

      // Anti-TOCTOU: klaim pembatalan + status DP secara atomik sebelum membuat entri CashFlow refund
      const claimed = await tx.reservation.updateMany({
        where: {
          id: reservation.id,
          tenantId,
          status: { notIn: ['Cancelled', 'No-Show', 'Lunas', 'Checked-In', 'Dibatalkan'] },
          ...(dp > 0 ? { dpRefundStatus: 'NONE' } : {})
        },
        data: {
          status: finalStatus,
          cancelledAt: new Date(),
          dpRefundStatus: targetDpRefundStatus
        }
      });

      if (claimed.count === 0) {
        const err: any = new Error('Reservasi sudah dibatalkan, sudah Check-In, atau refund DP sudah diproses sebelumnya.');
        err.statusCode = 409;
        err.code = 'RESERVATION_ALREADY_PROCESSED';
        throw err;
      }

      if (dp > 0 && shouldRefund && actualRefundAmount > 0) {
        const pm = (reservation.paymentMethod || 'Transfer').toLowerCase();
        const isCash = pm === 'cash' || pm === 'tunai';

        // Catat pengeluaran refund DP agar saldo CashFlow seimbang (mengimbangi Pemasukan DP saat booking)
        await tx.cashFlow.create({
          data: {
            tenantId,
            outletId: reservation.outletId || user?.outletId || null,
            type: 'Pengeluaran',
            category: isCash ? 'Refund DP Reservasi - Tunai' : 'Refund DP Reservasi - Non-Tunai',
            amount: actualRefundAmount,
            cashPocket: isCash ? 'LACI_KASIR' : 'BANK_ACCOUNT',
            status: 'APPROVED',
            description: `Refund DP Reservasi #${reservation.id} (${finalStatus}): ${reservation.customerName} – Meja ${reservation.table?.tableNo || reservation.tableId}`,
            userId: user?.id || 1
          }
        });
      }

      const updatedRes = await tx.reservation.findFirst({
        where: { id: reservation.id, tenantId },
        include: { table: true }
      });

      // Kembalikan status meja ke AVAILABLE jika tidak ada order aktif di meja tersebut
      const activeOrdersOnTable = await tx.order.count({
        where: {
          tenantId,
          tableId: reservation.tableId,
          status: 'Pending'
        }
      });
      if (activeOrdersOnTable === 0) {
        await tx.table.updateMany({
          where: { id: reservation.tableId, tenantId },
          data: { status: 'AVAILABLE' }
        });
      }

      return updatedRes!;
    });

    emitToTenant(tenantId, 'table:update', { tableId: reservation.tableId });
    await AuditLogger.log({
      tenantId,
      outletId: reservation.outletId || user?.outletId || null,
      action: actualRefundAmount > 0 ? 'RESERVATION_REFUND' : 'RESERVATION_CANCEL',
      resource: 'RESERVATION',
      resourceId: String(reservation.id),
      description: `Reservasi #${reservation.id} (${reservation.customerName}) berstatus ${finalStatus}${actualRefundAmount > 0 ? ` — Refund DP Rp ${actualRefundAmount.toLocaleString('id-ID')}` : (dp > 0 ? ' — DP Hangus' : '')}.`,
      oldValue: { status: reservation.status, dpAmount: dp },
      newValue: { status: finalStatus, dpRefundStatus: updated.dpRefundStatus, refundedAmount: actualRefundAmount },
      severity: actualRefundAmount > 0 ? 'WARNING' : 'INFO'
    }, req);
    return res.json({
      message: `Reservasi telah diubah menjadi ${finalStatus}${dp > 0 ? (actualRefundAmount > 0 ? ` (DP direfund Rp ${actualRefundAmount.toLocaleString('id-ID')})` : ' (DP hangus/forfeited)') : ''}.`,
      reservation: updated,
      refundedAmount: actualRefundAmount
    });
  } catch (error: any) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    console.error('[Reservations] Cancel/No-Show error:', error);
    return res.status(500).json({ error: error.message || 'Gagal membatalkan reservasi' });
  }
});

router.put('/:id', authenticateToken, requirePermission('reservations.manage'), async (req: Request, res: Response) => {
  try {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const { customerName, phone, date, time, tableId, guests, dpAmount, dpRefundStatus, status, notes } = req.body;

    const existing = await prisma.reservation.findFirst({
      where: { id: Number(id), ...tenantWhere(tenantId) }
    });
    if (!existing) {
      return res.status(404).json({ error: 'Data reservasi tidak ditemukan' });
    }

    // Kunci perubahan dpAmount, dpRefundStatus, dan status agar tidak bisa dimanipulasi di luar alur resmi (/check-in, /cancel)
    if (dpAmount !== undefined && Number(dpAmount) !== Number(existing.dpAmount || 0)) {
      return res.status(400).json({
        error: 'Nominal DP (dpAmount) tidak dapat diubah secara langsung setelah reservasi dibuat demi integritas pencatatan kas.',
        code: 'DP_AMOUNT_IMMUTABLE'
      });
    }
    if (dpRefundStatus !== undefined && dpRefundStatus !== existing.dpRefundStatus) {
      return res.status(400).json({
        error: 'Status refund DP tidak dapat diubah langsung. Gunakan alur resmi Check-In atau Pembatalan.',
        code: 'DP_STATUS_IMMUTABLE'
      });
    }
    if (status !== undefined && status !== existing.status) {
      return res.status(400).json({
        error: 'Status reservasi tidak dapat diubah langsung melalui PUT. Gunakan endpoint resmi /check-in atau /cancel.',
        code: 'RESERVATION_STATUS_IMMUTABLE'
      });
    }
    if (guests !== undefined && (!Number.isFinite(Number(guests)) || Number(guests) < 1)) {
      return res.status(400).json({ error: 'Jumlah tamu (guests) minimal 1.' });
    }

    if (tableId) {
      const tableCheck = await prisma.table.findFirst({
        where: { id: Number(tableId), ...tenantWhere(tenantId) }
      });
      if (!tableCheck) {
        return res.status(400).json({ error: 'Meja tidak ditemukan pada outlet Anda.' });
      }
    }

    const updateResult = await prisma.reservation.updateMany({
      where: { id: Number(id), ...tenantWhere(tenantId) },
      data: {
        customerName,
        phone,
        date,
        time,
        tableId: tableId ? Number(tableId) : undefined,
        guests: guests ? Number(guests) : undefined,
        notes
      }
    });

    if (updateResult.count === 0) {
      return res.status(404).json({ error: 'Data reservasi tidak ditemukan atau akses ditolak.' });
    }

    const reservation = await prisma.reservation.findFirst({
      where: { id: Number(id), ...tenantWhere(tenantId) },
      include: { table: true }
    });

    res.json(reservation);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal update reservasi' });
  }
});

router.delete('/:id', authenticateToken, requireRole('SUPERADMIN', 'OWNER', 'ADMIN', 'Admin', 'MANAGER', 'MANAJER'), async (req: Request, res: Response) => {
  try {
    const tenantId = getTenantId(req);
    const { id } = req.params;

    const existing = await prisma.reservation.findFirst({
      where: { id: Number(id), ...tenantWhere(tenantId) }
    });
    if (!existing) {
      return res.status(404).json({ error: 'Data reservasi tidak ditemukan' });
    }

    if (Number(existing.dpAmount || 0) > 0) {
      return res.status(400).json({
        error: 'Reservasi yang memiliki uang muka (DP) tidak boleh dihapus permanen agar pembukuan kas tetap akurat. Gunakan fitur Batal / Refund (/cancel).',
        code: 'CANNOT_DELETE_RESERVATION_WITH_DP'
      });
    }

    if (['Checked-In', 'Lunas'].includes(existing.status)) {
      return res.status(400).json({
        error: `Reservasi dengan status "${existing.status}" sudah terhubung dengan transaksi sehingga tidak dapat dihapus.`,
        code: 'CANNOT_DELETE_ACTIVE_RESERVATION'
      });
    }

    const deleteResult = await prisma.reservation.deleteMany({
      where: { id: Number(id), ...tenantWhere(tenantId) }
    });

    if (deleteResult.count === 0) {
      return res.status(404).json({ error: 'Data reservasi tidak ditemukan atau akses ditolak.' });
    }

    // Jika meja tidak memiliki order aktif, kembalikan status ke AVAILABLE
    const activeOrdersOnTable = await prisma.order.count({
      where: { tenantId, tableId: existing.tableId, status: 'Pending' }
    });
    if (activeOrdersOnTable === 0) {
      await prisma.table.updateMany({
        where: { id: existing.tableId, tenantId },
        data: { status: 'AVAILABLE' }
      });
    }

    res.json({ message: 'Reservasi dibatalkan' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal membatalkan reservasi' });
  }
});

export default router;
