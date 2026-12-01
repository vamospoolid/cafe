import { Router, Request, Response } from 'express';
import { authenticateToken, requirePermission } from '../middlewares/authMiddleware';
import { getCustomDateRange } from '../utils/dateHelper';
import { emitToTenant } from '../index';
import prisma from '../db';

const router = Router();

const isCashFlowSupervisor = (user: any): boolean => {
  if (!user) return false;
  const roleUpper = String(user.role || '').toUpperCase();
  return Boolean(
    user.isPlatformAdmin || ['SUPERADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'MANAJER'].includes(roleUpper)
  );
};

// Helper untuk mengekstrak porsi pembayaran tunai dari Order
const getOrderCashPortion = (paymentMethod: string | null, total: number): number => {
  if (!paymentMethod) return 0;
  const pm = paymentMethod.trim().toLowerCase();
  if (pm === 'cash' || pm === 'tunai') return total;
  if (pm.startsWith('split')) {
    const match = paymentMethod.match(/Tunai\s+(?:Rp)+\s*([\d\.]+)/i);
    if (match && match[1]) return Number(match[1].replace(/\./g, '')) || 0;
  }
  return 0;
};

// GET /api/cashflow/summary - Agregasi Metrik Kas Operasional, Laci Kasir, Approval, dan Burn Rate
router.get('/summary', authenticateToken, requirePermission('cashflow.view'), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId || (req as any).user?.tenantId || (req.headers['x-tenant-id'] as string);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }
    const baseWhere: any = { tenantId };

    // 1. Kas Operasional (Petty Cash Toko) - Approved
    const opInAgg = await prisma.cashFlow.aggregate({
      where: { ...baseWhere, cashPocket: 'KAS_OPERASIONAL', type: 'Pemasukan', status: 'APPROVED' },
      _sum: { amount: true }
    });
    const opOutAgg = await prisma.cashFlow.aggregate({
      where: { ...baseWhere, cashPocket: 'KAS_OPERASIONAL', type: 'Pengeluaran', status: 'APPROVED' },
      _sum: { amount: true }
    });
    const operationalIn = opInAgg._sum.amount || 0;
    const operationalOut = opOutAgg._sum.amount || 0;
    const operationalBalance = operationalIn - operationalOut;

    // 1b. Kas Bank / Digital (BANK_ACCOUNT) - Approved
    const [bankInAgg, bankOutAgg] = await Promise.all([
      prisma.cashFlow.aggregate({
        where: { ...baseWhere, cashPocket: 'BANK_ACCOUNT', type: 'Pemasukan', status: 'APPROVED' },
        _sum: { amount: true }
      }),
      prisma.cashFlow.aggregate({
        where: { ...baseWhere, cashPocket: 'BANK_ACCOUNT', type: 'Pengeluaran', status: 'APPROVED' },
        _sum: { amount: true }
      })
    ]);
    const bankIn = bankInAgg._sum.amount || 0;
    const bankOut = bankOutAgg._sum.amount || 0;
    const bankBalance = bankIn - bankOut;

    // 2. Laci Kasir (Sales Drawer) - Menghitung Modal Awal + Omset Tunai POS + Manual In/Out Laci
    let drawerBalance = 0;
    const shiftWhere: any = { status: { in: ['Open', 'OPEN'] }, tenantId };
    const activeShift = await prisma.shift.findFirst({
      where: shiftWhere,
      orderBy: { id: 'desc' }
    });

    if (activeShift) {
      // Hitung order berstatus Paid sejak shift dibuka (dengan fallback createdAt jika paidAt null)
      const orderWhere: any = {
        tenantId,
        status: 'Paid',
        OR: [
          { paidAt: { gte: activeShift.waktuBuka } },
          { paidAt: null, createdAt: { gte: activeShift.waktuBuka } }
        ]
      };
      const activeOrders = await prisma.order.findMany({
        where: orderWhere,
        select: { paymentMethod: true, total: true, dpApplied: true }
      });

      // Kurangi dpApplied agar DP reservasi yang sudah dicatat di CashFlow saat booking tidak dihitung ganda
      const cashSalesIncome = activeOrders.reduce(
        (sum, o) => sum + getOrderCashPortion(o.paymentMethod, Math.max(0, Number(o.total || 0) - Number(o.dpApplied || 0))),
        0
      );

      // Pelunasan piutang tunai selama shift aktif
      const debtWhere: any = { createdAt: { gte: activeShift.waktuBuka } };
      if (tenantId) debtWhere.tenantId = tenantId;
      const debtPayments = await prisma.debtPayment.findMany({
        where: debtWhere
      });
      const cashDebtIncome = debtPayments
        .filter(dp => dp.paymentMethod.toLowerCase() === 'tunai' || dp.paymentMethod.toLowerCase() === 'cash')
        .reduce((sum, dp) => sum + dp.amountPaid, 0);

      // Mutasi kas laci kasir manual & penjualan layanan tunai (kecualikan duplikat Pembayaran Piutang)
      const drInAgg = await prisma.cashFlow.aggregate({
        where: { 
          ...baseWhere, 
          cashPocket: 'LACI_KASIR', 
          type: 'Pemasukan', 
          status: 'APPROVED',
          NOT: [
            { category: { contains: 'Pembayaran Piutang', mode: 'insensitive' } },
            { category: { contains: 'Pelunasan Piutang', mode: 'insensitive' } }
          ],
          date: { gte: activeShift.waktuBuka } 
        },
        _sum: { amount: true }
      });
      const drOutAgg = await prisma.cashFlow.aggregate({
        where: { 
          ...baseWhere, 
          cashPocket: 'LACI_KASIR', 
          type: 'Pengeluaran', 
          status: 'APPROVED', 
          date: { gte: activeShift.waktuBuka } 
        },
        _sum: { amount: true }
      });

      const drawerIn = drInAgg._sum.amount || 0;
      const drawerOut = drOutAgg._sum.amount || 0;
      drawerBalance = (activeShift.saldoAwal || 0) + cashSalesIncome + cashDebtIncome + drawerIn - drawerOut;
    } else {
      // Jika shift sedang tutup, ambil saldo laci dari shift terakhir
      const lastShiftWhere: any = {};
      if (tenantId) lastShiftWhere.tenantId = tenantId;
      const lastShift = await prisma.shift.findFirst({
        where: lastShiftWhere,
        orderBy: { id: 'desc' }
      });
      drawerBalance = lastShift ? (lastShift.saldoFisikLaci ?? lastShift.saldoSistem ?? 0) : 0;
    }

    // 3. Antrean Approval Owner (Pending)
    const pendingAgg = await prisma.cashFlow.aggregate({
      where: { ...baseWhere, status: 'PENDING' },
      _sum: { amount: true },
      _count: { id: true }
    });
    const pendingAmount = pendingAgg._sum.amount || 0;
    const pendingCount = pendingAgg._count.id || 0;

    // 4. Daily Burn Rate (Rata-rata belanja kas operasional dalam 30 hari terakhir)
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const burnRateAgg = await prisma.cashFlow.aggregate({
      where: {
        ...baseWhere,
        cashPocket: 'KAS_OPERASIONAL',
        type: 'Pengeluaran',
        status: 'APPROVED',
        date: { gte: thirtyDaysAgo }
      },
      _sum: { amount: true }
    });
    const total30DaysExpense = burnRateAgg._sum.amount || 0;
    const dailyBurnRate = Math.round(total30DaysExpense / 30);

    res.json({
      operationalBalance,
      operationalIn,
      operationalOut,
      bankBalance,
      bankIn,
      bankOut,
      drawerBalance,
      pendingCount,
      pendingAmount,
      dailyBurnRate
    });
  } catch (error) {
    console.error('Error in cashflow summary:', error);
    res.status(500).json({ error: 'Gagal memuat ringkasan arus kas' });
  }
});

// GET /api/cashflow - List arus kas dengan filter lengkap
router.get('/', authenticateToken, requirePermission('cashflow.view'), async (req: Request, res: Response) => {
  try {
    const { type, pocket, status, search, startDate, endDate, tzOffset } = req.query;
    const tenantId = (req as any).tenantId || (req as any).user?.tenantId || (req.headers['x-tenant-id'] as string);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }
    
    const whereClause: any = { tenantId };

    if (type && type !== 'ALL') whereClause.type = type;
    if (pocket && pocket !== 'ALL') {
      const pStr = String(pocket).toUpperCase();
      if (pStr === 'DRAWER' || pStr === 'LACI_KASIR') {
        whereClause.cashPocket = 'LACI_KASIR';
      } else if (pStr === 'BANK_ACCOUNT' || pStr === 'BANK' || pStr === 'DIGITAL') {
        whereClause.cashPocket = 'BANK_ACCOUNT';
      } else if (pStr === 'SHIFT_RECAP') {
        whereClause.cashPocket = 'SHIFT_RECAP';
      } else {
        whereClause.cashPocket = 'KAS_OPERASIONAL';
      }
    }
    if (status && status !== 'ALL') whereClause.status = status;
    
    if (startDate && endDate) {
      const { startUtc, endUtc } = getCustomDateRange(startDate as string, endDate as string, tzOffset as string || -420);
      whereClause.date = { gte: startUtc, lte: endUtc };
    }

    if (search && typeof search === 'string' && search.trim() !== '') {
      const q = search.trim();
      whereClause.OR = [
        { description: { contains: q, mode: 'insensitive' } },
        { category: { contains: q, mode: 'insensitive' } },
        { user: { name: { contains: q, mode: 'insensitive' } } }
      ];
    }

    const cashflows = await prisma.cashFlow.findMany({
      where: whereClause,
      include: { 
        user: { select: { id: true, name: true, role: true } }
      },
      orderBy: { date: 'desc' }
    });

    // Enrich with approver details and linked ingredient details in batch
    const approverIds = Array.from(new Set(cashflows.map(c => c.approvedBy).filter((id): id is number => typeof id === 'number' && id > 0)));
    const ingredientIds = Array.from(new Set(cashflows.map(c => c.linkedIngredientId).filter((id): id is number => typeof id === 'number' && id > 0)));

    const [approvers, ingredients] = await Promise.all([
      approverIds.length > 0
        ? prisma.user.findMany({
            where: {
              id: { in: approverIds },
              // Anti-cross-tenant: hanya approver yang terdaftar sebagai member aktif tenant ini
              memberships: { some: { tenantId, status: 'ACTIVE' } }
            },
            select: { id: true, name: true, role: true }
          })
        : [],
      ingredientIds.length > 0
        ? prisma.ingredient.findMany({
            where: {
              id: { in: ingredientIds },
              tenantId  // Anti-cross-tenant: hanya ingredient milik tenant ini
            },
            select: { id: true, name: true, unit: true, stock: true }
          })
        : []
    ]);

    const approverMap = new Map(approvers.map(a => [a.id, a]));
    const ingredientMap = new Map(ingredients.map(i => [i.id, i]));

    const enrichedCashflows = cashflows.map(cf => ({
      ...cf,
      approver: cf.approvedBy ? approverMap.get(cf.approvedBy) || null : null,
      linkedIngredient: cf.linkedIngredientId ? ingredientMap.get(cf.linkedIngredientId) || null : null
    }));

    res.json(enrichedCashflows);
  } catch (error) {
    console.error('Error fetching cashflow:', error);
    res.status(500).json({ error: 'Gagal mengambil arus kas' });
  }
});

// POST /api/cashflow - Catat pengajuan atau transaksi kas
router.post('/', authenticateToken, requirePermission('cashflow.manage'), async (req: Request, res: Response) => {
  try {
    const { 
      type, 
      category, 
      subCategory, 
      amount, 
      description, 
      pocket = 'OPERATIONAL', 
      receiptUrl, 
      autoStock = false, 
      ingredientId,
      ingredientQty = 1,
      status: requestedStatus
    } = req.body;

    const user = (req as any).user;
    const tenantId = (req as any).tenantId || user?.tenantId;

    if (!tenantId && !user?.isPlatformAdmin) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    if (!type || !category || amount === undefined || amount === null || !description) {
      return res.status(400).json({ error: 'Tipe, kategori, nominal, dan keterangan wajib diisi' });
    }

    if (type !== 'Pemasukan' && type !== 'Pengeluaran') {
      return res.status(400).json({ error: 'Tipe transaksi kas tidak valid. Gunakan "Pemasukan" atau "Pengeluaran".', code: 'INVALID_CASHFLOW_TYPE' });
    }

    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      return res.status(400).json({ error: 'Nominal transaksi (amount) harus lebih besar dari 0.', code: 'INVALID_AMOUNT' });
    }

    let validIngredientId: number | null = null;
    let parsedIngredientQty: number | null = null;
    if (ingredientId) {
      const ingIdNum = Number(ingredientId);
      const qtyNum = Number(ingredientQty);
      if (!Number.isInteger(ingIdNum) || ingIdNum <= 0 || !Number.isFinite(qtyNum) || qtyNum <= 0) {
        return res.status(400).json({ error: 'ID bahan baku dan jumlah restock harus bernilai positif.' });
      }
      const validIng = await prisma.ingredient.findFirst({
        where: { id: ingIdNum, tenantId, deletedAt: null },
        select: { id: true }
      });
      if (!validIng) {
        return res.status(404).json({ error: 'Bahan baku terkait tidak ditemukan pada tenant ini.', code: 'INVALID_INGREDIENT_OWNERSHIP' });
      }
      validIngredientId = validIng.id;
      parsedIngredientQty = qtyNum;
    }

    // Role-based status determination (case-insensitive OWNER/ADMIN/MANAGER)
    const isAdminOrOwner = isCashFlowSupervisor(user);
    let finalStatus = 'APPROVED';

    if (!isAdminOrOwner && type === 'Pengeluaran') {
      // Kasir selalu mengajukan pengeluaran sebagai PENDING approval
      finalStatus = 'PENDING';
    } else if (isAdminOrOwner && requestedStatus && ['PENDING', 'APPROVED', 'REJECTED'].includes(String(requestedStatus).toUpperCase())) {
      finalStatus = String(requestedStatus).toUpperCase();
    } else if (type === 'Pemasukan') {
      // Pemasukan kas selalu langsung APPROVED
      finalStatus = 'APPROVED';
    }

    const pocketUpper = String(pocket || 'OPERATIONAL').toUpperCase();
    const mappedCashPocket =
      pocketUpper === 'DRAWER' || pocketUpper === 'LACI_KASIR'
        ? 'LACI_KASIR'
        : pocketUpper === 'BANK_ACCOUNT' || pocketUpper === 'BANK' || pocketUpper === 'DIGITAL'
          ? 'BANK_ACCOUNT'
          : 'KAS_OPERASIONAL';

    // Non-supervisor tidak pernah boleh langsung memicu autoStock saat POST (eksekusi stok dilakukan saat Supervisor menyetujui)
    const canExecuteAutoStockNow = Boolean(isAdminOrOwner && finalStatus === 'APPROVED' && autoStock && validIngredientId && parsedIngredientQty && tenantId);

    const cashflow = await prisma.$transaction(async (tx) => {
      const created = await tx.cashFlow.create({
        data: {
          tenantId,
          cashPocket: mappedCashPocket,
          type,
          category,
          amount: parsedAmount,
          description,
          receiptImage: receiptUrl || null,
          status: finalStatus,
          userId: user.id,
          approvedBy: finalStatus === 'APPROVED' ? user.id : null,
          approvedAt: finalStatus === 'APPROVED' ? new Date() : null,
          linkedIngredientId: validIngredientId,
          restockQty: parsedIngredientQty
        },
        include: {
          user: { select: { id: true, name: true, role: true } }
        }
      });

      if (canExecuteAutoStockNow && validIngredientId && parsedIngredientQty) {
        await tx.ingredient.update({
          where: { id: validIngredientId },
          data: { stock: { increment: parsedIngredientQty } }
        });
        await tx.ingredientLog.create({
          data: {
            tenantId,
            ingredientId: validIngredientId,
            change: parsedIngredientQty,
            cost: parsedAmount,
            type: 'Restock',
            reason: `Petty Cash Restock: ${description}`,
            referenceId: `CF-${created.id}`,
            userId: user.id
          }
        });
      }

      return created;
    });

    // Socket Notification â€” hanya ke tenant terkait
    const cashflowTenantId = tenantId || (req as any).user?.tenantId;
    if (cashflowTenantId) {
      if (finalStatus === 'PENDING') {
        emitToTenant(cashflowTenantId, 'cashflow:pending', cashflow);
        emitToTenant(cashflowTenantId, 'notification:new', {
          title: 'Pengajuan Kasir Baru',
          message: `${user.name} mengajukan ${cashflow.category}: Rp ${cashflow.amount.toLocaleString('id-ID')}`,
          type: 'CASHFLOW_PENDING',
          cashflowId: cashflow.id
        });
      } else {
        emitToTenant(cashflowTenantId, 'cashflow:updated', cashflow);
      }
    }

    res.status(201).json(cashflow);
  } catch (error) {
    console.error('Error saving cashflow:', error);
    res.status(500).json({ error: 'Gagal menyimpan transaksi kas' });
  }
});

// PATCH /api/cashflow/:id/approve - Persetujuan oleh Owner / Admin / Manager (Atomik + Auto-Restock jika terkait bahan baku)
router.patch('/:id/approve', authenticateToken, requirePermission('cashflow.manage'), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!isCashFlowSupervisor(user)) {
      return res.status(403).json({ error: 'Hanya Owner, Admin, atau Manager yang dapat menyetujui pengeluaran' });
    }

    const { id } = req.params;
    const cfId = Number(id);
    const tenantId = (req as any).tenantId || (req as any).user?.tenantId || (req.headers['x-tenant-id'] as string);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    // IDOR Guard: verifikasi kepemilikan tenant sebelum approve
    const existing = await prisma.cashFlow.findFirst({
      where: { id: cfId, tenantId }
    });
    if (!existing) {
      return res.status(404).json({ error: 'Transaksi tidak ditemukan atau bukan milik tenant ini' });
    }

    if (existing.status !== 'PENDING') {
      return res.status(409).json({
        error: `Transaksi berstatus "${existing.status}" tidak dapat disetujui lagi.`,
        code: 'CASHFLOW_NOT_PENDING'
      });
    }

    const updated = await prisma.$transaction(async (tx) => {
      // Atomic claim: pastikan hanya 1 request yang mengubah status PENDING -> APPROVED (mencegah double restock!)
      const claimed = await tx.cashFlow.updateMany({
        where: { id: existing.id, tenantId, status: 'PENDING' },
        data: {
          status: 'APPROVED',
          approvedBy: user.id,
          approvedAt: new Date(),
          rejectionReason: null
        }
      });
      if (claimed.count === 0) {
        const err: any = new Error('Transaksi sudah diproses sebelumnya.');
        err.statusCode = 409;
        err.code = 'CASHFLOW_ALREADY_PROCESSED';
        throw err;
      }

      // Jalankan auto-restock bahan baku secara atomik saat pengajuan PENDING disetujui
      if (existing.linkedIngredientId && existing.restockQty && existing.restockQty > 0) {
        const validIng = await tx.ingredient.findFirst({
          where: { id: existing.linkedIngredientId, tenantId, deletedAt: null }
        });
        if (validIng) {
          await tx.ingredient.update({
            where: { id: validIng.id },
            data: { stock: { increment: existing.restockQty } }
          });
          await tx.ingredientLog.create({
            data: {
              tenantId,
              ingredientId: validIng.id,
              change: existing.restockQty,
              cost: existing.amount,
              type: 'Restock',
              reason: `Approved Petty Cash Restock: ${existing.description}`,
              referenceId: `CF-${existing.id}`,
              userId: user.id
            }
          });
        }
      }

      return tx.cashFlow.findFirst({
        where: { id: existing.id, tenantId },
        include: {
          user: { select: { id: true, name: true, role: true } }
        }
      });
    });

    if (tenantId && updated) {
      emitToTenant(tenantId, 'cashflow:approved', updated);
      emitToTenant(tenantId, 'notification:new', {
        title: 'Pengeluaran Disetujui',
        message: `Pengeluaran ${updated.description} (Rp ${updated.amount.toLocaleString('id-ID')}) telah disetujui`,
        type: 'CASHFLOW_APPROVED'
      });
    }

    res.json(updated);
  } catch (error: any) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    console.error('Error approving cashflow:', error);
    res.status(500).json({ error: 'Gagal menyetujui pengeluaran' });
  }
});

// PATCH /api/cashflow/:id/reject - Penolakan oleh Owner / Admin / Manager
router.patch('/:id/reject', authenticateToken, requirePermission('cashflow.manage'), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!isCashFlowSupervisor(user)) {
      return res.status(403).json({ error: 'Hanya Owner, Admin, atau Manager yang dapat menolak pengeluaran' });
    }

    const { id } = req.params;
    const cfId = Number(id);
    const { reason } = req.body;
    const tenantId = (req as any).tenantId || (req as any).user?.tenantId || (req.headers['x-tenant-id'] as string);
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    // IDOR Guard: verifikasi kepemilikan tenant
    const existing = await prisma.cashFlow.findFirst({
      where: { id: cfId, tenantId }
    });
    if (!existing) {
      return res.status(404).json({ error: 'Transaksi tidak ditemukan atau bukan milik tenant ini' });
    }

    if (existing.status !== 'PENDING') {
      return res.status(409).json({
        error: `Hanya pengajuan berstatus PENDING yang dapat ditolak (status saat ini: ${existing.status}).`,
        code: 'CASHFLOW_NOT_PENDING'
      });
    }

    const claimed = await prisma.cashFlow.updateMany({
      where: { id: existing.id, tenantId, status: 'PENDING' },
      data: {
        status: 'REJECTED',
        rejectionReason: reason || 'Ditolak oleh Supervisor',
        approvedBy: user.id,
        approvedAt: new Date()
      }
    });

    if (claimed.count === 0) {
      return res.status(409).json({ error: 'Transaksi sudah diproses sebelumnya.', code: 'CASHFLOW_ALREADY_PROCESSED' });
    }

    const updated = await prisma.cashFlow.findFirst({
      where: { id: existing.id, tenantId },
      include: {
        user: { select: { id: true, name: true, role: true } }
      }
    });

    if (tenantId && updated) {
      emitToTenant(tenantId, 'cashflow:rejected', updated);
      emitToTenant(tenantId, 'notification:new', {
        title: 'Pengeluaran Ditolak',
        message: `Pengajuan ${updated.description} ditolak: ${reason || 'Tidak disetujui'}`,
        type: 'CASHFLOW_REJECTED'
      });
    }

    res.json(updated);
  } catch (error) {
    console.error('Error rejecting cashflow:', error);
    res.status(500).json({ error: 'Gagal menolak pengeluaran' });
  }
});

// DELETE /api/cashflow/:id - Hapus transaksi
router.delete('/:id', authenticateToken, requirePermission('cashflow.manage'), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const { id } = req.params;
    const tenantId = (req as any).tenantId || user?.tenantId || (req.headers['x-tenant-id'] as string);

    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    // IDOR Guard: verifikasi kepemilikan tenant
    const existing = await prisma.cashFlow.findFirst({
      where: { id: Number(id), tenantId }
    });
    if (!existing) {
      return res.status(404).json({ error: 'Transaksi tidak ditemukan atau bukan milik tenant ini' });
    }

    const isAdminOrOwner = isCashFlowSupervisor(user);
    const isOwnerOfRecord = existing.userId === user.id && existing.status === 'PENDING';

    if (!isAdminOrOwner && !isOwnerOfRecord) {
      return res.status(403).json({ error: 'Anda tidak memiliki akses untuk menghapus transaksi ini' });
    }

    await prisma.cashFlow.delete({ where: { id: existing.id } });

    if (tenantId) {
      emitToTenant(tenantId, 'cashflow:deleted', { id: Number(id) });
    }

    res.json({ message: 'Transaksi arus kas berhasil dihapus' });
  } catch (error) {
    console.error('Error deleting cashflow:', error);
    res.status(500).json({ error: 'Gagal menghapus arus kas' });
  }
});

export default router;
