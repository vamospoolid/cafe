import { Router, Response } from 'express';
import prisma from '../../db';
import { AuthRequest, requirePermission } from '../../middlewares/authMiddleware';
import { AuditLogger } from '../../services/AuditLogger';
import { isBengkelSupervisor } from '../../utils/bengkelPricing';

const router = Router();

function calculateDueDate(baseDate: Date, paymentTerm: string, customDueDate?: string | null): Date {
  const date = new Date(baseDate);
  switch (paymentTerm) {
    case 'CASH':
      return date;
    case 'NET_7':
      date.setDate(date.getDate() + 7);
      return date;
    case 'NET_14':
      date.setDate(date.getDate() + 14);
      return date;
    case 'NET_30':
      date.setDate(date.getDate() + 30);
      return date;
    case 'NET_60':
      date.setDate(date.getDate() + 60);
      return date;
    case 'CUSTOM':
      return customDueDate && !isNaN(new Date(customDueDate).getTime())
        ? new Date(customDueDate)
        : new Date(date.setDate(date.getDate() + 30));
    default:
      date.setDate(date.getDate() + 30);
      return date;
  }
}

// GET /api/bengkel/supplier-invoices/summary
router.get('/summary', requirePermission(['inventory.po', 'warehouse.view', 'warehouse.inbound', 'reports.view']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const now = new Date();
    const sevenDaysLater = new Date();
    sevenDaysLater.setDate(now.getDate() + 7);

    const activeInvoices = await prisma.supplierInvoice.findMany({
      where: {
        tenantId,
        status: { in: ['UNPAID', 'PARTIAL', 'OVERDUE'] }
      },
      select: {
        id: true,
        remainingAmount: true,
        dueDate: true,
        status: true
      }
    });

    let totalDebt = 0;
    let dueThisWeekCount = 0;
    let dueThisWeekAmount = 0;
    let overdueCount = 0;
    let overdueAmount = 0;

    for (const inv of activeInvoices) {
      totalDebt += inv.remainingAmount;
      const due = new Date(inv.dueDate);
      if (due < now) {
        overdueCount++;
        overdueAmount += inv.remainingAmount;
      } else if (due <= sevenDaysLater) {
        dueThisWeekCount++;
        dueThisWeekAmount += inv.remainingAmount;
      }
    }

    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const paymentsThisMonth = await prisma.supplierInvoicePayment.aggregate({
      where: {
        tenantId,
        paymentDate: { gte: startOfMonth }
      },
      _sum: { amount: true },
      _count: true
    });

    res.json({
      totalDebt,
      dueThisWeekCount,
      dueThisWeekAmount,
      overdueCount,
      overdueAmount,
      totalActiveInvoices: activeInvoices.length,
      paidThisMonthAmount: paymentsThisMonth._sum.amount || 0,
      paidThisMonthCount: paymentsThisMonth._count || 0
    });
  } catch (error) {
    console.error('Error fetching supplier invoices summary:', error);
    res.status(500).json({ error: 'Gagal memuat ringkasan hutang supplier' });
  }
});

// GET /api/bengkel/supplier-invoices
router.get('/', requirePermission(['inventory.po', 'warehouse.view', 'warehouse.inbound', 'reports.view']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { status, supplierId, search, limit = '100', offset = '0' } = req.query;
    const takeLimit = Math.min(200, Math.max(1, parseInt(String(limit), 10) || 100));
    const skipOffset = Math.max(0, parseInt(String(offset), 10) || 0);

    const where: any = { tenantId };
    if (status && typeof status === 'string' && status !== 'ALL') {
      if (status === 'OVERDUE') {
        const now = new Date();
        where.AND = [
          { status: { in: ['UNPAID', 'PARTIAL', 'OVERDUE'] } },
          { dueDate: { lt: now } }
        ];
      } else {
        where.status = status;
      }
    }
    if (supplierId) {
      const sid = parseInt(String(supplierId), 10);
      if (!isNaN(sid)) where.supplierId = sid;
    }
    if (search && typeof search === 'string' && search.trim()) {
      const q = search.trim();
      where.OR = [
        { invoiceNumber: { contains: q, mode: 'insensitive' } },
        { supplier: { name: { contains: q, mode: 'insensitive' } } },
        { notes: { contains: q, mode: 'insensitive' } }
      ];
    }

    const [invoices, totalCount] = await Promise.all([
      prisma.supplierInvoice.findMany({
        where,
        include: {
          supplier: { select: { id: true, name: true, phone: true, contact: true } },
          items: {
            select: {
              id: true,
              productId: true,
              partName: true,
              qty: true,
              buyPrice: true,
              subtotal: true
            }
          },
          payments: { orderBy: { paymentDate: 'desc' } }
        },
        orderBy: [{ status: 'asc' }, { dueDate: 'asc' }],
        take: takeLimit,
        skip: skipOffset
      }),
      prisma.supplierInvoice.count({ where })
    ]);

    const now = new Date();
    const formatted = invoices.map((inv) => {
      const isPastDue = new Date(inv.dueDate) < now && inv.remainingAmount > 0;
      const effectiveStatus = isPastDue && inv.status !== 'PAID' ? 'OVERDUE' : inv.status;
      return { ...inv, status: effectiveStatus, isOverdue: isPastDue };
    });

    res.json({ invoices: formatted, totalCount });
  } catch (error) {
    console.error('Error fetching supplier invoices:', error);
    res.status(500).json({ error: 'Gagal mengambil data faktur pembelian' });
  }
});

// GET /api/bengkel/supplier-invoices/:id
router.get('/:id', requirePermission(['inventory.po', 'warehouse.view', 'warehouse.inbound', 'reports.view']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { id } = req.params;

    const invoice = await prisma.supplierInvoice.findFirst({
      where: { id: String(id), tenantId },
      include: {
        supplier: true,
        items: {
          include: {
            product: {
              select: { id: true, name: true, barcode: true, stock: true, brand: true, storageLocation: true }
            }
          }
        },
        payments: { orderBy: { paymentDate: 'desc' } }
      }
    });

    if (!invoice) {
      return res.status(404).json({ error: 'Faktur pembelian tidak ditemukan' });
    }

    res.json(invoice);
  } catch (error) {
    console.error('Error fetching invoice detail:', error);
    res.status(500).json({ error: 'Gagal memuat rincian faktur pembelian' });
  }
});

// POST /api/bengkel/supplier-invoices (Simpan Faktur Masuk + Update Stok & HPP Moving Average Akurat)
router.post('/', requirePermission(['inventory.po', 'warehouse.inbound']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const currentUserId = Number(req.user?.id);
    if (!currentUserId) return res.status(401).json({ error: 'Sesi pengguna tidak valid' });

    const {
      supplierId,
      invoiceNumber,
      invoiceDate = new Date().toISOString(),
      paymentTerm = 'NET_30',
      customDueDate,
      taxAmount = 0,
      cashPocket,
      notes,
      receivedBy,
      proofImageUrl,
      items = []
    } = req.body;

    if (!supplierId) return res.status(400).json({ error: 'Supplier wajib dipilih' });
    if (!invoiceNumber || !String(invoiceNumber).trim()) {
      return res.status(400).json({ error: 'Nomor nota / faktur fisik supplier wajib diisi' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Minimal 1 suku cadang wajib dimasukkan ke dalam nota' });
    }

    const parsedSupplierId = parseInt(String(supplierId), 10);
    if (isNaN(parsedSupplierId)) return res.status(400).json({ error: 'ID supplier tidak valid' });

    const parsedTax = Number(taxAmount);
    if (!Number.isFinite(parsedTax) || parsedTax < 0) {
      return res.status(400).json({ error: 'Nominal pajak tidak boleh negatif' });
    }

    // Validate item qty & buyPrice strictly
    for (const item of items) {
      const q = Number(item?.qty);
      const bp = Number(item?.buyPrice);
      const pid = parseInt(String(item?.productId), 10);
      if (isNaN(pid) || !Number.isInteger(q) || q < 1 || !Number.isFinite(bp) || bp < 0) {
        return res.status(400).json({ error: 'Item faktur tidak valid (productId, qty >= 1, dan buyPrice >= 0 wajib benar).' });
      }
    }

    const supplier = await prisma.supplier.findFirst({
      where: { id: parsedSupplierId, tenantId }
    });
    if (!supplier) {
      return res.status(404).json({ error: 'Supplier tidak ditemukan atau tidak memiliki akses', code: 'FOREIGN_SUPPLIER_REJECTED' });
    }

    const existing = await prisma.supplierInvoice.findFirst({
      where: {
        tenantId,
        supplierId: supplier.id,
        invoiceNumber: String(invoiceNumber).trim()
      }
    });
    if (existing) {
      return res.status(400).json({
        error: `Nomor nota "${invoiceNumber}" dari supplier ${supplier.name} sudah pernah dicatat sebelumnya.`
      });
    }

    const productIds = Array.from(new Set(items.map((i: any) => parseInt(String(i.productId), 10))));
    const validProducts = await prisma.product.findMany({
      where: { id: { in: productIds }, tenantId, deletedAt: null }
    });
    if (validProducts.length !== productIds.length) {
      return res.status(404).json({ error: 'Beberapa suku cadang tidak ditemukan dalam katalog bengkel ini', code: 'FOREIGN_PRODUCT_REJECTED' });
    }

    const prodMap = new Map(validProducts.map((p) => [p.id, p]));

    let subtotal = 0;
    const lineItems: Array<{ productId: number; partName: string; qty: number; buyPrice: number; subtotal: number }> = [];
    // Aggregate duplicate productId lines so Moving Average HPP is mathematically exact
    const productAgg = new Map<number, { totalQty: number; totalCost: number }>();

    for (const item of items) {
      const pid = parseInt(String(item.productId), 10);
      const prod = prodMap.get(pid)!;
      const qty = parseInt(String(item.qty), 10);
      const buyPrice = Math.round(Number(item.buyPrice));
      const itemSubtotal = qty * buyPrice;
      subtotal += itemSubtotal;

      lineItems.push({
        productId: pid,
        partName: item.partName ? String(item.partName).trim() : prod.name,
        qty,
        buyPrice,
        subtotal: itemSubtotal
      });

      const prevAgg = productAgg.get(pid) || { totalQty: 0, totalCost: 0 };
      prevAgg.totalQty += qty;
      prevAgg.totalCost += itemSubtotal;
      productAgg.set(pid, prevAgg);
    }

    const totalAmount = subtotal + Math.round(parsedTax);
    const parsedInvoiceDate = !isNaN(new Date(invoiceDate).getTime()) ? new Date(invoiceDate) : new Date();
    const dueDate = calculateDueDate(parsedInvoiceDate, paymentTerm, customDueDate);

    const isCash = paymentTerm === 'CASH';
    const initialPaid = isCash ? totalAmount : 0;
    const initialRemaining = isCash ? 0 : totalAmount;
    const initialStatus = isCash ? 'PAID' : 'UNPAID';
    const resolvedCashPocket = cashPocket && ['LACI_KASIR', 'KAS_OPERASIONAL', 'BANK_ACCOUNT'].includes(String(cashPocket).toUpperCase())
      ? String(cashPocket).toUpperCase()
      : 'LACI_KASIR';

    const result = await prisma.$transaction(async (tx) => {
      const inv = await tx.supplierInvoice.create({
        data: {
          tenantId,
          supplierId: supplier.id,
          invoiceNumber: String(invoiceNumber).trim(),
          invoiceDate: parsedInvoiceDate,
          paymentTerm,
          dueDate,
          subtotal,
          taxAmount: Math.round(parsedTax),
          totalAmount,
          paidAmount: initialPaid,
          remainingAmount: initialRemaining,
          status: initialStatus,
          notes: notes ? String(notes).trim() : null,
          receivedBy: receivedBy ? String(receivedBy).trim() : null,
          proofImageUrl: proofImageUrl ? String(proofImageUrl).trim() : null,
          items: {
            create: lineItems.map((p) => ({
              tenantId,
              productId: p.productId,
              partName: p.partName,
              qty: p.qty,
              buyPrice: p.buyPrice,
              subtotal: p.subtotal
            }))
          }
        },
        include: { items: true }
      });

      // Update Stock & Moving Average HPP using aggregated per-product totals
      for (const [pid, agg] of productAgg.entries()) {
        const freshProd = await tx.product.findFirst({ where: { id: pid, tenantId } });
        const oldStock = Math.max(0, freshProd?.stock || 0);
        const oldBuyPrice = Number(freshProd?.buyPrice || 0);
        const weightedHPP = (oldStock + agg.totalQty > 0)
          ? Math.round(((oldStock * oldBuyPrice) + agg.totalCost) / (oldStock + agg.totalQty))
          : Math.round(agg.totalCost / Math.max(1, agg.totalQty));

        await tx.product.updateMany({
          where: { id: pid, tenantId },
          data: {
            stock: { increment: agg.totalQty },
            buyPrice: weightedHPP
          }
        });
      }

      if (isCash) {
        await tx.supplierInvoicePayment.create({
          data: {
            tenantId,
            invoiceId: inv.id,
            amount: totalAmount,
            paymentMethod: 'CASH',
            paymentDate: parsedInvoiceDate,
            notes: 'Pembayaran tunai langsung (COD) saat barang diterima',
            referenceNo: `COD-${inv.invoiceNumber}`
          }
        });

        await tx.cashFlow.create({
          data: {
            tenantId,
            outletId: (req as any).outletId || null,
            type: 'Pengeluaran',
            category: 'Pembelian Stok - Tunai (COD)',
            cashPocket: resolvedCashPocket,
            status: 'APPROVED',
            amount: totalAmount,
            description: `Pembelian Suku Cadang Tunai Nota #${inv.invoiceNumber} (${supplier.name})`,
            userId: currentUserId,
            date: parsedInvoiceDate
          }
        });
      }

      return inv;
    });

    AuditLogger.log({
      tenantId,
      action: 'SUPPLIER_INVOICE_CREATED',
      resource: 'SUPPLIER_INVOICE',
      resourceId: result.invoiceNumber,
      description: `Faktur pembelian #${result.invoiceNumber} (${supplier.name}) Rp ${result.totalAmount} (${paymentTerm})`,
      severity: 'INFO'
    }, req).catch(() => {});

    res.status(201).json({
      message: `Faktur pembelian #${result.invoiceNumber} berhasil disimpan. Stok suku cadang telah bertambah.`,
      invoice: result
    });
  } catch (error: any) {
    console.error('Error creating supplier invoice:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal menyimpan faktur pembelian suku cadang' });
  }
});

// POST /api/bengkel/supplier-invoices/:id/payments (Atomic anti-TOCTOU overpayment protection)
router.post('/:id/payments', requirePermission(['inventory.po', 'cashflow.manage']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const currentUserId = Number(req.user?.id);
    if (!currentUserId) return res.status(401).json({ error: 'Sesi pengguna tidak valid' });

    const { id } = req.params;
    const {
      amount,
      paymentMethod = 'BANK_TRANSFER',
      paymentDate = new Date().toISOString(),
      referenceNo,
      notes
    } = req.body;

    const payAmount = Math.round(Number(amount));
    if (!Number.isFinite(payAmount) || payAmount <= 0) {
      return res.status(400).json({ error: 'Nominal pembayaran harus lebih besar dari 0' });
    }
    const parsedPayDate = !isNaN(new Date(paymentDate).getTime()) ? new Date(paymentDate) : new Date();

    const result = await prisma.$transaction(async (tx) => {
      // Serialize concurrent payments/deletes on the same SupplierInvoice
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sup_inv:${tenantId}:${String(id)}`}))`;

      const invoice = await tx.supplierInvoice.findFirst({
        where: { id: String(id), tenantId },
        include: { supplier: true }
      });

      if (!invoice) {
        throw Object.assign(new Error('Faktur tidak ditemukan atau tidak memiliki akses'), { statusCode: 404 });
      }
      if (invoice.status === 'PAID' || invoice.remainingAmount <= 0) {
        throw Object.assign(new Error('Faktur ini sudah lunas seluruhnya'), { statusCode: 400, code: 'INVOICE_ALREADY_PAID' });
      }
      if (payAmount > invoice.remainingAmount) {
        throw Object.assign(
          new Error(`Nominal pembayaran (Rp ${payAmount.toLocaleString('id-ID')}) melebihi sisa hutang (Rp ${invoice.remainingAmount.toLocaleString('id-ID')})`),
          { statusCode: 400, code: 'OVERPAYMENT_REJECTED' }
        );
      }

      const newPaidAmount = invoice.paidAmount + payAmount;
      const newRemainingAmount = Math.max(0, invoice.totalAmount - newPaidAmount);
      const newStatus = newRemainingAmount <= 0 ? 'PAID' : 'PARTIAL';

      const payment = await tx.supplierInvoicePayment.create({
        data: {
          tenantId,
          invoiceId: invoice.id,
          amount: payAmount,
          paymentMethod,
          paymentDate: parsedPayDate,
          referenceNo: referenceNo ? String(referenceNo).trim() : null,
          notes: notes ? String(notes).trim() : null
        }
      });

      const updatedInvoice = await tx.supplierInvoice.update({
        where: { id: invoice.id },
        data: {
          paidAmount: newPaidAmount,
          remainingAmount: newRemainingAmount,
          status: newStatus
        }
      });

      if (paymentMethod !== 'DANA_PRIBADI_OWNER') {
        const isCashMethod = String(paymentMethod).toUpperCase() === 'CASH';
        const methodLabel = isCashMethod ? 'Kas Laci Kasir' : 'Transfer Bank';
        await tx.cashFlow.create({
          data: {
            tenantId,
            outletId: (req as any).outletId || null,
            type: 'Pengeluaran',
            category: 'Pembayaran Hutang Supplier',
            cashPocket: isCashMethod ? 'LACI_KASIR' : 'BANK_ACCOUNT',
            status: 'APPROVED',
            amount: payAmount,
            description: `Pelunasan/Cicilan Hutang Nota #${invoice.invoiceNumber} (${invoice.supplier.name}) via ${methodLabel}${referenceNo ? ` [Ref: ${referenceNo}]` : ''}`,
            userId: currentUserId,
            date: parsedPayDate
          }
        });
      }

      return { payment, updatedInvoice, invoiceNumber: invoice.invoiceNumber, newStatus, newRemainingAmount };
    });

    AuditLogger.log({
      tenantId,
      action: 'SUPPLIER_INVOICE_PAYMENT',
      resource: 'SUPPLIER_INVOICE',
      resourceId: result.invoiceNumber,
      description: `Pembayaran Rp ${payAmount} (${paymentMethod}) untuk faktur #${result.invoiceNumber}`,
      severity: 'INFO'
    }, req).catch(() => {});

    res.status(201).json({
      message: result.newStatus === 'PAID'
        ? `Faktur #${result.invoiceNumber} telah LUNAS.`
        : `Pembayaran Rp ${payAmount.toLocaleString('id-ID')} berhasil dicatat. Sisa hutang: Rp ${result.newRemainingAmount.toLocaleString('id-ID')}`,
      payment: result.payment,
      invoice: result.updatedInvoice
    });
  } catch (error: any) {
    console.error('Error processing supplier invoice payment:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal memproses pembayaran faktur supplier', code: error.code });
  }
});

// DELETE /api/bengkel/supplier-invoices/:id (Supervisor only + atomic lock & stock check)
router.delete('/:id', requirePermission(['inventory.po', 'pos.void']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    if (!isBengkelSupervisor(req.user)) {
      return res.status(403).json({ error: 'Hanya Owner/Manager yang dapat menghapus faktur pembelian supplier.', code: 'FORBIDDEN_SUPERVISOR_ONLY' });
    }
    const { id } = req.params;

    const deletedNumber = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sup_inv:${tenantId}:${String(id)}`}))`;

      const invoice = await tx.supplierInvoice.findFirst({
        where: { id: String(id), tenantId },
        include: { items: true, payments: true }
      });

      if (!invoice) {
        throw Object.assign(new Error('Faktur tidak ditemukan'), { statusCode: 404 });
      }
      if (invoice.payments.length > 0) {
        throw Object.assign(
          new Error('Faktur yang sudah memiliki riwayat pembayaran tidak dapat dihapus langsung.'),
          { statusCode: 400 }
        );
      }

      for (const item of invoice.items) {
        const decremented = await tx.product.updateMany({
          where: { id: item.productId, tenantId, stock: { gte: item.qty } },
          data: { stock: { decrement: item.qty } }
        });
        if (decremented.count === 0) {
          throw Object.assign(
            new Error(`Stok "${item.partName}" sudah terpakai/terjual sebagian sehingga faktur tidak dapat dibatalkan penuh.`),
            { statusCode: 400, code: 'STOCK_ALREADY_CONSUMED' }
          );
        }
      }

      await tx.supplierInvoice.deleteMany({
        where: { id: invoice.id, tenantId }
      });
      return invoice.invoiceNumber;
    });

    AuditLogger.log({
      tenantId,
      action: 'SUPPLIER_INVOICE_DELETED',
      resource: 'SUPPLIER_INVOICE',
      resourceId: deletedNumber,
      description: `Faktur pembelian #${deletedNumber} dihapus dan stok dikembalikan`,
      severity: 'WARNING'
    }, req).catch(() => {});

    res.json({
      message: `Faktur #${deletedNumber} berhasil dihapus dan penambahan stok telah dikembalikan.`
    });
  } catch (error: any) {
    console.error('Error deleting supplier invoice:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal menghapus faktur supplier', code: error.code });
  }
});

export default router;
