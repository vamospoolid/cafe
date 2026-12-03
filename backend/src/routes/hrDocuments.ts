import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import prisma from '../db';
import { withTenantRLS } from '../utils/prismaTenant';
import { authenticateToken, requirePermission, AuthRequest } from '../middlewares/authMiddleware';
import { TenantContext } from '../utils/tenantContext';
import { AuditLogger } from '../services/AuditLogger';
import { featureService } from '../services/FeatureService';
import { whatsAppManager } from '../services/WhatsAppManager';
import {
  hrDocumentService,
  formatCurrencyIDR,
  formatDateID,
  getContractKindLabel,
  renderContractTemplate,
  generateSignToken,
  hashSignToken,
  normalizePhoneForWa,
  maskNik,
  type SopChecklistItem
} from '../services/HrDocumentService';

const router = Router();

const publicSignLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Terlalu banyak permintaan tanda tangan. Silakan coba lagi beberapa menit lagi.' }
});

function parseSopChecklist(raw: unknown): SopChecklistItem[] {
  let list: any[] = [];
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }
  } else if (Array.isArray(raw)) {
    list = raw;
  }

  return list
    .filter(item => item && typeof item === 'object' && String(item.title || '').trim())
    .slice(0, 40)
    .map((item, idx) => ({
      id: String(item.id || `sop-${idx + 1}`).slice(0, 64),
      category: String(item.category || 'Operasional').trim().slice(0, 60),
      title: String(item.title || '').trim().slice(0, 160),
      detail: String(item.detail || '').trim().slice(0, 600),
      required: item.required !== false
    }));
}

function resolveBaseAppUrl(req: Request): string {
  const configured = (process.env.PUBLIC_APP_URL || process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const host = req.get('host');
  if (host) {
    const proto = req.get('x-forwarded-proto') || req.protocol || 'https';
    return `${proto}://${host}`;
  }
  return 'https://codenusa.id';
}

function runAsPlatformSystem<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  return TenantContext.run(
    { tenantId: null, isPlatformAdmin: true, isAuthenticated: true },
    () => withTenantRLS('PLATFORM_SUPERADMIN', fn)
  );
}

// ============================================================================
// PUBLIC E-SIGN ROUTES (TOKEN-AUTH, RATE-LIMITED, SUSPENDED TENANT BLOCKED)
// ============================================================================

/**
 * GET /api/hr-documents/public/sign/:token
 * Membuka halaman persetujuan SOP & tanda tangan digital karyawan via link unik
 */
router.get('/public/sign/:token', publicSignLimiter, async (req: Request, res: Response) => {
  try {
    const rawToken = String(req.params.token || '').trim();
    if (!rawToken || rawToken.length < 24 || rawToken.length > 128) {
      return res.status(404).json({ error: 'Tautan dokumen tidak valid.' });
    }

    const tokenHash = hashSignToken(rawToken);
    const result = await runAsPlatformSystem(async (tx) => {
      const doc = await tx.employeeDocument.findUnique({
        where: { signTokenHash: tokenHash },
        include: {
          tenant: {
            select: { id: true, name: true, status: true, businessType: true }
          }
        }
      });

      if (!doc) return { notFound: true as const };

      if (doc.tenant && ['SUSPENDED', 'INACTIVE', 'DELETED'].includes(String(doc.tenant.status).toUpperCase())) {
        return { suspended: true as const };
      }

      const settings = await tx.settings.findFirst({
        where: { tenantId: doc.tenantId },
        select: { storeName: true, address: true, phone: true, logoUrl: true }
      });

      return { doc, settings };
    });

    if ('notFound' in result) {
      return res.status(404).json({ error: 'Dokumen tidak ditemukan atau tautan sudah tidak berlaku.' });
    }
    if ('suspended' in result) {
      return res.status(403).json({ error: 'Akun usaha penerbit dokumen saat ini tidak aktif.' });
    }

    const { doc, settings } = result;
    if (doc.status === 'REVOKED') {
      return res.status(410).json({ error: 'Dokumen ini telah dicabut/dibatalkan oleh Manajemen.', code: 'DOCUMENT_REVOKED' });
    }
    if (doc.status !== 'SIGNED' && doc.signTokenExpiresAt && doc.signTokenExpiresAt.getTime() < Date.now()) {
      return res.status(410).json({ error: 'Tautan tanda tangan telah kedaluwarsa. Minta Admin/Pemilik mengirim tautan baru.', code: 'SIGN_TOKEN_EXPIRED' });
    }

    return res.json({
      id: doc.id,
      docNumber: doc.docNumber,
      docType: doc.docType,
      contractKind: doc.contractKind,
      contractKindLabel: getContractKindLabel(doc.contractKind),
      title: doc.title,
      status: doc.status,
      employeeName: doc.employeeName,
      employeeNikMasked: maskNik(doc.employeeNik),
      employeePhone: doc.employeePhone,
      employeeAddress: doc.employeeAddress,
      roleTitle: doc.roleTitle,
      startDate: doc.startDate,
      endDate: doc.endDate,
      baseSalary: doc.baseSalary,
      mealAllowance: doc.mealAllowance,
      workHours: doc.workHours,
      commissionSnapshot: doc.commissionSnapshot,
      renderedContractBody: doc.renderedContractBody,
      sopChecklist: parseSopChecklist(doc.sopChecklistJson),
      sopAcceptedIds: doc.sopAcceptedJson ? JSON.parse(doc.sopAcceptedJson) : [],
      signatureDataUrl: doc.status === 'SIGNED' ? doc.signatureDataUrl : null,
      signerNameConfirmed: doc.signerNameConfirmed,
      signedAt: doc.signedAt,
      store: {
        storeName: settings?.storeName || doc.tenant?.name || 'CodeNusa Outlet',
        address: settings?.address || '-',
        phone: settings?.phone || '-',
        logoUrl: settings?.logoUrl || '',
        businessType: doc.tenant?.businessType || 'BENGKEL'
      }
    });
  } catch (err: any) {
    console.error('Error loading public HR sign document:', err);
    return res.status(500).json({ error: 'Gagal memuat dokumen kontrak & SOP.' });
  }
});

/**
 * POST /api/hr-documents/public/sign/:token
 * Menandatangani kontrak & menyetujui seluruh poin SOP wajib secara digital (atomik & immutable)
 */
router.post('/public/sign/:token', publicSignLimiter, async (req: Request, res: Response) => {
  try {
    const rawToken = String(req.params.token || '').trim();
    if (!rawToken || rawToken.length < 24 || rawToken.length > 128) {
      return res.status(404).json({ error: 'Tautan dokumen tidak valid.' });
    }

    const { signatureDataUrl, acceptedSopIds, signerNameConfirmed } = req.body || {};
    const sigStr = String(signatureDataUrl || '').trim();

    if (!sigStr.startsWith('data:image/png;base64,')) {
      return res.status(400).json({ error: 'Tanda tangan digital wajib digambar (format PNG).' });
    }
    if (sigStr.length > 210_000) {
      return res.status(400).json({ error: 'Ukuran gambar tanda tangan terlalu besar (maks 150KB).' });
    }

    const acceptedSet = new Set(
      Array.isArray(acceptedSopIds) ? acceptedSopIds.map((x: any) => String(x)) : []
    );

    const tokenHash = hashSignToken(rawToken);
    const clientIp =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.socket?.remoteAddress ||
      'unknown';
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 250);

    const outcome = await runAsPlatformSystem(async (tx) => {
      const doc = await tx.employeeDocument.findUnique({
        where: { signTokenHash: tokenHash },
        include: {
          tenant: { select: { id: true, status: true } }
        }
      });

      if (!doc) return { status: 404, error: 'Tautan dokumen tidak ditemukan.' };
      if (doc.tenant && ['SUSPENDED', 'INACTIVE', 'DELETED'].includes(String(doc.tenant.status).toUpperCase())) {
        return { status: 403, error: 'Akun usaha penerbit dokumen saat ini tidak aktif.' };
      }
      if (doc.status === 'REVOKED') {
        return { status: 410, error: 'Dokumen telah dicabut oleh Manajemen.', code: 'DOCUMENT_REVOKED' };
      }
      if (doc.status === 'SIGNED') {
        return { status: 409, error: 'Dokumen ini sudah ditandatangani sebelumnya.', code: 'ALREADY_SIGNED' };
      }
      if (doc.signTokenExpiresAt && doc.signTokenExpiresAt.getTime() < Date.now()) {
        return { status: 410, error: 'Tautan tanda tangan telah kedaluwarsa.', code: 'SIGN_TOKEN_EXPIRED' };
      }

      const checklist = parseSopChecklist(doc.sopChecklistJson);
      const missingRequired = checklist.filter(item => item.required && !acceptedSet.has(item.id));
      if (missingRequired.length > 0) {
        return {
          status: 400,
          error: `Mohon centang seluruh poin SOP wajib (${missingRequired.length} poin belum disetujui).`,
          code: 'INCOMPLETE_SOP_CONSENT'
        };
      }

      const now = new Date();
      const confirmedName = String(signerNameConfirmed || doc.employeeName).trim().slice(0, 120);

      // Atomic conditional update to prevent concurrent double-sign race
      const updatedCount = await tx.employeeDocument.updateMany({
        where: {
          id: doc.id,
          tenantId: doc.tenantId,
          status: { in: ['DRAFT', 'SENT'] }
        },
        data: {
          status: 'SIGNED',
          sopAcceptedJson: JSON.stringify(Array.from(acceptedSet)),
          signatureDataUrl: sigStr,
          signerNameConfirmed: confirmedName,
          signedAt: now,
          signedIp: clientIp,
          signedUserAgent: userAgent
        }
      });

      if (updatedCount.count === 0) {
        return { status: 409, error: 'Dokumen ini sudah ditandatangani oleh sesi lain.', code: 'ALREADY_SIGNED' };
      }

      await AuditLogger.log({
        tenantId: doc.tenantId,
        userId: doc.userId,
        action: 'HR_DOCUMENT_SIGNED',
        resource: 'HR_DOCUMENT',
        resourceId: doc.id,
        description: `Dokumen ${doc.docNumber} ditandatangani digital oleh ${confirmedName}`,
        ipAddress: clientIp,
        userAgent
      });

      return {
        status: 200,
        data: {
          success: true,
          id: doc.id,
          docNumber: doc.docNumber,
          status: 'SIGNED',
          signedAt: now,
          signerNameConfirmed: confirmedName
        }
      };
    });

    if (outcome.status !== 200) {
      return res.status(outcome.status).json({ error: outcome.error, ...(outcome.code ? { code: outcome.code } : {}) });
    }
    return res.json(outcome.data);
  } catch (err: any) {
    console.error('Error signing HR document:', err);
    return res.status(500).json({ error: 'Gagal menyimpan tanda tangan digital.' });
  }
});

// ============================================================================
// AUTHENTICATED TENANT ROUTES (STRICT MULTI-TENANT & RBAC)
// ============================================================================

router.use(authenticateToken);

const getActiveTenantId = (req: AuthRequest): string | null => {
  return TenantContext.getTenantId() || req.user?.tenantId || null;
};

/**
 * GET /api/hr-documents/templates
 * Daftar template Kontrak Kerja & SOP tenant (auto-seed bila belum ada)
 */
router.get(
  '/templates',
  requirePermission(['employees.view', 'employees.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = getActiveTenantId(req);
      if (!tenantId) return res.status(400).json({ error: 'Tenant context required' });

      const templates = await hrDocumentService.ensureDefaultTemplatesForTenant(tenantId);
      return res.json(
        templates.map(t => ({
          ...t,
          sopChecklist: parseSopChecklist(t.sopChecklistJson)
        }))
      );
    } catch (err: any) {
      console.error('Error fetching HR templates:', err);
      return res.status(500).json({ error: 'Gagal memuat template Kontrak & SOP.' });
    }
  }
);

/**
 * POST /api/hr-documents/templates
 */
router.post(
  '/templates',
  requirePermission(['employees.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = getActiveTenantId(req);
      if (!tenantId) return res.status(400).json({ error: 'Tenant context required' });

      const { name, roleCode, docType, contractBody, sopChecklist, defaultWorkHours } = req.body || {};
      const cleanName = String(name || '').trim().slice(0, 140);
      const cleanRole = String(roleCode || 'GENERAL').trim().toUpperCase().slice(0, 40);
      const cleanBody = String(contractBody || '').trim();
      const parsedChecklist = parseSopChecklist(sopChecklist);

      if (!cleanName || !cleanBody) {
        return res.status(400).json({ error: 'Nama template dan isi kontrak wajib diisi.' });
      }
      if (cleanBody.length > 30_000) {
        return res.status(400).json({ error: 'Isi kontrak melebihi batas maksimal 30.000 karakter.' });
      }

      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { businessType: true } });

      const created = await prisma.employeeDocumentTemplate.create({
        data: {
          tenantId,
          vertical: String(tenant?.businessType || 'BENGKEL').toUpperCase(),
          roleCode: cleanRole,
          docType: ['CONTRACT_SOP', 'SOP_ONLY', 'WARNING_LETTER'].includes(docType) ? docType : 'CONTRACT_SOP',
          name: cleanName,
          contractBody: cleanBody,
          sopChecklistJson: JSON.stringify(parsedChecklist),
          defaultWorkHours: defaultWorkHours ? String(defaultWorkHours).trim().slice(0, 120) : null,
          isActive: true
        }
      });

      await AuditLogger.log({
        tenantId,
        userId: req.user?.id,
        action: 'HR_TEMPLATE_CREATED',
        resource: 'HR_TEMPLATE',
        resourceId: created.id,
        description: `Template HR dibuat: ${created.name} (${created.roleCode})`
      });

      return res.status(201).json({
        ...created,
        sopChecklist: parsedChecklist
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        return res.status(409).json({ error: 'Template dengan nama dan jabatan yang sama sudah ada.' });
      }
      console.error('Error creating HR template:', err);
      return res.status(500).json({ error: 'Gagal menyimpan template baru.' });
    }
  }
);

/**
 * PUT /api/hr-documents/templates/:id
 */
router.put(
  '/templates/:id',
  requirePermission(['employees.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = getActiveTenantId(req);
      if (!tenantId) return res.status(400).json({ error: 'Tenant context required' });

      const id = String(req.params.id);
      const existing = await prisma.employeeDocumentTemplate.findFirst({
        where: { id, tenantId }
      });
      if (!existing) {
        return res.status(404).json({ error: 'Template tidak ditemukan.' });
      }

      const { name, roleCode, contractBody, sopChecklist, defaultWorkHours, isActive } = req.body || {};
      const parsedChecklist = sopChecklist !== undefined ? parseSopChecklist(sopChecklist) : parseSopChecklist(existing.sopChecklistJson);
      const nextBody = contractBody !== undefined ? String(contractBody).trim() : existing.contractBody;

      if (!nextBody || nextBody.length > 30_000) {
        return res.status(400).json({ error: 'Isi kontrak tidak valid atau terlalu panjang.' });
      }

      const updated = await prisma.employeeDocumentTemplate.update({
        where: { id: existing.id },
        data: {
          name: name !== undefined ? String(name).trim().slice(0, 140) : existing.name,
          roleCode: roleCode !== undefined ? String(roleCode).trim().toUpperCase().slice(0, 40) : existing.roleCode,
          contractBody: nextBody,
          sopChecklistJson: JSON.stringify(parsedChecklist),
          defaultWorkHours:
            defaultWorkHours !== undefined ? String(defaultWorkHours || '').trim().slice(0, 120) || null : existing.defaultWorkHours,
          isActive: typeof isActive === 'boolean' ? isActive : existing.isActive
        }
      });

      await AuditLogger.log({
        tenantId,
        userId: req.user?.id,
        action: 'HR_TEMPLATE_UPDATED',
        resource: 'HR_TEMPLATE',
        resourceId: updated.id,
        description: `Template HR diperbarui: ${updated.name} (${updated.roleCode})`
      });

      return res.json({
        ...updated,
        sopChecklist: parsedChecklist
      });
    } catch (err: any) {
      console.error('Error updating HR template:', err);
      return res.status(500).json({ error: 'Gagal memperbarui template.' });
    }
  }
);

/**
 * POST /api/hr-documents/templates/reset-defaults
 */
router.post(
  '/templates/reset-defaults',
  requirePermission(['employees.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = getActiveTenantId(req);
      if (!tenantId) return res.status(400).json({ error: 'Tenant context required' });

      const templates = await hrDocumentService.resetDefaultTemplatesForTenant(tenantId);
      return res.json({
        success: true,
        templates: templates.map(t => ({
          ...t,
          sopChecklist: parseSopChecklist(t.sopChecklistJson)
        }))
      });
    } catch (err: any) {
      console.error('Error resetting HR templates:', err);
      return res.status(500).json({ error: 'Gagal mereset template default.' });
    }
  }
);

/**
 * GET /api/hr-documents/documents/my
 * Setiap staf (termasuk MEKANIK / CASHIER) hanya dapat melihat dokumen miliknya sendiri
 */
router.get('/documents/my', async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = getActiveTenantId(req);
    const userId = req.user?.id;
    if (!tenantId || !userId) return res.status(401).json({ error: 'Unauthorized' });

    const docs = await prisma.employeeDocument.findMany({
      where: { tenantId, userId },
      orderBy: { createdAt: 'desc' }
    });

    return res.json(
      docs.map(d => ({
        ...d,
        signTokenHash: undefined,
        sopChecklist: parseSopChecklist(d.sopChecklistJson),
        sopAcceptedIds: d.sopAcceptedJson ? JSON.parse(d.sopAcceptedJson) : []
      }))
    );
  } catch (err: any) {
    console.error('Error fetching own HR documents:', err);
    return res.status(500).json({ error: 'Gagal memuat dokumen karyawan.' });
  }
});

/**
 * GET /api/hr-documents/documents
 * Daftar semua dokumen Kontrak & SOP dalam tenant (untuk HR/Owner/Manager)
 */
router.get(
  '/documents',
  requirePermission(['employees.view', 'employees.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = getActiveTenantId(req);
      if (!tenantId) return res.status(400).json({ error: 'Tenant context required' });

      const userIdFilter = req.query.userId ? Number(req.query.userId) : undefined;
      const statusFilter = req.query.status ? String(req.query.status).toUpperCase() : undefined;

      const where: any = { tenantId };
      if (userIdFilter && Number.isFinite(userIdFilter)) where.userId = userIdFilter;
      if (statusFilter && ['DRAFT', 'SENT', 'SIGNED', 'REVOKED'].includes(statusFilter)) {
        where.status = statusFilter;
      }

      const docs = await prisma.employeeDocument.findMany({
        where,
        include: {
          user: { select: { id: true, name: true, username: true, role: true, employmentType: true, status: true } }
        },
        orderBy: { createdAt: 'desc' }
      });

      const now = Date.now();
      const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
      const expiringSoonCount = docs.filter(d => {
        if (d.status !== 'SIGNED' || !d.endDate) return false;
        const diff = new Date(d.endDate).getTime() - now;
        return diff >= 0 && diff <= fourteenDaysMs;
      }).length;

      return res.json({
        documents: docs.map(d => ({
          ...d,
          signTokenHash: undefined,
          sopChecklist: parseSopChecklist(d.sopChecklistJson),
          sopAcceptedIds: d.sopAcceptedJson ? JSON.parse(d.sopAcceptedJson) : []
        })),
        summary: {
          total: docs.length,
          signed: docs.filter(d => d.status === 'SIGNED').length,
          pendingSign: docs.filter(d => d.status === 'SENT' || d.status === 'DRAFT').length,
          expiringSoonCount
        }
      });
    } catch (err: any) {
      console.error('Error listing HR documents:', err);
      return res.status(500).json({ error: 'Gagal memuat arsip kontrak & SOP.' });
    }
  }
);

/**
 * GET /api/hr-documents/documents/:id
 * Detail lengkap dokumen untuk preview / cetak PDF A4
 */
router.get('/documents/:id', async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = getActiveTenantId(req);
    if (!tenantId) return res.status(400).json({ error: 'Tenant context required' });

    const id = String(req.params.id);
    const doc = await prisma.employeeDocument.findFirst({
      where: { id, tenantId },
      include: {
        user: { select: { id: true, name: true, username: true, role: true, employmentType: true } },
        issuedBy: { select: { id: true, name: true, role: true } }
      }
    });

    if (!doc) return res.status(404).json({ error: 'Dokumen tidak ditemukan.' });

    // Non-manager/owner can only access their own document
    const roleUpper = String(req.user?.role || '').toUpperCase();
    const isAdminOrHr =
      ['OWNER', 'ADMIN', 'SUPERADMIN', 'MANAGER', 'HR'].includes(roleUpper) ||
      (Array.isArray(req.user?.permissions) &&
        (req.user!.permissions.includes('employees.view') || req.user!.permissions.includes('employees.manage')));

    if (!isAdminOrHr && doc.userId !== req.user?.id) {
      return res.status(403).json({ error: 'Anda tidak memiliki izin mengakses dokumen karyawan lain.' });
    }

    return res.json({
      ...doc,
      signTokenHash: undefined,
      sopChecklist: parseSopChecklist(doc.sopChecklistJson),
      sopAcceptedIds: doc.sopAcceptedJson ? JSON.parse(doc.sopAcceptedJson) : []
    });
  } catch (err: any) {
    console.error('Error reading HR document:', err);
    return res.status(500).json({ error: 'Gagal membaca detail dokumen.' });
  }
});

/**
 * POST /api/hr-documents/documents
 * Terbitkan Kontrak Kerja & SOP Karyawan baru (auto-snapshot komisi mekanik + kop surat)
 */
router.post(
  '/documents',
  requirePermission(['employees.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = getActiveTenantId(req);
      if (!tenantId) return res.status(400).json({ error: 'Tenant context required' });

      const {
        userId,
        templateId,
        contractKind,
        docType,
        title,
        employeeNik,
        employeePhone,
        employeeAddress,
        roleTitle,
        startDate,
        endDate,
        baseSalary,
        mealAllowance,
        workHours,
        commissionSnapshot,
        contractBodyOverride,
        sopChecklistOverride
      } = req.body || {};

      const targetUserId = Number(userId);
      if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
        return res.status(400).json({ error: 'Karyawan (userId) wajib dipilih.' });
      }

      // Strict anti-IDOR: target employee must belong to active tenant
      const targetUser = await prisma.user.findFirst({
        where: {
          id: targetUserId,
          OR: [
            { tenantId },
            { memberships: { some: { tenantId } } }
          ]
        },
        select: { id: true, name: true, username: true, role: true, employmentType: true }
      });

      if (!targetUser) {
        return res.status(404).json({ error: 'Karyawan tidak ditemukan pada usaha ini.' });
      }

      // Resolve template (if provided, must belong to same tenant!)
      let template = null;
      if (templateId) {
        template = await prisma.employeeDocumentTemplate.findFirst({
          where: { id: String(templateId), tenantId }
        });
        if (!template) {
          return res.status(404).json({ error: 'Template Kontrak & SOP tidak ditemukan pada usaha ini.' });
        }
      } else {
        const templates = await hrDocumentService.ensureDefaultTemplatesForTenant(tenantId);
        const roleUpper = String(targetUser.role || '').toUpperCase();
        template =
          templates.find(t => t.roleCode === roleUpper) ||
          templates.find(t => t.roleCode === 'CASHIER') ||
          templates[0] ||
          null;
      }

      const [settings, tenant, autoCommission] = await Promise.all([
        prisma.settings.findFirst({
          where: { tenantId },
          select: { storeName: true, address: true, phone: true }
        }),
        prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { name: true, businessType: true }
        }),
        hrDocumentService.resolveCommissionSnapshot(tenantId, targetUser.id)
      ]);

      const resolvedKind = ['PKWT', 'PROBATION', 'FULL_TIME', 'DAILY_WORKER'].includes(
        String(contractKind || '').toUpperCase()
      )
        ? String(contractKind).toUpperCase()
        : targetUser.employmentType === 'DAILY_WORKER'
        ? 'DAILY_WORKER'
        : 'PKWT';

      const parsedStart = startDate ? new Date(startDate) : new Date();
      if (isNaN(parsedStart.getTime())) {
        return res.status(400).json({ error: 'Format tanggal mulai kerja tidak valid.' });
      }
      const parsedEnd = endDate ? new Date(endDate) : null;
      if (parsedEnd && isNaN(parsedEnd.getTime())) {
        return res.status(400).json({ error: 'Format tanggal berakhir kontrak tidak valid.' });
      }
      if (parsedEnd && parsedEnd.getTime() < parsedStart.getTime()) {
        return res.status(400).json({ error: 'Tanggal berakhir tidak boleh lebih awal dari tanggal mulai.' });
      }

      const numBaseSalary = Math.max(0, Number(baseSalary || 0));
      const numMealAllowance = Math.max(0, Number(mealAllowance || 0));
      const resolvedWorkHours = String(workHours || template?.defaultWorkHours || 'Senin – Sabtu, 08:00 – 17:00 WIB').trim();
      const resolvedCommission = String(commissionSnapshot || autoCommission).trim();
      const resolvedRoleTitle = String(roleTitle || targetUser.role || 'Karyawan').trim();
      const docNumber = await hrDocumentService.generateNextDocNumber(tenantId, resolvedKind);

      const rawBody = String(contractBodyOverride || template?.contractBody || '').trim();
      if (!rawBody) {
        return res.status(400).json({ error: 'Isi kontrak tidak boleh kosong.' });
      }

      const renderedContractBody = renderContractTemplate(rawBody, {
        docNumber,
        storeName: settings?.storeName || tenant?.name || 'CodeNusa Outlet',
        storeAddress: settings?.address || '-',
        storePhone: settings?.phone || '-',
        ownerName: req.user?.name || 'Pemilik Usaha',
        employeeName: targetUser.name,
        employeeNik: String(employeeNik || '-').trim(),
        employeePhone: String(employeePhone || '-').trim(),
        employeeAddress: String(employeeAddress || '-').trim(),
        roleTitle: resolvedRoleTitle,
        contractKindLabel: getContractKindLabel(resolvedKind),
        startDateLabel: formatDateID(parsedStart),
        endDateLabel: parsedEnd ? `sampai dengan tanggal ${formatDateID(parsedEnd)}` : '(tanpa batas waktu / sesuai ketentuan berlaku)',
        baseSalaryLabel: numBaseSalary > 0 ? `${formatCurrencyIDR(numBaseSalary)} / bulan` : 'Sesuai kesepakatan / sistem bagi hasil',
        mealAllowanceLabel: numMealAllowance > 0 ? `${formatCurrencyIDR(numMealAllowance)} / bulan` : '-',
        commissionScheme: resolvedCommission,
        workHours: resolvedWorkHours,
        issuedDateLabel: formatDateID(new Date())
      });

      const resolvedChecklist = parseSopChecklist(
        sopChecklistOverride !== undefined ? sopChecklistOverride : template?.sopChecklistJson
      );

      const created = await prisma.employeeDocument.create({
        data: {
          tenantId,
          userId: targetUser.id,
          issuedById: req.user?.id || null,
          templateId: template?.id || null,
          docNumber,
          docType: ['CONTRACT_SOP', 'SOP_ONLY', 'WARNING_LETTER'].includes(docType) ? docType : 'CONTRACT_SOP',
          contractKind: resolvedKind,
          title: String(title || template?.name || `Kontrak Kerja & SOP — ${targetUser.name}`).trim().slice(0, 160),
          employeeName: targetUser.name,
          employeeNik: employeeNik ? String(employeeNik).trim().slice(0, 32) : null,
          employeePhone: employeePhone ? String(employeePhone).trim().slice(0, 32) : null,
          employeeAddress: employeeAddress ? String(employeeAddress).trim().slice(0, 300) : null,
          roleTitle: resolvedRoleTitle.slice(0, 80),
          startDate: parsedStart,
          endDate: parsedEnd,
          baseSalary: numBaseSalary,
          mealAllowance: numMealAllowance,
          workHours: resolvedWorkHours.slice(0, 120),
          commissionSnapshot: resolvedCommission.slice(0, 240),
          renderedContractBody,
          sopChecklistJson: JSON.stringify(resolvedChecklist),
          status: 'DRAFT'
        }
      });

      await AuditLogger.log({
        tenantId,
        userId: req.user?.id,
        action: 'HR_DOCUMENT_ISSUED',
        resource: 'HR_DOCUMENT',
        resourceId: created.id,
        description: `Terbitkan ${created.docNumber} untuk ${targetUser.name} (${created.contractKind})`
      });

      return res.status(201).json({
        ...created,
        signTokenHash: undefined,
        sopChecklist: resolvedChecklist,
        sopAcceptedIds: []
      });
    } catch (err: any) {
      console.error('Error issuing HR document:', err);
      return res.status(500).json({ error: 'Gagal menerbitkan Kontrak Kerja & SOP.' });
    }
  }
);

/**
 * POST /api/hr-documents/documents/:id/send-wa
 * Menerbitkan/memperbarui token E-Sign (7 hari), mengubah DRAFT -> SENT, & kirim via WA Gateway atau fallback wa.me
 */
router.post(
  '/documents/:id/send-wa',
  requirePermission(['employees.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = getActiveTenantId(req);
      if (!tenantId) return res.status(400).json({ error: 'Tenant context required' });

      const id = String(req.params.id);
      const doc = await prisma.employeeDocument.findFirst({
        where: { id, tenantId }
      });

      if (!doc) return res.status(404).json({ error: 'Dokumen tidak ditemukan.' });
      if (doc.status === 'REVOKED') {
        return res.status(400).json({ error: 'Dokumen yang sudah dicabut tidak dapat dikirim.' });
      }
      if (doc.status === 'SIGNED') {
        return res.status(400).json({ error: 'Dokumen ini sudah ditandatangani oleh karyawan.' });
      }

      const rawPhone = String(req.body?.phone || doc.employeePhone || '').trim();
      const cleanPhone = normalizePhoneForWa(rawPhone);

      const { rawToken, tokenHash } = generateSignToken();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 hari

      const updated = await prisma.employeeDocument.update({
        where: { id: doc.id },
        data: {
          status: 'SENT',
          signTokenHash: tokenHash,
          signTokenExpiresAt: expiresAt,
          ...(rawPhone ? { employeePhone: rawPhone.slice(0, 32) } : {})
        }
      });

      const settings = await prisma.settings.findFirst({
        where: { tenantId },
        select: { storeName: true }
      });
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { name: true }
      });
      const storeName = settings?.storeName || tenant?.name || 'Manajemen Usaha';

      const baseUrl = resolveBaseAppUrl(req);
      const signUrl = `${baseUrl}/hr-sign/${rawToken}`;

      const waMessage = [
        `Halo *${doc.employeeName}*,`,
        `Selamat bergabung di *${storeName}*! 🤝`,
        '',
        `Berikut dokumen resmi *${doc.title}* (*${doc.docNumber}*) untuk jabatan *${doc.roleTitle}*:`,
        `👉 ${signUrl}`,
        '',
        'Silakan buka tautan di atas melalui HP Anda, baca isi perjanjian kerja, centang persetujuan SOP, lalu bubuhkan tanda tangan digital Anda.',
        '_(Tautan berlaku 7 hari)_'
      ].join('\n');

      let gatewaySent = false;
      if (cleanPhone) {
        try {
          const waAllowed = await featureService.isEnabled(tenantId, 'crm.whatsapp');
          if (waAllowed) {
            const sendRes = await whatsAppManager.sendMessage(
              tenantId,
              cleanPhone,
              waMessage,
              {
                triggerKey: 'HR_CONTRACT_SIGN',
                referenceId: doc.docNumber,
                recipientName: doc.employeeName
              }
            );
            gatewaySent = !!sendRes?.success;
          }
        } catch (waErr) {
          console.warn('WA Gateway HR send fallback to wa.me:', waErr);
        }
      }

      const waLink = cleanPhone
        ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(waMessage)}`
        : `https://wa.me/?text=${encodeURIComponent(waMessage)}`;

      await AuditLogger.log({
        tenantId,
        userId: req.user?.id,
        action: 'HR_DOCUMENT_SENT_WA',
        resource: 'HR_DOCUMENT',
        resourceId: doc.id,
        description: `Kirim tautan E-Sign ${doc.docNumber} (gatewaySent=${gatewaySent})`
      });

      return res.json({
        success: true,
        id: updated.id,
        docNumber: updated.docNumber,
        status: updated.status,
        signUrl,
        waLink,
        gatewaySent,
        message: waMessage,
        expiresAt
      });
    } catch (err: any) {
      console.error('Error sending HR document via WA:', err);
      return res.status(500).json({ error: 'Gagal menerbitkan tautan WhatsApp E-Sign.' });
    }
  }
);

/**
 * PATCH /api/hr-documents/documents/:id/revoke
 */
router.patch(
  '/documents/:id/revoke',
  requirePermission(['employees.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = getActiveTenantId(req);
      if (!tenantId) return res.status(400).json({ error: 'Tenant context required' });

      const id = String(req.params.id);
      const doc = await prisma.employeeDocument.findFirst({ where: { id, tenantId } });
      if (!doc) return res.status(404).json({ error: 'Dokumen tidak ditemukan.' });
      if (doc.status === 'REVOKED') {
        return res.status(400).json({ error: 'Dokumen sudah berstatus dicabut.' });
      }

      const reason = String(req.body?.reason || 'Dicabut oleh Manajemen').trim().slice(0, 240);
      const updated = await prisma.employeeDocument.update({
        where: { id: doc.id },
        data: {
          status: 'REVOKED',
          revokedAt: new Date(),
          revokedReason: reason
        }
      });

      await AuditLogger.log({
        tenantId,
        userId: req.user?.id,
        action: 'HR_DOCUMENT_REVOKED',
        resource: 'HR_DOCUMENT',
        resourceId: doc.id,
        description: `Cabut dokumen ${doc.docNumber}: ${reason}`
      });

      return res.json({
        success: true,
        id: updated.id,
        status: updated.status,
        revokedAt: updated.revokedAt,
        revokedReason: updated.revokedReason
      });
    } catch (err: any) {
      console.error('Error revoking HR document:', err);
      return res.status(500).json({ error: 'Gagal mencabut dokumen.' });
    }
  }
);

export default router;
