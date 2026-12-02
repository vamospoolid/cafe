import { Router, Response } from 'express';
import prisma from '../../db';
import { AuthRequest, requirePermission } from '../../middlewares/authMiddleware';
import { AuditLogger } from '../../services/AuditLogger';
import { isBengkelSupervisor, applyWorkOrderCommissions } from '../../utils/bengkelPricing';
import { whatsAppTriggerService } from '../../services/WhatsAppTriggerService';

const router = Router();

// Strict B2B Invoice state machine — PAID and VOID are terminal (prevents infinite commission/cashflow loop!)
const INVOICE_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['SENT', 'PARTIALLY_PAID', 'PAID', 'VOID'],
  SENT: ['PARTIALLY_PAID', 'PAID', 'OVERDUE', 'VOID'],
  PARTIALLY_PAID: ['PAID', 'OVERDUE', 'VOID'],
  OVERDUE: ['PARTIALLY_PAID', 'PAID', 'VOID'],
  PAID: [],
  VOID: []
};

// Helper generate Invoice Number: INV-YYYYMM-001 (atomic with advisory lock inside tx)
async function generateInvoiceNumber(tenantId: string, tx: any = prisma): Promise<string> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`bengkel_inv:${tenantId}`}))`;
  const now = new Date();
  const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
  const prefix = `INV-${ym}-`;

  const last = await tx.workOrderInvoice.findFirst({
    where: {
      tenantId,
      invoiceNumber: { startsWith: prefix }
    },
    orderBy: { invoiceNumber: 'desc' },
    select: { invoiceNumber: true }
  });

  let seq = 1;
  if (last?.invoiceNumber) {
    const parts = last.invoiceNumber.split('-');
    if (parts.length >= 3) {
      const lastSeq = parseInt(parts[2], 10);
      if (!isNaN(lastSeq)) seq = lastSeq + 1;
    }
  }

  return `${prefix}${String(seq).padStart(3, '0')}`;
}

// GET /api/bengkel/invoices
router.get('/', requirePermission(['pos.view', 'reports.view']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { status, customerId, search, limit, page } = req.query;
    const takeLimit = Math.min(200, Math.max(1, parseInt(String(limit || '100'), 10) || 100));
    const pageNum = Math.max(1, parseInt(String(page || '1'), 10) || 1);

    const where: any = { tenantId };
    if (status && typeof status === 'string' && status !== 'ALL') {
      where.status = status;
    }
    if (customerId) {
      const cid = parseInt(String(customerId), 10);
      if (!isNaN(cid)) where.customerId = cid;
    }
    if (search && typeof search === 'string') {
      where.OR = [
        { invoiceNumber: { contains: search, mode: 'insensitive' } },
        { billingName: { contains: search, mode: 'insensitive' } }
      ];
    }

    const invoices = await prisma.workOrderInvoice.findMany({
      where,
      include: {
        customer: { select: { id: true, name: true, phone: true } },
        workOrders: {
          include: {
            workOrder: {
              select: {
                id: true,
                spkNumber: true,
                vehiclePlate: true,
                totalAmount: true,
                status: true
              }
            }
          }
        }
      },
      orderBy: { createdAt: 'desc' },
      skip: (pageNum - 1) * takeLimit,
      take: takeLimit
    });

    res.json(invoices);
  } catch (error) {
    console.error('Error fetching invoices:', error);
    res.status(500).json({ error: 'Gagal memuat daftar invoice' });
  }
});

// GET /api/bengkel/invoices/:id
router.get('/:id', requirePermission(['pos.view', 'reports.view']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { id } = req.params;

    const invoice = await prisma.workOrderInvoice.findFirst({
      where: { id: String(id), tenantId },
      include: {
        customer: true,
        workOrders: {
          include: {
            workOrder: {
              include: {
                services: { include: { serviceType: true } },
                parts: {
                  include: {
                    product: { select: { id: true, name: true, barcode: true } }
                  }
                }
              }
            }
          }
        }
      }
    });

    if (!invoice) {
      return res.status(404).json({ error: 'Invoice tidak ditemukan' });
    }

    res.json(invoice);
  } catch (error) {
    console.error('Error fetching invoice detail:', error);
    res.status(500).json({ error: 'Gagal memuat rincian invoice' });
  }
});

// POST /api/bengkel/invoices (Generate invoice dari satu atau lebih SPK belum lunas)
router.post('/', requirePermission('pos.create'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { customerId, billingName, billingAddress, billingNpwp, workOrderIds, taxRate, dueDate, notes } = req.body;

    if (!billingName || !Array.isArray(workOrderIds) || workOrderIds.length === 0) {
      return res.status(400).json({ error: 'Nama penagihan dan minimal 1 SPK wajib dipilih' });
    }

    const uniqueWoIds = Array.from(new Set(workOrderIds.map((w: any) => String(w))));
    const parsedTaxRate = taxRate != null ? Number(taxRate) : 0;
    if (!Number.isFinite(parsedTaxRate) || parsedTaxRate < 0 || parsedTaxRate > 0.5) {
      return res.status(400).json({ error: 'Tarif pajak invoice tidak valid (harus 0 sampai 0.50)', code: 'INVALID_TAX_RATE' });
    }

    const invoice = await prisma.$transaction(async (tx) => {
      const workOrders = await tx.workOrder.findMany({
        where: {
          id: { in: uniqueWoIds },
          tenantId
        }
      });

      if (workOrders.length !== uniqueWoIds.length) {
        throw Object.assign(new Error('Beberapa SPK tidak valid atau milik tenant lain'), {
          statusCode: 400,
          code: 'FOREIGN_SPK_REJECTED'
        });
      }

      const invalidWo = workOrders.find((wo) => ['CANCELLED', 'PAID', 'DELIVERED'].includes(wo.status));
      if (invalidWo) {
        throw Object.assign(
          new Error(`SPK ${invalidWo.spkNumber} berstatus ${invalidWo.status} dan tidak dapat dimasukkan ke dalam invoice baru.`),
          { statusCode: 400, code: 'SPK_NOT_BILLABLE' }
        );
      }

      // Cegah SPK yang sama masuk ke lebih dari 1 invoice aktif (anti double-billing & double-commission)
      const alreadyInvoiced = await tx.workOrderInvoiceItem.findFirst({
        where: {
          workOrderId: { in: uniqueWoIds },
          invoice: {
            tenantId,
            status: { notIn: ['VOID'] }
          }
        },
        include: {
          invoice: { select: { invoiceNumber: true } },
          workOrder: { select: { spkNumber: true } }
        }
      });
      if (alreadyInvoiced) {
        throw Object.assign(
          new Error(`SPK ${alreadyInvoiced.workOrder?.spkNumber} sudah terdaftar pada Invoice ${alreadyInvoiced.invoice?.invoiceNumber}.`),
          { statusCode: 400, code: 'SPK_ALREADY_INVOICED' }
        );
      }

      let verifiedCustomerId: number | null = null;
      if (customerId !== undefined && customerId !== null && customerId !== '') {
        const cIdNum = parseInt(String(customerId), 10);
        if (isNaN(cIdNum)) throw Object.assign(new Error('ID pelanggan tidak valid'), { statusCode: 400 });
        const cust = await tx.customer.findFirst({ where: { id: cIdNum, tenantId } });
        if (!cust) {
          throw Object.assign(new Error('Pelanggan tidak ditemukan pada bengkel ini'), {
            statusCode: 404,
            code: 'FOREIGN_CUSTOMER_REJECTED'
          });
        }
        verifiedCustomerId = cust.id;
      }

      const subtotal = workOrders.reduce((sum, wo) => sum + Number(wo.totalAmount || 0), 0);
      const taxAmount = Math.round(subtotal * parsedTaxRate);
      const totalAmount = subtotal + taxAmount;
      const invoiceNumber = await generateInvoiceNumber(tenantId, tx);

      return tx.workOrderInvoice.create({
        data: {
          tenantId,
          invoiceNumber,
          customerId: verifiedCustomerId,
          billingName: String(billingName).trim(),
          billingAddress: billingAddress ? String(billingAddress).trim() : null,
          billingNpwp: billingNpwp ? String(billingNpwp).trim() : null,
          subtotal,
          taxRate: parsedTaxRate,
          taxAmount,
          totalAmount,
          paidAmount: 0,
          dueDate: dueDate && !isNaN(new Date(dueDate).getTime()) ? new Date(dueDate) : null,
          status: 'DRAFT',
          notes: notes ? String(notes).trim() : null,
          workOrders: {
            create: workOrders.map((wo) => ({
              tenantId,
              workOrderId: wo.id,
              amount: wo.totalAmount
            }))
          }
        },
        include: {
          workOrders: true
        }
      });
    });

    AuditLogger.log({
      tenantId,
      action: 'BENGKEL_INVOICE_CREATED',
      resource: 'WORK_ORDER_INVOICE',
      resourceId: invoice.invoiceNumber,
      description: `Invoice B2B ${invoice.invoiceNumber} dibuat untuk ${invoice.billingName} (Rp ${invoice.totalAmount})`,
      severity: 'INFO'
    }, req).catch(() => { });

    res.status(201).json(invoice);
  } catch (error: any) {
    console.error('Error creating invoice:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal membuat invoice', code: error.code });
  }
});

// PATCH /api/bengkel/invoices/:id/status (Strict state machine + Atomic anti-TOCTOU)
router.patch('/:id/status', requirePermission(['pos.create', 'cashflow.manage', 'pos.void']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const currentUserId = Number(req.user?.id);
    if (!currentUserId) return res.status(401).json({ error: 'Sesi pengguna tidak valid' });

    const { id } = req.params;
    const { status, paidAmount } = req.body;
    const targetStatus = String(status || '').trim().toUpperCase();

    if (!targetStatus) {
      return res.status(400).json({ error: 'Status invoice tujuan wajib diisi' });
    }

    if ((targetStatus === 'PAID' || targetStatus === 'VOID') && !isBengkelSupervisor(req.user)) {
      return res.status(403).json({
        error: 'Hanya Owner/Manager yang dapat menandai Invoice B2B sebagai PAID atau VOID.',
        code: 'FORBIDDEN_SUPERVISOR_ONLY'
      });
    }

    const updated = await prisma.$transaction(async (tx) => {
      const existing = await tx.workOrderInvoice.findFirst({
        where: { id: String(id), tenantId },
        include: {
          workOrders: {
            include: {
              workOrder: {
                include: { services: true }
              }
            }
          }
        }
      });

      if (!existing) {
        throw Object.assign(new Error('Invoice tidak ditemukan'), { statusCode: 404 });
      }

      const allowed = INVOICE_TRANSITIONS[existing.status] || [];
      if (!allowed.includes(targetStatus)) {
        throw Object.assign(
          new Error(`Transisi status invoice tidak diizinkan: ${existing.status} -> ${targetStatus}`),
          { statusCode: 400, code: 'INVALID_INVOICE_TRANSITION' }
        );
      }

      const isBecomingPaid = targetStatus === 'PAID';
      let nextPaidAmount = Number(existing.paidAmount || 0);
      if (paidAmount !== undefined && paidAmount !== null && paidAmount !== '') {
        const pNum = Math.round(Number(paidAmount));
        if (!Number.isFinite(pNum) || pNum < 0) {
          throw Object.assign(new Error('Nominal pembayaran invoice tidak valid'), { statusCode: 400 });
        }
        nextPaidAmount = Math.min(existing.totalAmount, pNum);
      } else if (isBecomingPaid) {
        nextPaidAmount = existing.totalAmount;
      }

      const incrementalCash = Math.max(0, nextPaidAmount - Number(existing.paidAmount || 0));

      // Atomic transition claim (anti-TOCTOU race on concurrent PAID requests!)
      const claimed = await tx.workOrderInvoice.updateMany({
        where: { id: existing.id, tenantId, status: existing.status },
        data: {
          status: targetStatus,
          paidAmount: nextPaidAmount
        }
      });
      if (claimed.count === 0) {
        throw Object.assign(new Error('Status invoice telah berubah oleh transaksi lain'), {
          statusCode: 409,
          code: 'INVOICE_CONCURRENT_CONFLICT'
        });
      }

      if (isBecomingPaid) {
        for (const item of existing.workOrders) {
          const wo = item.workOrder;
          if (!wo) continue;

          // Atomic SPK claim: ONLY credit commission if SPK wasn't already PAID/DELIVERED
          const woClaimed = await tx.workOrder.updateMany({
            where: {
              id: wo.id,
              tenantId,
              status: { notIn: ['PAID', 'DELIVERED', 'CANCELLED'] }
            },
            data: {
              status: 'PAID',
              paidAmount: wo.totalAmount
            }
          });

          if (woClaimed.count > 0) {
            await applyWorkOrderCommissions(tx, tenantId, wo, 1);
          }
        }
      }

      if ((isBecomingPaid || targetStatus === 'PARTIALLY_PAID') && incrementalCash > 0) {
        await tx.cashFlow.create({
          data: {
            tenantId,
            outletId: (req as any).outletId || null,
            type: 'Pemasukan',
            category: 'PELUNASAN_INVOICE_B2B',
            cashPocket: 'BANK_ACCOUNT',
            status: 'APPROVED',
            amount: incrementalCash,
            description: `Pelunasan Invoice B2B #${existing.invoiceNumber} (${existing.billingName})`,
            userId: currentUserId,
            date: new Date()
          }
        });
      }

      const fresh = await tx.workOrderInvoice.findFirst({
        where: { id: existing.id, tenantId }
      });
      return fresh!;
    });

    AuditLogger.log({
      tenantId,
      action: `BENGKEL_INVOICE_${targetStatus}`,
      resource: 'WORK_ORDER_INVOICE',
      resourceId: updated.invoiceNumber,
      description: `Status Invoice B2B ${updated.invoiceNumber} diubah ke ${targetStatus} (Paid: Rp ${updated.paidAmount})`,
      severity: targetStatus === 'VOID' ? 'WARNING' : 'INFO'
    }, req).catch(() => { });

    req.app.get('io')?.to(`tenant:${tenantId}`).emit('bengkel:invoice_updated', {
      invoiceId: updated.id,
      status: updated.status
    });

    res.json(updated);
  } catch (error: any) {
    console.error('Error updating invoice status:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal memperbarui status invoice', code: error.code });
  }
});

// POST /api/bengkel/invoices/:id/send-wa (Kirim tagihan Invoice B2B / Fleet ke WhatsApp PIC)
router.post(
  '/:id/send-wa',
  requirePermission(['pos.create', 'crm.manage', 'finance.view']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
      }
      const id = String(req.params.id || '').trim();
      const { phone } = req.body || {};

      const dispatch = await whatsAppTriggerService.triggerB2BInvoice(id, tenantId, phone);

      // Jika invoice masih berstatus DRAFT, otomatis naikkan ke SENT setelah dikirim tagihannya
      await prisma.workOrderInvoice.updateMany({
        where: { id, tenantId, status: 'DRAFT' },
        data: { status: 'SENT' }
      });

      AuditLogger.log({
        tenantId,
        action: 'BENGKEL_INVOICE_WA_SENT',
        resource: 'WORK_ORDER_INVOICE',
        resourceId: dispatch.invoiceNumber,
        description: `Tagihan Invoice B2B ${dispatch.invoiceNumber} dikirim ke WhatsApp ${dispatch.cleanPhone} (gateway=${dispatch.sent})`,
        severity: 'INFO'
      }, req).catch(() => {});

      res.json({
        success: true,
        gatewaySent: dispatch.sent,
        message: dispatch.message,
        phone: dispatch.phone,
        cleanPhone: dispatch.cleanPhone,
        waLink: dispatch.waLink,
        invoiceNumber: dispatch.invoiceNumber
      });
    } catch (error: any) {
      console.error('Error sending B2B invoice via WA:', error);
      res.status(error.statusCode || 500).json({
        error: error.message || 'Gagal mengirim tagihan Invoice B2B via WhatsApp'
      });
    }
  }
);

/**
 * Background Automation: Periksa invoice terkirim yang melewati dueDate -> OVERDUE (bukan DRAFT!)
 */
export async function runBengkelInvoiceOverdueCheck(): Promise<{ count: number }> {
  try {
    const now = new Date();
    const result = await prisma.workOrderInvoice.updateMany({
      where: {
        status: { in: ['SENT', 'PARTIALLY_PAID'] },
        dueDate: { lt: now }
      },
      data: {
        status: 'OVERDUE'
      }
    });
    if (result.count > 0) {
      console.log(`[Bengkel Cron] ${result.count} invoice B2B jatuh tempo otomatis diubah menjadi OVERDUE.`);
    }
    return { count: result.count };
  } catch (e) {
    console.error('[Bengkel Cron Overdue Error]', e);
    return { count: 0 };
  }
}

export default router;
