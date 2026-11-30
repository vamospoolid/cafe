import prisma from '../db';
import { Router, Request, Response } from 'express';
import { authenticateToken, requireAdmin, requirePermission } from '../middlewares/authMiddleware';
import { paymentService } from '../services/PaymentService';
import { TenantContext } from '../utils/tenantContext';
import { resolveTenantFromRequest } from '../middlewares/tenantResolver';
import { verifyTableQrToken, verifyReceiptToken } from '../utils/publicTokens';
import { convertStaticToDynamicQris, buildFallbackStaticQris, isValidStaticQris } from '../utils/qrisDynamicGenerator';
import { AuditLogger } from '../services/AuditLogger';

const router = Router();

/**
 * ─── LEVEL 1: SAAS BILLING ENDPOINTS ───────────────────────────────────────
 */

/**
 * POST /api/payments/saas/create-invoice
 * Membuat invoice tagihan paket langganan SaaS & Snap Token
 */
router.get('/saas/invoices', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = TenantContext.getTenantId() || user?.tenantId ;

    const invoices = await paymentService.getTenantInvoices(tenantId);
    return res.json(invoices);
  } catch (err: any) {
    console.error('[Payment API /saas/invoices Error]', err);
    return res.status(500).json({ error: 'Gagal memuat riwayat invoice' });
  }
});

router.post('/saas/create-invoice', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = TenantContext.getTenantId() || user?.tenantId ;
    const { planCode, billingCycle } = req.body;

    if (!planCode) {
      return res.status(400).json({ error: 'planCode wajib dipilih' });
    }

    const result = await paymentService.createSaaSInvoice(tenantId, planCode, billingCycle || 'MONTHLY');
    return res.json(result);
  } catch (err: any) {
    console.error('[Payment API /saas/create-invoice Error]', err);
    return res.status(500).json({ error: err.message || 'Gagal membuat invoice langganan' });
  }
});

/**
 * ─── LEVEL 2: TENANT POS BYOK CONFIGURATION & CHARGE ───────────────────────
 */

/**
 * GET /api/payments/tenant-config
 * Mengambil konfigurasi Midtrans tenant
 */
router.get('/tenant-config', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = TenantContext.getTenantId() || user?.tenantId ;

    const config = await paymentService.getTenantPaymentConfig(tenantId);
    return res.json(config);
  } catch (err: any) {
    console.error('[Payment API /tenant-config Error]', err);
    return res.status(500).json({ error: 'Gagal memuat konfigurasi pembayaran' });
  }
});

/**
 * POST /api/payments/tenant-config
 * Menyimpan konfigurasi Midtrans tenant (BYOK Server Key)
 */
router.post('/tenant-config', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = TenantContext.getTenantId() || user?.tenantId ;

    const updated = await paymentService.updateTenantPaymentConfig(tenantId, req.body);
    return res.json({
      success: true,
      message: 'Konfigurasi Midtrans tenant berhasil disimpan.',
      config: updated
    });
  } catch (err: any) {
    console.error('[Payment API /tenant-config update Error]', err);
    return res.status(500).json({ error: err.message || 'Gagal menyimpan konfigurasi Midtrans' });
  }
});

/**
 * GET /api/payments/qris-config
 * Mengambil konfigurasi QRIS Statis EMVCo & status Midtrans tenant (Dual QRIS Kafe/POS)
 */
router.get('/qris-config', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = TenantContext.getTenantId() || user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia.' });
    }
    const [config, settings, tenant] = await Promise.all([
      prisma.tenantPaymentConfig.findUnique({ where: { tenantId } }),
      prisma.settings.findFirst({ where: { tenantId }, select: { storeName: true } }),
      prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } })
    ]);
    const rawStatic = config?.qrisStaticPayload || '';
    return res.json({
      qrisStaticPayload: rawStatic,
      hasCustomQris: isValidStaticQris(rawStatic),
      isMidtransEnabled: Boolean(config?.isMidtransEnabled && config?.serverKey),
      midtransMode: config?.midtransMode || 'SANDBOX',
      storeName: settings?.storeName || tenant?.name || 'Kafe & Resto'
    });
  } catch (err: any) {
    console.error('[Payment API /qris-config GET Error]', err);
    return res.status(500).json({ error: 'Gagal memuat konfigurasi QRIS tenant.' });
  }
});

/**
 * POST /api/payments/qris-config
 * Menyimpan / menghapus string QRIS Statis EMVCo tenant (konversi otomatis ke QRIS Dinamis 0% fee)
 */
router.post('/qris-config', authenticateToken, requirePermission('settings.manage'), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = TenantContext.getTenantId() || user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia.' });
    }
    const rawPayload = String(req.body?.qrisStaticPayload || '').trim();
    if (rawPayload && !isValidStaticQris(rawPayload)) {
      return res.status(400).json({
        error: 'Format string QRIS Statis tidak valid. Pastikan diawali "000201" (standar EMVCo QRIS Indonesia).',
        code: 'INVALID_QRIS_PAYLOAD'
      });
    }

    const updated = await prisma.tenantPaymentConfig.upsert({
      where: { tenantId },
      create: {
        tenantId,
        qrisStaticPayload: rawPayload || null
      },
      update: {
        qrisStaticPayload: rawPayload || null
      }
    });

    await AuditLogger.log({
      tenantId,
      action: 'QRIS_CONFIG_UPDATED',
      resource: 'PAYMENT_CONFIG',
      resourceId: tenantId,
      description: rawPayload
        ? 'Memperbarui payload QRIS Statis EMVCo tenant untuk QRIS Dinamis POS & Delivery.'
        : 'Menghapus payload QRIS Statis EMVCo tenant.',
      severity: 'WARNING'
    }, req);

    return res.json({
      success: true,
      message: rawPayload ? 'QRIS Statis berhasil disimpan & siap digunakan sebagai QRIS Dinamis.' : 'QRIS Statis berhasil dihapus.',
      qrisStaticPayload: updated.qrisStaticPayload || '',
      hasCustomQris: isValidStaticQris(updated.qrisStaticPayload || '')
    });
  } catch (err: any) {
    console.error('[Payment API /qris-config POST Error]', err);
    return res.status(500).json({ error: err.message || 'Gagal menyimpan konfigurasi QRIS.' });
  }
});

/**
 * POST /api/payments/pos/generate-qris
 * Menghasilkan Dual QRIS (EMVCo Dynamic QRIS 0% fee + info ketersediaan Midtrans) untuk POS Kasir & Delivery
 */
router.post('/pos/generate-qris', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = TenantContext.getTenantId() || user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia.' });
    }

    const orderId = req.body?.orderId ? Number(req.body.orderId) : null;
    let exactAmount = Math.round(Number(req.body?.amount) || 0);
    let orderNumber: string | null = null;
    let trackingCode: string | null = null;
    let deliveryFee = 0;

    if (orderId) {
      const order = await prisma.order.findFirst({
        where: { id: orderId, tenantId },
        select: { id: true, orderNumber: true, trackingCode: true, total: true, dpApplied: true, deliveryFee: true, status: true }
      });
      if (!order) {
        return res.status(404).json({ error: 'Pesanan tidak ditemukan pada tenant ini.' });
      }
      if (order.status === 'Paid') {
        return res.json({ alreadyPaid: true, orderNumber: order.orderNumber, message: 'Pesanan ini sudah lunas.' });
      }
      if (order.status === 'Void') {
        return res.status(400).json({ error: 'Pesanan sudah dibatalkan (Void).' });
      }
      exactAmount = Math.max(0, Math.round(Number(order.total || 0) - Number(order.dpApplied || 0)));
      orderNumber = order.orderNumber;
      trackingCode = order.trackingCode || null;
      deliveryFee = Math.max(0, Number(order.deliveryFee || 0));
    }

    if (exactAmount <= 0) {
      return res.status(400).json({ error: 'Nominal tagihan QRIS harus lebih dari Rp 0.' });
    }

    const [paymentConfig, settings, tenant] = await Promise.all([
      prisma.tenantPaymentConfig.findUnique({ where: { tenantId } }),
      prisma.settings.findFirst({ where: { tenantId }, select: { storeName: true } }),
      prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } })
    ]);

    const merchantName = settings?.storeName || tenant?.name || 'KAFE POS';
    const rawStatic = paymentConfig?.qrisStaticPayload || '';
    const hasCustomQris = isValidStaticQris(rawStatic);
    const staticSource = hasCustomQris ? rawStatic : buildFallbackStaticQris(merchantName, 'INDONESIA');
    const qrisDynamicString = convertStaticToDynamicQris(staticSource, exactAmount);

    return res.json({
      alreadyPaid: false,
      amount: exactAmount,
      deliveryFee,
      orderNumber,
      trackingCode,
      merchantName,
      hasCustomQris,
      isMidtransEnabled: Boolean(paymentConfig?.isMidtransEnabled && paymentConfig?.serverKey),
      midtransMode: paymentConfig?.midtransMode || 'SANDBOX',
      qrisDynamicString
    });
  } catch (err: any) {
    console.error('[Payment API /pos/generate-qris Error]', err);
    return res.status(500).json({ error: err.message || 'Gagal membuat QRIS Dinamis POS.' });
  }
});

/**
 * POST /api/payments/public/generate-qris/:trackingCode
 * Endpoint publik (Zero-IDOR via trackingCode) menghasilkan EMVCo Dynamic QRIS nominal tepat
 * termasuk ongkir terbaru untuk pesanan Delivery Kafe (COD -> QRIS di pintu rumah / Bayar via WA).
 */
router.post('/public/generate-qris/:trackingCode', async (req: Request, res: Response) => {
  try {
    const cleanCode = String(req.params.trackingCode || '').trim().toUpperCase();
    if (!cleanCode || cleanCode.length < 5) {
      return res.status(400).json({ error: 'Kode pelacakan tidak valid.' });
    }

    const order = await prisma.order.findFirst({
      where: { trackingCode: cleanCode },
      include: { tenant: { select: { id: true, name: true } } }
    });
    if (!order || !order.tenantId) {
      return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });
    }
    if (order.status === 'Paid') {
      return res.json({ alreadyPaid: true, orderNumber: order.orderNumber, message: 'Pesanan ini sudah lunas.' });
    }
    if (order.status === 'Void') {
      return res.status(400).json({ error: 'Pesanan ini telah dibatalkan.' });
    }

    const payableAmount = Math.max(0, Math.round(Number(order.total || 0) - Number(order.dpApplied || 0)));
    if (payableAmount <= 0) {
      return res.json({ alreadyPaid: true, orderNumber: order.orderNumber, message: 'Tagihan pesanan Rp 0.' });
    }

    const [paymentConfig, settings] = await Promise.all([
      prisma.tenantPaymentConfig.findUnique({ where: { tenantId: order.tenantId } }),
      prisma.settings.findFirst({ where: { tenantId: order.tenantId }, select: { storeName: true } })
    ]);

    const merchantName = settings?.storeName || order.tenant?.name || 'KAFE POS';
    const rawStatic = paymentConfig?.qrisStaticPayload || '';
    const hasCustomQris = isValidStaticQris(rawStatic);
    const staticSource = hasCustomQris ? rawStatic : buildFallbackStaticQris(merchantName, 'INDONESIA');
    const qrisDynamicString = convertStaticToDynamicQris(staticSource, payableAmount);

    return res.json({
      alreadyPaid: false,
      orderNumber: order.orderNumber,
      trackingCode: order.trackingCode,
      baseAmount: Math.max(0, payableAmount - Number(order.deliveryFee || 0)),
      pickupFee: 0,
      deliveryFee: Math.max(0, Number(order.deliveryFee || 0)),
      uniqueCode: 0,
      qrisUniqueAmount: payableAmount,
      qrisDynamicString,
      hasCustomQris,
      isMidtransEnabled: Boolean(paymentConfig?.isMidtransEnabled && paymentConfig?.serverKey),
      merchantName
    });
  } catch (err: any) {
    console.error('[Payment API /public/generate-qris Error]', err);
    return res.status(500).json({ error: err.message || 'Gagal menghasilkan QRIS Dinamis pesanan.' });
  }
});

/**
 * POST /api/payments/pos/charge-order
 * Menghasilkan Snap Token untuk pesanan kasir POS (Level 2)
 */
router.post('/pos/charge-order', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = TenantContext.getTenantId() || user?.tenantId ;
    const { orderId } = req.body;

    if (!orderId) {
      return res.status(400).json({ error: 'orderId wajib diisi' });
    }

    const result = await paymentService.createPOSTransaction(tenantId, Number(orderId));
    return res.json(result);
  } catch (err: any) {
    console.error('[Payment API /pos/charge-order Error]', err);
    return res.status(500).json({ error: err.message || 'Gagal memproses pembayaran Midtrans kasir' });
  }
});

/**
 * POST /api/payments/public/charge-dinein
 * Menghasilkan Snap Token untuk pesanan meja pelanggan QR Dine-In (Tanpa Token Kasir)
 * Wajib verifikasi tenant context / signed QR token dan menolak order yang sudah Paid/Void.
 */
router.post('/public/charge-dinein', async (req: Request, res: Response) => {
  try {
    const { orderId, tenantId: rawTenantId, tenantSlug: rawTenantSlug, tableToken, receiptToken } = req.body || {};
    if (!orderId) {
      return res.status(400).json({ error: 'orderId wajib diisi' });
    }

    const verifiedTable = tableToken ? verifyTableQrToken(String(tableToken)) : null;
    if (tableToken && !verifiedTable) {
      return res.status(401).json({ error: 'Token QR meja tidak valid.', code: 'INVALID_TABLE_TOKEN' });
    }
    const verifiedReceipt = receiptToken ? verifyReceiptToken(String(receiptToken)) : null;
    if (receiptToken && !verifiedReceipt) {
      return res.status(401).json({ error: 'Token pesanan tidak valid.', code: 'INVALID_RECEIPT_TOKEN' });
    }

    let resolvedTenantId: string | null =
      verifiedTable?.tenantId ||
      verifiedReceipt?.tenantId ||
      (rawTenantId ? String(rawTenantId).trim() : null) ||
      (req.headers['x-tenant-id'] as string) ||
      null;

    if (!resolvedTenantId && rawTenantSlug) {
      const tenant = await prisma.tenant.findUnique({ where: { slug: String(rawTenantSlug).trim().toLowerCase() }, select: { id: true } });
      if (tenant) resolvedTenantId = tenant.id;
    }

    if (!resolvedTenantId) {
      const resolved = await resolveTenantFromRequest(req);
      if (resolved?.id) resolvedTenantId = resolved.id;
    }

    if (!resolvedTenantId) {
      return res.status(400).json({ error: 'Tenant context atau token QR meja wajib disertakan untuk pembayaran mandiri.', code: 'MISSING_TENANT_CONTEXT' });
    }

    const order = await prisma.order.findFirst({
      where: {
        id: Number(orderId),
        tenantId: resolvedTenantId
      }
    });

    if (!order) {
      return res.status(404).json({ error: 'Pesanan tidak ditemukan pada restoran ini.' });
    }

    if (verifiedTable && order.tableId && order.tableId !== verifiedTable.tableId) {
      return res.status(403).json({ error: 'Token QR meja tidak cocok dengan pesanan ini.', code: 'TABLE_TOKEN_MISMATCH' });
    }

    const orderStatusUpper = String(order.status || '').toUpperCase();
    if (orderStatusUpper === 'PAID' || orderStatusUpper === 'VOID' || orderStatusUpper === 'CANCELLED') {
      return res.status(400).json({
        error: `Pesanan ini tidak dapat dibayar lagi karena sudah berstatus ${order.status}.`,
        code: 'ORDER_NOT_PAYABLE'
      });
    }

    const result = await paymentService.createPOSTransaction(resolvedTenantId, order.id);
    return res.json(result);
  } catch (err: any) {
    console.error('[Payment API /public/charge-dinein Error]', err);
    return res.status(500).json({ error: err.message || 'Gagal memproses pembayaran QRIS pesanan meja' });
  }
});

/**
 * POST /api/payments/pos/charge-laundry
 * Menghasilkan Snap Token untuk pesanan Laundry kasir POS (Level 2)
 */
router.post('/pos/charge-laundry', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = TenantContext.getTenantId() || user?.tenantId;
    const { laundryOrderId } = req.body;

    if (!laundryOrderId) {
      return res.status(400).json({ error: 'laundryOrderId wajib diisi' });
    }

    const result = await paymentService.createLaundryTransaction(tenantId, String(laundryOrderId));
    return res.json(result);
  } catch (err: any) {
    console.error('[Payment API /pos/charge-laundry Error]', err);
    return res.status(500).json({ error: err.message || 'Gagal memproses pembayaran Midtrans laundry' });
  }
});

/**
 * POST /api/payments/public/charge-tracking
 * Menghasilkan Snap Token untuk pesanan pelanggan dari halaman Customer Live Tracking (/track/:code)
 */
router.post('/public/charge-tracking', async (req: Request, res: Response) => {
  try {
    const { trackingCode } = req.body;
    if (!trackingCode) {
      return res.status(400).json({ error: 'trackingCode wajib diisi' });
    }

    const cleanCode = String(trackingCode).trim().toUpperCase();

    // 1. Cek di Kafe Order
    const cafeOrder = await prisma.order.findFirst({
      where: { trackingCode: cleanCode }
    });

    if (cafeOrder) {
      const tenantId = cafeOrder.tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak valid untuk pesanan ini' });
      }
      const result = await paymentService.createPOSTransaction(tenantId, cafeOrder.id);
      return res.json({
        vertical: 'CAFE',
        ...result
      });
    }

    // 2. Cek di Laundry Order
    const laundryOrder = await prisma.laundryOrder.findFirst({
      where: { trackingCode: cleanCode }
    });

    if (laundryOrder) {
      const tenantId = laundryOrder.tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak valid untuk pesanan ini' });
      }
      const result = await paymentService.createLaundryTransaction(tenantId, laundryOrder.id);
      return res.json({
        vertical: 'LAUNDRY',
        ...result
      });
    }

    return res.status(404).json({ error: 'Pesanan tidak ditemukan dengan kode pelacakan tersebut' });
  } catch (err: any) {
    console.error('[Payment API /public/charge-tracking Error]', err);
    return res.status(500).json({ error: err.message || 'Gagal memproses Snap Token pelacakan' });
  }
});

/**
 * ─── UNIVERSAL WEBHOOK RECEIVER (NO AUTH MIDDLEWARE) ───────────────────────
 */
router.post('/midtrans/webhook', async (req: Request, res: Response) => {
  try {
    const result = await paymentService.handleWebhook(req.body);
    return res.status(200).json(result);
  } catch (err: any) {
    console.error('[Payment API /midtrans/webhook Error]', err);
    return res.status(400).json({ error: err.message || 'Webhook processing failed' });
  }
});

export default router;
