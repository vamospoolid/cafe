import { Router, Request, Response } from 'express';
import prisma from '../db';
import { resolveTenantFromRequest } from '../middlewares/tenantResolver';
import { verifyReceiptToken } from '../utils/publicTokens';

const router = Router();

function formatPublicPhone(rawPhone: string | null | undefined, revealFull: boolean): string | null {
  const cleaned = String(rawPhone || '').trim();
  if (!cleaned || cleaned.startsWith('WALKIN-')) return null;
  if (revealFull) return cleaned;
  const digits = cleaned.replace(/[^0-9+]/g, '');
  if (digits.length <= 6) return '***';
  return `${digits.slice(0, 4)}****${digits.slice(-3)}`;
}

async function resolvePublicInvoiceTenantId(
  req: Request,
  docNumber: string
): Promise<{ tenantId: string | null; hasVerifiedToken: boolean; error?: { status: number; body: any } }> {
  const rawReceiptToken = (req.query.t as string) || (req.query.token as string) || (req.query.receiptToken as string) || '';
  if (rawReceiptToken) {
    const verified = verifyReceiptToken(rawReceiptToken);
    if (!verified || verified.docNumber !== docNumber) {
      return {
        tenantId: null,
        hasVerifiedToken: false,
        error: { status: 401, body: { error: 'Token struk digital tidak valid atau tidak cocok dengan nomor nota.', code: 'INVALID_RECEIPT_TOKEN' } }
      };
    }
    return { tenantId: verified.tenantId, hasVerifiedToken: true };
  }

  const rawTenantId = (req.query.tenantId as string) || (req.headers['x-tenant-id'] as string) || '';
  if (rawTenantId.trim()) {
    return { tenantId: rawTenantId.trim(), hasVerifiedToken: false };
  }

  const rawSlug = (req.query.tenant as string) || (req.query.tenantSlug as string) || '';
  if (rawSlug.trim()) {
    const tenant = await prisma.tenant.findUnique({ where: { slug: rawSlug.trim().toLowerCase() }, select: { id: true } });
    if (tenant) return { tenantId: tenant.id, hasVerifiedToken: false };
    return { tenantId: null, hasVerifiedToken: false, error: { status: 404, body: { error: 'Toko / restoran tidak ditemukan.' } } };
  }

  const resolved = await resolveTenantFromRequest(req);
  if (resolved?.id) {
    return { tenantId: resolved.id, hasVerifiedToken: false };
  }

  return {
    tenantId: null,
    hasVerifiedToken: false,
    error: {
      status: 400,
      body: {
        error: 'Parameter tenant (slug/domain atau token struk) wajib disertakan untuk membuka struk digital.',
        code: 'TENANT_CONTEXT_REQUIRED'
      }
    }
  };
}

/**
 * GET /api/public/invoice/order/:orderNumber
 * Mengambil detail nota publik POS (Kafe, Resto, Retail, Laundry) — WAJIB terisolasi tenant & hanya tenant ACTIVE
 */
router.get('/order/:orderNumber', async (req: Request, res: Response) => {
  try {
    const orderNumber = String(req.params.orderNumber || '').trim();
    if (!orderNumber) {
      return res.status(400).json({ error: 'Nomor nota tidak valid' });
    }

    const { tenantId, hasVerifiedToken, error } = await resolvePublicInvoiceTenantId(req, orderNumber);
    if (error || !tenantId) {
      return res.status(error?.status || 400).json(error?.body || { error: 'Tenant context wajib disertakan.', code: 'TENANT_CONTEXT_REQUIRED' });
    }

    // Tolak akses struk publik bila tenant sudah SUSPENDED / INACTIVE (izinkan ACTIVE & TRIAL)
    const tenantStatusRow = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true }
    });
    if (!tenantStatusRow || ['SUSPENDED', 'INACTIVE', 'BANNED', 'DELETED'].includes(String(tenantStatusRow.status || '').toUpperCase())) {
      return res.status(403).json({
        error: 'Layanan struk digital untuk bisnis ini sedang ditangguhkan atau tidak aktif.',
        code: 'TENANT_NOT_ACTIVE'
      });
    }

    // 1. Cari di tabel Order (Kafe, Resto, Retail) terikat ketat pada tenantId
    const order = await prisma.order.findFirst({
      where: { orderNumber, tenantId },
      include: {
        tenant: {
          select: {
            id: true,
            name: true,
            businessType: true,
            phone: true,
            logoUrl: true,
            settings: {
              select: {
                storeName: true,
                address: true,
                phone: true,
                logoUrl: true,
                receiptFooter: true
              }
            }
          }
        },
        table: {
          select: {
            tableNo: true,
            name: true
          }
        },
        customer: {
          select: {
            name: true,
            phone: true
          }
        },
        items: {
          select: {
            id: true,
            qty: true,
            price: true,
            subtotal: true,
            notes: true,
            product: {
              select: {
                name: true,
                imageUrl: true
              }
            }
          }
        }
      }
    });

    if (order) {
      const storeSettings = (order.tenant as any)?.settings?.[0] || (order.tenant as any)?.settings || {};
      return res.json({
        success: true,
        type: 'ORDER',
        data: {
          orderNumber: order.orderNumber,
          createdAt: order.createdAt,
          paidAt: order.paidAt || order.createdAt,
          status: order.status,
          customerName: order.customerName || order.customer?.name || 'Pelanggan Umum',
          customerPhone: formatPublicPhone(order.customerPhone || order.customer?.phone, hasVerifiedToken),
          tableName: order.table?.name || (order.table?.tableNo ? `Meja ${order.table.tableNo}` : null),
          paymentMethod: order.paymentMethod || 'Tunai',
          subtotal: order.subtotal,
          discount: order.discount,
          tax: order.tax,
          serviceCharge: order.serviceCharge,
          total: order.total,
          items: order.items.map(it => ({
            id: it.id,
            name: it.product?.name || 'Item',
            qty: it.qty,
            price: it.price,
            subtotal: it.subtotal,
            notes: it.notes,
            imageUrl: it.product?.imageUrl || null
          })),
          store: {
            name: storeSettings.storeName || order.tenant?.name || 'CodePOS Store',
            address: storeSettings.address || null,
            phone: storeSettings.phone || order.tenant?.phone || null,
            logoUrl: storeSettings.logoUrl || order.tenant?.logoUrl || null,
            receiptFooter: storeSettings.receiptFooter || 'Terima kasih atas kunjungan Anda!',
            businessType: order.tenant?.businessType || 'CAFE'
          }
        }
      });
    }

    // 2. Jika tidak ada di Order, cari di LaundryOrder (strict tenantId)
    const laundry = await prisma.laundryOrder.findFirst({
      where: { orderNumber, tenantId },
      include: {
        tenant: {
          select: {
            id: true,
            name: true,
            businessType: true,
            phone: true,
            logoUrl: true,
            settings: {
              select: {
                storeName: true,
                address: true,
                phone: true,
                logoUrl: true,
                receiptFooter: true
              }
            }
          }
        },
        customer: {
          select: {
            name: true,
            phone: true
          }
        },
        items: true
      }
    });

    if (laundry) {
      const storeSettings = (laundry.tenant as any)?.settings?.[0] || (laundry.tenant as any)?.settings || {};
      return res.json({
        success: true,
        type: 'LAUNDRY',
        data: {
          orderNumber: laundry.orderNumber,
          createdAt: laundry.createdAt,
          paidAt: laundry.completedAt || (laundry.paymentStatus === 'PAID' ? laundry.updatedAt : null),
          status: laundry.status,
          paymentStatus: laundry.paymentStatus,
          customerName: laundry.customerName || laundry.customer?.name || 'Pelanggan Laundry',
          customerPhone: formatPublicPhone(laundry.customerPhone || laundry.customer?.phone, hasVerifiedToken),
          rackNumber: laundry.rackLocation || null,
          perfume: laundry.perfumeVariant || null,
          speedTier: laundry.serviceSpeed,
          paymentMethod: laundry.paymentMethod || 'Tunai',
          subtotal: laundry.subtotal,
          discount: laundry.discount,
          tax: 0,
          total: laundry.totalAmount,
          items: laundry.items.map((it: any) => ({
            id: it.id,
            name: it.serviceName || it.name || 'Layanan Laundry',
            qty: it.qty || it.weight || 1,
            unit: it.unit || 'Kg',
            price: it.price || 0,
            subtotal: it.subtotal || 0,
            notes: it.notes
          })),
          store: {
            name: storeSettings.storeName || laundry.tenant?.name || 'CodePOS Laundry',
            address: storeSettings.address || null,
            phone: storeSettings.phone || laundry.tenant?.phone || null,
            logoUrl: storeSettings.logoUrl || laundry.tenant?.logoUrl || null,
            receiptFooter: storeSettings.receiptFooter || 'Terima kasih telah mencuci bersama kami!',
            businessType: 'LAUNDRY'
          }
        }
      });
    }

    // ─── 3. CEK KONTRAK SEWA RENTAL BUSANA ADAT (BAJU BODO) ─────────────────
    const rental = await prisma.rentalOrder.findFirst({
      where: { orderNumber, tenantId },
      include: {
        tenant: {
          select: {
            id: true,
            name: true,
            businessType: true,
            phone: true,
            logoUrl: true,
            settings: {
              select: {
                storeName: true,
                address: true,
                phone: true,
                logoUrl: true,
                receiptFooter: true
              }
            }
          }
        },
        customer: {
          select: {
            name: true,
            phone: true
          }
        },
        items: true
      }
    });

    if (rental) {
      const storeSettings = (rental.tenant as any)?.settings?.[0] || (rental.tenant as any)?.settings || {};
      return res.json({
        success: true,
        type: 'RENTAL',
        data: {
          orderNumber: rental.orderNumber,
          createdAt: rental.createdAt,
          eventDate: rental.eventDate,
          pickupDate: rental.pickupDate,
          returnDeadline: rental.returnDeadline,
          actualReturnDate: rental.actualReturnDate,
          eventLocation: rental.eventLocation,
          status: rental.status,
          paymentStatus: rental.paymentStatus,
          customerName: rental.customerName || rental.customer?.name || 'Penyewa Busana',
          customerPhone: formatPublicPhone(rental.customerPhone || rental.customer?.phone, hasVerifiedToken),
          paymentMethod: rental.paymentMethod || 'Tunai',
          subtotal: rental.rentalSubtotal,
          discount: rental.discount,
          total: rental.totalAmount,
          paidAmount: rental.paidAmount,
          depositAmount: rental.depositAmount,
          depositStatus: rental.depositStatus,
          depositRefunded: rental.depositRefunded,
          lateFee: rental.lateFee,
          damageFee: rental.damageFee,
          fittingNotes: rental.fittingNotes,
          accessoryChecklist: rental.accessoryChecklist,
          items: rental.items.map((it: any) => ({
            id: it.id,
            name: it.attireName,
            attireCode: it.attireCode,
            rackHangerCode: it.rackHangerCode,
            color: it.color,
            size: it.size,
            qty: 1,
            unit: 'Set',
            price: it.price || 0,
            subtotal: it.price || 0,
            returnCondition: it.returnCondition
          })),
          store: {
            name: storeSettings.storeName || rental.tenant?.name || 'Butik Busana Adat',
            address: storeSettings.address || null,
            phone: storeSettings.phone || rental.tenant?.phone || null,
            logoUrl: storeSettings.logoUrl || rental.tenant?.logoUrl || null,
            receiptFooter: storeSettings.receiptFooter || 'Harap mengembalikan busana tepat waktu beserta kelengkapan aksesoris.',
            businessType: 'RENTAL'
          }
        }
      });
    }

    return res.status(404).json({ error: 'Struk atau nomor nota tidak ditemukan' });
  } catch (error: any) {
    console.error('[Public Order Invoice Error]:', error);
    return res.status(500).json({ error: 'Gagal memuat struk digital' });
  }
});

/**
 * GET /api/public/invoice/spk/:spkNumber
 * Mengambil detail nota / SPK publik Bengkel Motor & Mobil — terisolasi tenant, blokir SUSPENDED, masker PII nomor HP
 */
router.get('/spk/:spkNumber', async (req: Request, res: Response) => {
  try {
    const spkNumber = String(req.params.spkNumber || '').trim();
    if (!spkNumber) {
      return res.status(400).json({ error: 'Nomor SPK tidak valid' });
    }

    const { tenantId, hasVerifiedToken, error } = await resolvePublicInvoiceTenantId(req, spkNumber);
    if (error || !tenantId) {
      return res.status(error?.status || 400).json(error?.body || { error: 'Tenant context wajib disertakan.', code: 'TENANT_CONTEXT_REQUIRED' });
    }

    // Tolak akses struk SPK bila bengkel SUSPENDED / INACTIVE (izinkan ACTIVE & TRIAL)
    const tenantStatusRow = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true }
    });
    if (!tenantStatusRow || ['SUSPENDED', 'INACTIVE', 'BANNED', 'DELETED'].includes(String(tenantStatusRow.status || '').toUpperCase())) {
      return res.status(403).json({
        error: 'Layanan nota SPK untuk bengkel ini sedang ditangguhkan atau tidak aktif.',
        code: 'TENANT_NOT_ACTIVE'
      });
    }

    const wo = await prisma.workOrder.findFirst({
      where: { spkNumber, tenantId },
      include: {
        tenant: {
          select: {
            id: true,
            name: true,
            businessType: true,
            phone: true,
            logoUrl: true,
            settings: {
              select: {
                storeName: true,
                address: true,
                phone: true,
                logoUrl: true,
                receiptFooter: true
              }
            }
          }
        },
        customer: {
          select: {
            name: true,
            phone: true
          }
        },
        services: true,
        parts: true
      }
    });

    if (!wo) {
      return res.status(404).json({ error: 'SPK Bengkel tidak ditemukan' });
    }

    const storeSettings = (wo.tenant as any)?.settings?.[0] || (wo.tenant as any)?.settings || {};
    const subtotal = (wo.totalServices || 0) + (wo.totalParts || 0);

    return res.json({
      success: true,
      type: 'BENGKEL_SPK',
      data: {
        spkNumber: wo.spkNumber,
        createdAt: wo.createdAt,
        completedAt: wo.completedAt,
        status: wo.status,
        customerName: wo.customer?.name || 'Pelanggan Bengkel',
        customerPhone: formatPublicPhone(wo.customer?.phone, hasVerifiedToken),
        vehiclePlate: wo.vehiclePlate || '-',
        vehicleBrand: wo.vehicleBrand || null,
        vehicleModel: wo.vehicleModel || null,
        vehicleType: wo.vehicleType,
        odometer: wo.odometer,
        complaint: wo.complaint,
        diagnosis: wo.diagnosis,
        mechanicName: wo.mechanicName || 'Tim Mekanik',
        subtotal,
        totalServices: wo.totalServices,
        totalParts: wo.totalParts,
        discount: wo.discount,
        tax: wo.taxAmount,
        total: wo.totalAmount,
        paidAmount: wo.paidAmount,
        services: wo.services.map((s: any) => ({
          id: s.id,
          name: s.serviceName,
          price: s.price,
          qty: s.qty,
          subtotal: s.subtotal,
          mechanicName: s.mechanicName
        })),
        parts: wo.parts.map((p: any) => ({
          id: p.id,
          name: p.partName,
          partCode: p.partCode || null,
          partNumber: p.partCode || null,
          price: p.price,
          qty: p.qty,
          subtotal: p.subtotal
        })),
        store: {
          name: storeSettings.storeName || wo.tenant?.name || 'CodePOS Bengkel',
          address: storeSettings.address || null,
          phone: storeSettings.phone || wo.tenant?.phone || null,
          logoUrl: storeSettings.logoUrl || wo.tenant?.logoUrl || null,
          receiptFooter: storeSettings.receiptFooter || 'Terima kasih atas kepercayaan servis di bengkel kami!',
          businessType: 'BENGKEL'
        }
      }
    });
  } catch (error: any) {
    console.error('[Public SPK Invoice Error]:', error);
    return res.status(500).json({ error: 'Gagal memuat SPK bengkel' });
  }
});

export default router;
