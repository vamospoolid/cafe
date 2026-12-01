import { Router, Response } from 'express';
import { authenticateToken, requirePermission, AuthRequest } from '../middlewares/authMiddleware';
import { invalidateTenantCache } from '../middlewares/tenantResolver';
import { quotaService, resolveEffectiveMaxProducts } from '../services/QuotaService';
import { featureService } from '../services/FeatureService';
import { AuditLogger } from '../services/AuditLogger';
import prisma from '../db';

const router = Router();

/**
 * GET /api/tenants/my-subscription
 * Mengambil detail paket langganan aktif, sisa masa aktif/trial, kuota pemakaian, dan status fitur
 */
router.get('/my-subscription', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      include: {
        plan: true,
        subscriptions: {
          include: { plan: true },
          orderBy: { createdAt: 'desc' },
          take: 1
        },
        _count: {
          select: {
            outlets: true,
            memberships: true,
            products: true
          }
        }
      }
    });

    if (!tenant) {
      return res.status(404).json({ error: 'Data tenant tidak ditemukan' });
    }

    const currentSub = tenant.subscriptions[0];
    const plan = currentSub?.plan || tenant.plan || {
      id: 'plan-starter-default',
      name: 'Paket Starter UMKM',
      code: 'STARTER',
      priceMonthly: 99000,
      priceYearly: 990000,
      maxOutlets: 1,
      maxUsers: 3,
      maxProducts: 100
    };

    // Hitung sisa hari aktif
    const now = new Date();
    const expiryDate = currentSub?.currentPeriodEnd || tenant.trialEndsAt || new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
    const diffTime = new Date(expiryDate).getTime() - now.getTime();
    const daysRemaining = Math.max(0, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));

    const isTrialExpired = Boolean(
      tenant.status === 'TRIAL' &&
      tenant.trialEndsAt &&
      new Date(tenant.trialEndsAt).getTime() < now.getTime() &&
      (!currentSub || currentSub.status !== 'ACTIVE' || new Date(currentSub.currentPeriodEnd).getTime() < now.getTime())
    );
    const isReadOnly = Boolean(
      tenant.status === 'EXPIRED' ||
      tenant.status === 'PAST_DUE' ||
      tenant.status === 'CANCELLED' ||
      isTrialExpired
    );

    const fallbackMaxProducts = resolveEffectiveMaxProducts(plan.code, plan.maxProducts, tenant.businessType);

    // Ambil pemakaian kuota saat ini
    const usageData = await quotaService.getUsageAndLimits(tenantId).catch(() => ({
      quotas: {
        outlets: { used: tenant._count.outlets, max: plan.maxOutlets, remaining: Math.max(0, plan.maxOutlets - tenant._count.outlets), isExceeded: tenant._count.outlets >= plan.maxOutlets },
        users: { used: tenant._count.memberships, max: plan.maxUsers, remaining: Math.max(0, plan.maxUsers - tenant._count.memberships), isExceeded: tenant._count.memberships >= plan.maxUsers },
        products: { used: tenant._count.products, max: fallbackMaxProducts, remaining: Math.max(0, fallbackMaxProducts - tenant._count.products), isExceeded: tenant._count.products >= fallbackMaxProducts }
      }
    }));

    // Ambil daftar fitur yang aktif
    const activeFeatures = await featureService.getTenantFeatures(tenantId).catch(() => []);

    return res.json({
      success: true,
      tenant: {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        status: tenant.status,
        ownerName: tenant.ownerName,
        phone: tenant.phone,
        email: tenant.email,
        trialEndsAt: tenant.trialEndsAt
      },
      subscription: {
        status: isReadOnly ? 'EXPIRED' : (currentSub?.status || tenant.status),
        planName: plan.name,
        planCode: plan.code,
        priceMonthly: plan.priceMonthly,
        priceYearly: plan.priceYearly,
        billingCycle: currentSub?.billingCycle || 'MONTHLY',
        currentPeriodStart: currentSub?.currentPeriodStart || tenant.createdAt,
        currentPeriodEnd: expiryDate,
        daysRemaining,
        isTrial: tenant.status === 'TRIAL',
        isExpired: isReadOnly,
        isReadOnly,
        isSuspended: tenant.status === 'SUSPENDED',
        isGracePeriod: tenant.status === 'GRACE_PERIOD'
      },
      quotas: usageData.quotas,
      features: activeFeatures
    });
  } catch (error: any) {
    console.error('[Tenant Subscription API Error]', error);
    return res.status(500).json({ error: error.message || 'Gagal memuat status langganan tenant' });
  }
});

/**
 * POST /api/tenants/my-subscription/renew
 * Aktivasi paket langganan HANYA diizinkan jika:
 *  1) Dijalankan oleh Platform Admin / SuperAdmin, ATAU
 *  2) Menyertakan paymentReference yang cocok dengan Invoice berstatus PAID (terverifikasi webhook Midtrans) milik tenant ini.
 * Untuk tenant yang belum membayar, endpoint menolak aktivasi gratis (402) dan mengarahkan ke alur invoice Midtrans (/api/payments/saas/create-invoice).
 */
router.post('/my-subscription/renew', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const userRole = (req.user?.role || '').toUpperCase();
    const isPlatformAdmin = Boolean(req.user?.isPlatformAdmin === true || userRole === 'SUPERADMIN');
    if (!['OWNER', 'ADMIN', 'MANAGER'].includes(userRole) && !isPlatformAdmin) {
      return res.status(403).json({ error: 'Akses Ditolak: Hanya Owner atau Manajer yang dapat memperpanjang langganan.' });
    }

    const { planCode = 'STARTER', billingCycle = 'MONTHLY', paymentReference } = req.body || {};
    const cleanCycle = String(billingCycle).toUpperCase() === 'YEARLY' ? 'YEARLY' : 'MONTHLY';

    // Verifikasi pembayaran: non-PlatformAdmin DILARANG mengaktifkan paket gratis tanpa Invoice PAID terverifikasi
    let verifiedPaidInvoice: any = null;
    if (!isPlatformAdmin) {
      const cleanRef = paymentReference ? String(paymentReference).trim() : '';
      if (cleanRef) {
        verifiedPaidInvoice = await prisma.invoice.findFirst({
          where: {
            tenantId,
            status: 'PAID',
            OR: [
              { invoiceNumber: cleanRef },
              { id: cleanRef }
            ]
          },
          include: { plan: true }
        });
      }

      if (!verifiedPaidInvoice) {
        return res.status(402).json({
          error: 'Aktivasi langganan memerlukan pembayaran terverifikasi. Silakan buat tagihan pembayaran melalui /api/payments/saas/create-invoice dan selesaikan pembayaran Midtrans.',
          code: 'PAYMENT_REQUIRED_USE_CHECKOUT',
          checkoutEndpoint: '/api/payments/saas/create-invoice'
        });
      }

      // Cegah replay invoice PAID lama untuk perpanjangan gratis berulang kali
      const [alreadyLogged, existingSubFromInvoice] = await Promise.all([
        prisma.auditLog.findFirst({
          where: {
            tenantId,
            action: 'SUBSCRIPTION_RENEWED',
            resourceId: verifiedPaidInvoice.id
          }
        }),
        prisma.subscription.findFirst({
          where: {
            tenantId,
            planId: verifiedPaidInvoice.planId || undefined,
            createdAt: { gte: verifiedPaidInvoice.paidAt || verifiedPaidInvoice.createdAt }
          }
        })
      ]);

      if (alreadyLogged || existingSubFromInvoice) {
        return res.status(409).json({
          error: 'Invoice pembayaran ini sudah pernah digunakan untuk aktivasi langganan. Silakan buat tagihan baru untuk periode berikutnya.',
          code: 'INVOICE_ALREADY_REDEEMED',
          checkoutEndpoint: '/api/payments/saas/create-invoice'
        });
      }
    }

    // Jika aktivasi berasal dari paid invoice, gunakan planId yang tertera pada invoice (anti-upgrade manipulasi planCode)
    let targetPlan = verifiedPaidInvoice?.plan || null;
    if (!targetPlan) {
      targetPlan = await prisma.plan.findUnique({ where: { code: String(planCode).toUpperCase() } });
    }
    if (!targetPlan) {
      targetPlan = await prisma.plan.findFirst({ where: { code: 'STARTER' } });
    }
    if (!targetPlan) {
      return res.status(404).json({ error: 'Paket langganan tidak ditemukan.' });
    }

    const now = new Date();
    const periodEnd = new Date(now);
    if (cleanCycle === 'YEARLY') {
      periodEnd.setFullYear(periodEnd.getFullYear() + 1);
    } else {
      periodEnd.setDate(periodEnd.getDate() + 30);
    }

    const subAmount = verifiedPaidInvoice
      ? Number(verifiedPaidInvoice.totalAmount || 0)
      : (cleanCycle === 'YEARLY'
        ? Number(targetPlan.priceYearly || 990000)
        : Number(targetPlan.priceMonthly || 99000));

    const result = await prisma.$transaction(async (tx) => {
      const subscription = await tx.subscription.create({
        data: {
          tenantId,
          planId: targetPlan!.id,
          status: 'ACTIVE',
          billingCycle: cleanCycle,
          amount: subAmount,
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd
        }
      });

      const updatedTenant = await tx.tenant.update({
        where: { id: tenantId },
        data: {
          status: 'ACTIVE',
          planId: targetPlan!.id,
          trialEndsAt: periodEnd
        }
      });

      return { subscription, updatedTenant };
    });

    // Invalidate seluruh cache tenant & fitur secara real-time
    await invalidateTenantCache(tenantId);
    featureService.clearCache(tenantId);

    await AuditLogger.log({
      tenantId,
      action: 'SUBSCRIPTION_RENEWED',
      resource: 'SETTINGS',
      resourceId: verifiedPaidInvoice ? verifiedPaidInvoice.id : result.subscription.id,
      description: `Aktivasi langganan terverifikasi (${targetPlan.name} - ${cleanCycle})${verifiedPaidInvoice ? ` [Invoice PAID: ${verifiedPaidInvoice.invoiceNumber}]` : ' [By Platform Admin]'}.`,
      severity: 'INFO'
    }, req);

    return res.status(200).json({
      success: true,
      message: `Paket langganan ${targetPlan.name} (${cleanCycle}) berhasil diaktifkan hingga ${periodEnd.toISOString().slice(0, 10)}. Mode Baca Saja (Read-Only) telah dicabut.`,
      subscription: result.subscription,
      tenantStatus: result.updatedTenant.status
    });
  } catch (error: any) {
    console.error('[Tenant Subscription Renew Error]', error);
    return res.status(500).json({ error: error.message || 'Gagal memperpanjang langganan tenant' });
  }
});

/**
 * GET /api/tenants/profile
 * Mengambil profil bisnis tenant
 */
router.get('/profile', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      include: {
        outlets: {
          orderBy: { createdAt: 'asc' }
        },
        plan: true
      }
    });

    if (!tenant) {
      return res.status(404).json({ error: 'Tenant tidak ditemukan' });
    }

    return res.json({
      success: true,
      tenant
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Gagal memuat profil tenant' });
  }
});

/**
 * PATCH /api/tenants/profile
 * Memperbarui data profil bisnis tenant oleh Owner
 */
router.patch('/profile', authenticateToken, requirePermission('settings.manage'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }
    const { name, ownerName, phone, email, notes, logoUrl } = req.body;

    const updated = await prisma.tenant.update({
      where: { id: tenantId },
      data: {
        ...(name ? { name: name.trim() } : {}),
        ...(ownerName !== undefined ? { ownerName: ownerName?.trim() || null } : {}),
        ...(phone !== undefined ? { phone: phone?.trim() || null } : {}),
        ...(email !== undefined ? { email: email?.trim() || null } : {}),
        ...(notes !== undefined ? { notes: notes?.trim() || null } : {}),
        ...(logoUrl !== undefined ? { logoUrl } : {})
      }
    });

    await AuditLogger.log({
      tenantId,
      action: 'TENANT_UPDATE',
      resource: 'SETTINGS',
      description: `Memperbarui profil bisnis tenant: ${updated.name}`,
      severity: 'INFO'
    }, req);

    return res.json({
      success: true,
      message: 'Profil bisnis berhasil disimpan',
      tenant: updated
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Gagal memperbarui profil bisnis' });
  }
});

export default router;
