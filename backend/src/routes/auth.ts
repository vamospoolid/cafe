import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { authenticateToken, AuthRequest, getDefaultPermissionsForRole } from '../middlewares/authMiddleware';
import { resolveTenantFromRequest } from '../middlewares/tenantResolver';
import { AuditLogger } from '../services/AuditLogger';
import { getJwtSecret, revokeToken, isTokenRevoked } from '../utils/jwtSecret';
import { validateRequestBody } from '../utils/requestValidator';
import { setEphemeralJson, getEphemeralJson, deleteEphemeralKey } from '../lib/ephemeralStore';
import prisma from '../db';

const router = Router();

type RegistrationOtpRecord = { otp: string; channel: string; expiresAt: number };

// Helper: Generate structured JWT token and user profile with multi-tenant context
async function generateAuthResponse(userId: number, requestedTenantId?: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      memberships: {
        include: {
          tenant: {
            include: {
              outlets: {
                where: { status: 'ACTIVE' },
                take: 1
              }
            }
          },
          role: {
            include: {
              permissions: {
                include: {
                  permission: true
                }
              }
            }
          }
        }
      }
    }
  });

  if (!user) throw new Error('User not found');

  // Cari active membership
  let activeMembership = user.memberships.find(
    m => requestedTenantId 
      ? (m.tenantId === requestedTenantId && m.status === 'ACTIVE') 
      : ((user as any).tenantId ? m.tenantId === (user as any).tenantId && m.status === 'ACTIVE' : m.status === 'ACTIVE')
  );

  // Jika belum ada membership terdaftar, fallback ke membership pertama atau user.tenantId
  let activeTenantId = activeMembership?.tenantId || (user as any).tenantId || requestedTenantId;
  if (!activeTenantId && user.memberships && user.memberships.length > 0) {
    activeTenantId = user.memberships[0].tenantId;
  }
  let activeOutletId = activeMembership?.tenant?.outlets?.[0]?.id || (activeMembership as any)?.outletId || null;
  let activeRoleName = activeMembership?.role?.name || user.role;
  let activeRoleId = activeMembership?.roleId || undefined;

  let permissionKeys: string[] = [];
  if (activeMembership?.role?.permissions) {
    permissionKeys = activeMembership.role.permissions.map(rp => rp.permission.key);
  }

  // Fallback default permissions jika belum ada role mapping
  if (permissionKeys.length === 0) {
    try {
      const parsedLegacy = JSON.parse(user.permissions || '{}');
      if (parsedLegacy.canVoid) permissionKeys.push('pos.void');
      if (parsedLegacy.canDiscount) permissionKeys.push('pos.discount');
      if (parsedLegacy.canEditMenu) permissionKeys.push('products.manage');
      if (parsedLegacy.canViewReports) permissionKeys.push('reports.view');
      if (parsedLegacy.canManageStaff) permissionKeys.push('employees.manage');
    } catch (e) {}

    const roleDefaults = getDefaultPermissionsForRole(activeRoleName || user.role);
    for (const perm of roleDefaults) {
      if (!permissionKeys.includes(perm)) {
        permissionKeys.push(perm);
      }
    }
  }

  // Backward-compatible boolean object untuk frontend legacy
  const legacyPermissions = {
    canVoid: permissionKeys.includes('pos.void') || activeRoleName === 'OWNER' || user.role === 'Admin',
    canDiscount: permissionKeys.includes('pos.discount') || activeRoleName === 'OWNER' || user.role === 'Admin',
    canEditMenu: permissionKeys.includes('products.manage') || activeRoleName === 'OWNER' || user.role === 'Admin',
    canViewReports: permissionKeys.includes('reports.view') || activeRoleName === 'OWNER' || user.role === 'Admin',
    canManageStaff: permissionKeys.includes('employees.manage') || activeRoleName === 'OWNER' || user.role === 'Admin'
  };

  const isPlatformAdmin = Boolean(user.isPlatformAdmin || user.role === 'SUPERADMIN');
  const tokenPayload = {
    id: user.id,
    username: user.username,
    name: user.name,
    tenantId: activeTenantId,
    outletId: activeOutletId,
    role: activeRoleName,
    roleId: activeRoleId,
    permissions: permissionKeys,
    isPlatformAdmin,
    businessType: activeMembership?.tenant?.businessType || (user as any).businessType || 'CAFE'
  };

  const secret = getJwtSecret();
  const token = jwt.sign({ ...tokenPayload, tokenType: 'ACCESS', jti: crypto.randomUUID() }, secret, { expiresIn: '1d' });
  const refreshToken = jwt.sign(
    { id: user.id, tenantId: activeTenantId, outletId: activeOutletId, tokenType: 'REFRESH', jti: crypto.randomUUID() },
    secret,
    { expiresIn: '7d' }
  );

  const { passwordHash, ...safeUser } = user;
  (safeUser as any).isPlatformAdmin = isPlatformAdmin;
  const effectiveBusinessType = activeMembership?.tenant?.businessType || (user as any).businessType || 'CAFE';

  const membershipsList = (user.memberships || []).map(m => ({
    tenantId: m.tenantId,
    tenantName: m.tenant?.name || 'Mitra POS',
    tenantSlug: m.tenant?.slug || 'mitra-pos',
    businessType: m.tenant?.businessType || 'CAFE',
    roleName: m.role?.name || user.role,
    status: m.status
  }));

  return {
    token,
    refreshToken,
    expiresIn: '1d',
    user: {
      ...safeUser,
      tenantId: activeTenantId,
      outletId: activeOutletId,
      role: activeRoleName,
      roleId: activeRoleId,
      businessType: effectiveBusinessType,
      tenantBusinessType: effectiveBusinessType,
      tenant: {
        id: activeTenantId,
        name: activeMembership?.tenant?.name || 'Mitra POS',
        slug: activeMembership?.tenant?.slug || 'mitra-pos',
        businessType: effectiveBusinessType
      },
      permissionKeys,
      permissions: legacyPermissions, // Object for old frontend compatibility
      memberships: membershipsList
    }
  };
}

// POST /api/auth/login
router.post(
  '/login',
  validateRequestBody({
    username: { required: true, type: 'string', minLength: 1, maxLength: 100, message: 'Username wajib diisi.' },
    password: { required: true, type: 'string', minLength: 1, maxLength: 200, message: 'Password wajib diisi.' }
  }),
  async (req: Request, res: Response) => {
  try {
    const { username, password, tenantSlug } = req.body;
    
    if (!username || !password) {
      return res.status(400).json({ error: 'Username dan Password wajib diisi.' });
    }

    const cleanUsername = String(username).trim().toLowerCase();

    // Resolusi tenant context (dari body tenantSlug atau dari Host subdomain request)
    let requestedTenantId: string | undefined;
    if (tenantSlug) {
      const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
      if (tenant) requestedTenantId = tenant.id;
    }
    if (!requestedTenantId) {
      const resolvedTenant = await resolveTenantFromRequest(req);
      if (resolvedTenant) requestedTenantId = resolvedTenant.id;
    }

    // 1. Cari user di tenant spesifik jika tenant context tersedia (utamakan akun native tenant tersebut)
    let user = null;
    if (requestedTenantId) {
      user = await prisma.user.findFirst({
        where: {
          username: cleanUsername,
          tenantId: requestedTenantId
        }
      });
      if (!user) {
        user = await prisma.user.findFirst({
          where: {
            username: cleanUsername,
            memberships: { some: { tenantId: requestedTenantId } }
          }
        });
      }
    }

    // 2. Fallback: jika login tanpa subdomain atau platform superadmin
    if (!user) {
      user = await prisma.user.findFirst({
        where: { username: cleanUsername }
      });
    }

    if (!user) {
      return res.status(401).json({ error: 'Username tidak ditemukan.' });
    }

    if (user.status !== 'Aktif') {
      return res.status(403).json({ error: 'Akun ini dinonaktifkan.' });
    }

    let isPasswordValid = await bcrypt.compare(password, user.passwordHash);
    if (!isPasswordValid && user.pin && user.pin === password) {
      isPasswordValid = true;
    }
    
    if (!isPasswordValid) {
      return res.status(401).json({ error: 'Password atau PIN salah.' });
    }

    const authData = await generateAuthResponse(user.id, requestedTenantId);

    // Audit Log: User Login
    await AuditLogger.log({
      tenantId: authData.user.tenantId,
      outletId: authData.user.outletId,
      userId: user.id,
      userName: user.name,
      userRole: authData.user.role,
      action: 'LOGIN',
      resource: 'AUTH',
      resourceId: String(user.id),
      description: `User ${user.name} (@${user.username}) berhasil login.`,
      severity: 'INFO'
    }, req);

    res.status(200).json({
      message: 'Login Berhasil',
      ...authData
    });

  } catch (error) {
    console.error('Login Error:', error);
    res.status(500).json({ error: 'Terjadi kesalahan pada server.' });
  }
});

// POST /api/auth/switch-pin — Hanya boleh berpindah antar-staf dalam tenant aktif sesi terminal
router.post('/switch-pin', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const activeTenantId = req.user?.tenantId;
    if (!activeTenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia.', code: 'MISSING_TENANT_CONTEXT' });
    }

    const { pin, userId, username } = req.body || {};
    const cleanPin = String(pin || '').trim();
    if (!cleanPin || !/^\d{4,8}$/.test(cleanPin)) {
      return res.status(400).json({ error: 'PIN 4-8 digit wajib diisi.' });
    }

    const candidates = await prisma.tenantMembership.findMany({
      where: {
        tenantId: activeTenantId,
        status: 'ACTIVE',
        user: {
          status: 'Aktif',
          ...(userId ? { id: Number(userId) } : {}),
          ...(username ? { username: String(username).trim().toLowerCase() } : {})
        },
        OR: [
          { pin: cleanPin },
          { user: { pin: cleanPin } }
        ]
      },
      include: { user: true }
    });

    const matchedMembership = candidates.find(m => (m.pin || m.user.pin) === cleanPin);
    if (!matchedMembership) {
      return res.status(401).json({ error: 'PIN salah atau pengguna tidak aktif di outlet ini.' });
    }

    const authData = await generateAuthResponse(matchedMembership.user.id, activeTenantId);

    await AuditLogger.log({
      tenantId: authData.user.tenantId,
      outletId: authData.user.outletId,
      userId: matchedMembership.user.id,
      userName: matchedMembership.user.name,
      userRole: authData.user.role,
      action: 'SWITCH_PIN',
      resource: 'AUTH',
      resourceId: String(matchedMembership.user.id),
      description: `User ${matchedMembership.user.name} beralih sesi menggunakan Quick PIN.`,
      severity: 'INFO'
    }, req);

    res.status(200).json({
      message: 'Berhasil beralih kasir',
      ...authData
    });

  } catch (error) {
    console.error('Switch PIN Error:', error);
    res.status(500).json({ error: 'Terjadi kesalahan pada server.' });
  }
});

// GET /api/auth/staff-list — Terkunci pada tenant sesi yang terautentikasi
router.get('/staff-list', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }
    
    const staff = await prisma.user.findMany({
      where: {
        status: 'Aktif',
        memberships: { some: { tenantId, status: 'ACTIVE' } }
      },
      select: {
        id: true,
        name: true,
        username: true,
        role: true
      },
      orderBy: { name: 'asc' }
    });
    res.json(staff);
  } catch (error) {
    console.error('Staff list error:', error);
    res.status(500).json({ error: 'Gagal mengambil daftar staf' });
  }
});

// POST /api/auth/qr-login — Wajib sesi terminal terautentikasi + token QR bertanda tangan atau PIN terverifikasi dalam tenant aktif
router.post('/qr-login', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const activeTenantId = req.user?.tenantId;
    if (!activeTenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia.', code: 'MISSING_TENANT_CONTEXT' });
    }

    const { code } = req.body || {};
    if (!code || typeof code !== 'string') {
      return res.status(400).json({ error: 'Kode QR / Barcode ID diperlukan.' });
    }

    const cleanCode = code.trim();
    let targetUser: any = null;

    // 1. Tolak mentah-mentah format tidak aman berbasis ID / username / nama
    if (/^(STAFF-|ID-|ID:)/i.test(cleanCode)) {
      return res.status(401).json({
        error: 'Format QR ID tanpa tanda tangan kriptografis tidak diizinkan. Gunakan QR Token resmi atau PIN staf.',
        code: 'UNSAFE_QR_FORMAT_REJECTED'
      });
    }

    // 2. Jalur Signed JWT QR Token (purpose: STAFF_QR_LOGIN)
    if (cleanCode.split('.').length === 3) {
      try {
        const decoded = jwt.verify(cleanCode, getJwtSecret()) as any;
        if (decoded?.purpose === 'STAFF_QR_LOGIN' && decoded?.tenantId === activeTenantId && decoded?.userId) {
          const membership = await prisma.tenantMembership.findUnique({
            where: {
              userId_tenantId: {
                userId: Number(decoded.userId),
                tenantId: activeTenantId
              }
            },
            include: { user: true }
          });
          if (membership && membership.status === 'ACTIVE' && membership.user.status === 'Aktif') {
            targetUser = membership.user;
          }
        }
      } catch {
        return res.status(401).json({ error: 'Token QR tidak valid atau telah kedaluwarsa.', code: 'INVALID_QR_TOKEN' });
      }
    } else if (/^(PIN-|PIN:)?\d{4,8}$/i.test(cleanCode)) {
      // 3. Jalur Badge PIN staf dalam tenant yang sedang aktif
      const parsedPin = cleanCode.replace(/^(PIN-|PIN:)/i, '');
      const candidates = await prisma.tenantMembership.findMany({
        where: {
          tenantId: activeTenantId,
          status: 'ACTIVE',
          user: { status: 'Aktif' },
          OR: [
            { pin: parsedPin },
            { user: { pin: parsedPin } }
          ]
        },
        include: { user: true }
      });
      const matched = candidates.find(m => (m.pin || m.user.pin) === parsedPin);
      if (matched) {
        targetUser = matched.user;
      }
    }

    if (!targetUser) {
      return res.status(401).json({ error: 'Kartu QR ID / PIN tidak dikenali pada outlet ini.' });
    }

    const authData = await generateAuthResponse(targetUser.id, activeTenantId);

    // Audit Log: Quick QR/PIN Switch
    await AuditLogger.log({
      tenantId: authData.user.tenantId,
      outletId: authData.user.outletId,
      userId: targetUser.id,
      userName: targetUser.name,
      userRole: authData.user.role,
      action: 'SWITCH_PIN',
      resource: 'AUTH',
      resourceId: String(targetUser.id),
      description: `User ${targetUser.name} beralih sesi menggunakan kartu QR / PIN terverifikasi.`,
      severity: 'INFO'
    }, req);

    res.status(200).json({
      message: `Beralih ke pengguna: ${targetUser.name}`,
      ...authData
    });

  } catch (error) {
    console.error('QR Login Error:', error);
    res.status(500).json({ error: 'Gagal memproses login QR ID' });
  }
});

// POST /api/auth/switch-tenant - Beralih konteks tenant aktif bagi user
router.post('/switch-tenant', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    const { tenantId, outletId } = req.body;

    if (!userId || !tenantId) {
      return res.status(400).json({ error: 'tenantId diperlukan.' });
    }

    // Cek apakah user memiliki membership aktif di tenant tujuan
    const membership = await prisma.tenantMembership.findUnique({
      where: {
        userId_tenantId: {
          userId,
          tenantId
        }
      },
      include: {
        tenant: {
          include: {
            outlets: true
          }
        }
      }
    });

    if (!membership || membership.status !== 'ACTIVE') {
      return res.status(403).json({ error: 'Anda tidak memiliki akses aktif ke tenant ini.' });
    }

    const authData = await generateAuthResponse(userId, tenantId);
    if (outletId) {
      authData.user.outletId = outletId;
      // Re-sign token with specified outlet
      authData.token = jwt.sign(
        {
          id: authData.user.id,
          username: authData.user.username,
          name: authData.user.name,
          role: authData.user.role,
          roleId: (authData.user as any).roleId,
          tenantId: authData.user.tenantId,
          outletId: outletId,
          permissions: authData.user.permissionKeys,
          isPlatformAdmin: authData.user.isPlatformAdmin,
          businessType: authData.user.businessType || 'CAFE',
          tokenType: 'ACCESS',
          jti: crypto.randomUUID()
        },
        getJwtSecret(),
        { expiresIn: '1d' }
      );
    }

    // Audit Log: Switch Tenant
    await AuditLogger.log({
      tenantId: authData.user.tenantId,
      outletId: authData.user.outletId,
      userId: Number(userId),
      userName: authData.user.name,
      userRole: authData.user.role,
      action: 'SWITCH_TENANT',
      resource: 'AUTH',
      resourceId: tenantId,
      description: `User ${authData.user.name} beralih ke bisnis "${membership.tenant.name}".`,
      severity: 'INFO'
    }, req);

    res.json({
      message: `Beralih ke tenant: ${membership.tenant.name}`,
      ...authData
    });
  } catch (error) {
    console.error('Switch Tenant Error:', error);
    res.status(500).json({ error: 'Gagal beralih tenant.' });
  }
});

// POST /api/auth/switch-outlet - Beralih cabang/outlet aktif dalam tenant yang sama
router.post('/switch-outlet', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.user;
    const { outletId } = req.body;

    if (!user || !outletId) {
      return res.status(400).json({ error: 'outletId diperlukan.' });
    }

    const outlet = await prisma.outlet.findFirst({
      where: { id: outletId, tenantId: user.tenantId, status: 'ACTIVE' }
    });

    if (!outlet) {
      return res.status(404).json({ error: 'Outlet cabang tidak ditemukan atau tidak aktif.' });
    }

    // Generate new JWT with updated outletId
    const newToken = jwt.sign(
      {
        id: user.id,
        username: user.username,
        name: user.name,
        role: user.role,
        roleId: (user as any).roleId,
        tenantId: user.tenantId,
        outletId: outlet.id,
        permissions: (user as any).permissions,
        isPlatformAdmin: (user as any).isPlatformAdmin,
        tokenType: 'ACCESS',
        jti: crypto.randomUUID()
      },
      getJwtSecret(),
      { expiresIn: '1d' }
    );

    // Audit Log: Switch Outlet
    await AuditLogger.log({
      tenantId: user.tenantId,
      outletId: outlet.id,
      userId: user.id,
      userName: user.name,
      userRole: user.role,
      action: 'SWITCH_OUTLET',
      resource: 'AUTH',
      resourceId: outlet.id,
      description: `User ${user.name} beralih ke cabang "${outlet.name}" (${outlet.code}).`,
      severity: 'INFO'
    }, req);

    res.json({
      message: `Beralih ke outlet: ${outlet.name} (${outlet.code})`,
      token: newToken,
      outlet
    });
  } catch (err) {
    console.error('Switch Outlet Error:', err);
    res.status(500).json({ error: 'Gagal beralih outlet cabang.' });
  }
});

// GET /api/auth/check-slug - Realtime slug availability check (dipakai TenantRegisterWizard)
router.get('/check-slug', async (req: Request, res: Response) => {
  try {
    const rawSlug = (req.query.slug as string || '').trim().toLowerCase();
    if (!rawSlug) {
      return res.status(400).json({ available: false, error: 'Slug tidak boleh kosong.' });
    }

    const cleanSlug = rawSlug.replace(/[^a-z0-9-]/g, '');
    if (cleanSlug.length < 3) {
      return res.status(400).json({ available: false, error: 'Slug minimal 3 karakter.' });
    }
    if (cleanSlug.length > 40) {
      return res.status(400).json({ available: false, error: 'Slug maksimal 40 karakter.' });
    }

    const reserved = ['admin', 'api', 'app', 'www', 'mail', 'blog', 'demo', 'test', 'dev', 'staging', 'platform', 'pos', 'cafe', 'codenusa', 'bengkel', 'bengkel-motor', 'posbengkel', 'bengkel-app'];
    if (reserved.includes(cleanSlug)) {
      return res.status(200).json({ available: false, error: `Slug '${cleanSlug}' adalah nama reserved sistem dan tidak dapat digunakan.` });
    }

    const existing = await prisma.tenant.findUnique({ where: { slug: cleanSlug } });
    if (existing) {
      // Beri 3 saran slug otomatis
      const suggestions = [
        `${cleanSlug}1`,
        `${cleanSlug}-toko`,
        `toko-${cleanSlug}`
      ];
      return res.status(200).json({
        available: false,
        error: `Subdomain '${cleanSlug}.codenusa.id' sudah digunakan bisnis lain.`,
        suggestions
      });
    }

    return res.status(200).json({
      available: true,
      slug: cleanSlug,
      message: `✅ '${cleanSlug}.codenusa.id' tersedia!`
    });
  } catch (error) {
    console.error('Check Slug Error:', error);
    res.status(500).json({ available: false, error: 'Gagal memeriksa ketersediaan slug.' });
  }
});

// POST /api/auth/request-otp - Kirim kode OTP 6 digit ke Email / WhatsApp untuk verifikasi registrasi mandiri
router.post('/request-otp', async (req: Request, res: Response) => {
  try {
    const { target, channel = 'WHATSAPP' } = req.body;
    const cleanTarget = String(target || '').trim().toLowerCase();
    if (!cleanTarget) {
      return res.status(400).json({ error: 'Nomor WhatsApp atau alamat Email wajib diisi.' });
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const expiresAt = Date.now() + 10 * 60 * 1000; // 10 menit
    await setEphemeralJson<RegistrationOtpRecord>(
      `auth:otp:${cleanTarget}`,
      {
        otp,
        channel: String(channel).toUpperCase(),
        expiresAt
      },
      600
    );

    return res.status(200).json({
      success: true,
      channel: String(channel).toUpperCase(),
      target: cleanTarget,
      expiresInSeconds: 600,
      message: `Kode OTP 6 digit telah dikirim ke ${cleanTarget}.`,
      ...(process.env.NODE_ENV !== 'production' ? { otpPreview: otp } : {})
    });
  } catch (error: any) {
    console.error('Request OTP Error:', error);
    return res.status(500).json({ error: 'Gagal mengirim kode OTP verifikasi.' });
  }
});

// POST /api/auth/verify-otp - Verifikasi kode OTP 6 digit sebelum membuat tenant
router.post('/verify-otp', async (req: Request, res: Response) => {
  try {
    const { target, otp } = req.body;
    const cleanTarget = String(target || '').trim().toLowerCase();
    const cleanOtp = String(otp || '').trim();

    if (!cleanTarget || !cleanOtp) {
      return res.status(400).json({ error: 'Target dan kode OTP wajib diisi.' });
    }

    const otpKey = `auth:otp:${cleanTarget}`;
    const record = await getEphemeralJson<RegistrationOtpRecord>(otpKey);
    if (!record) {
      return res.status(400).json({ error: 'Kode OTP tidak ditemukan atau belum diminta.', code: 'OTP_NOT_FOUND' });
    }

    if (Date.now() > record.expiresAt) {
      await deleteEphemeralKey(otpKey);
      return res.status(400).json({ error: 'Kode OTP sudah kedaluwarsa. Silakan minta kode baru.', code: 'OTP_EXPIRED' });
    }

    if (record.otp !== cleanOtp) {
      return res.status(400).json({ error: 'Kode OTP tidak sesuai. Periksa kembali 6 digit angka Anda.', code: 'OTP_INVALID' });
    }

    await deleteEphemeralKey(otpKey);
    const verificationToken = jwt.sign(
      { target: cleanTarget, channel: record.channel, verified: true, purpose: 'TENANT_REGISTRATION', jti: crypto.randomUUID() },
      getJwtSecret(),
      { expiresIn: '30m' }
    );

    return res.status(200).json({
      success: true,
      verified: true,
      target: cleanTarget,
      verificationToken,
      message: 'Verifikasi berhasil! Silakan lanjutkan pembuatan akun bisnis Anda.'
    });
  } catch (error: any) {
    console.error('Verify OTP Error:', error);
    return res.status(500).json({ error: 'Gagal memverifikasi kode OTP.' });
  }
});

// POST /api/auth/register-tenant - Pendaftaran mandiri tenant baru (Onboarding Wizard & Facebook Ads Lead)
router.post('/register-tenant', async (req: Request, res: Response) => {
  try {
    const {
      businessName,
      slug: rawSlug,
      planCode,
      outletName,
      outletCode,
      ownerName: rawOwnerName,
      ownerUsername: rawOwnerUsername,
      ownerPassword: rawOwnerPassword,
      ownerPin,
      businessType: rawBusinessType,
      phone: rawPhone,
      email: rawEmail,
      address: rawAddress,
      city: rawCity,
      timezone: rawTimezone,
      currency: rawCurrency,
      taxPercentage: rawTaxPercentage,
      taxRate: rawTaxRate,
      servicePercentage: rawServicePercentage,
      serviceCharge: rawServiceCharge,
      includeTax: rawIncludeTax,
      verificationToken,
      utmSource,
      utmCampaign,
      utmMedium,
      fbclid
    } = req.body;

    // Validasi OTP verificationToken (wajib, kecuali bypass dev eksplisit non-produksi)
    const allowDevBypass =
      process.env.NODE_ENV !== 'production' &&
      process.env.ALLOW_UNVERIFIED_DEV_REGISTRATION === 'true';

    let verifiedContact: string | null = null;
    let verifiedTokenRaw: string | null = null;
    if (verificationToken) {
      const cleanToken = String(verificationToken).trim();
      if (await isTokenRevoked(cleanToken)) {
        return res.status(400).json({ error: 'Token verifikasi OTP sudah pernah digunakan.', code: 'VERIFICATION_TOKEN_USED' });
      }
      try {
        const decodedOtp = jwt.verify(cleanToken, getJwtSecret()) as any;
        if (decodedOtp?.verified && decodedOtp?.purpose === 'TENANT_REGISTRATION') {
          verifiedContact = decodedOtp.target;
          verifiedTokenRaw = cleanToken;
        } else {
          return res.status(400).json({ error: 'Token verifikasi OTP tidak valid.', code: 'INVALID_VERIFICATION_TOKEN' });
        }
      } catch (e) {
        return res.status(400).json({ error: 'Token verifikasi OTP tidak valid atau telah kedaluwarsa.', code: 'INVALID_VERIFICATION_TOKEN' });
      }
    } else if (!allowDevBypass) {
      return res.status(400).json({
        error: 'Verifikasi OTP WhatsApp/Email wajib diselesaikan sebelum mendaftarkan bisnis baru.',
        code: 'OTP_VERIFICATION_REQUIRED'
      });
    }

    const normalizedType = String(rawBusinessType || 'CAFE').toUpperCase();
    const businessType = ['RETAIL', 'BENGKEL', 'LAUNDRY', 'RENTAL', 'CAFE'].includes(normalizedType) ? normalizedType : 'CAFE';

    if (!businessName || !businessName.trim()) {
      return res.status(400).json({
        error: 'Mohon masukkan Nama Usaha / Toko Anda.'
      });
    }

    // Bersihkan & validasi No. Telepon / WhatsApp
    const cleanPhone = String(rawPhone || '').replace(/[^0-9]/g, '');
    if (cleanPhone && cleanPhone.length < 8) {
      return res.status(400).json({ error: 'Nomor WhatsApp / HP tidak valid (minimal 8 digit).' });
    }
    const cleanEmail = rawEmail && String(rawEmail).trim() ? String(rawEmail).trim().toLowerCase() : null;
    const cleanTimezone = rawTimezone && String(rawTimezone).trim() ? String(rawTimezone).trim() : 'Asia/Jakarta';
    const cleanCurrency = rawCurrency && String(rawCurrency).trim() ? String(rawCurrency).trim().toUpperCase() : 'IDR';
    const cleanTaxPercentage = rawTaxPercentage !== undefined
      ? Math.max(0, Math.min(100, Number(rawTaxPercentage) || 0))
      : (rawTaxRate !== undefined ? Math.max(0, Math.min(100, Number(rawTaxRate) || 0)) : 10);
    const cleanServicePercentage = rawServicePercentage !== undefined
      ? Math.max(0, Math.min(100, Number(rawServicePercentage) || 0))
      : (rawServiceCharge !== undefined ? Math.max(0, Math.min(100, Number(rawServiceCharge) || 0)) : 5);
    const cleanIncludeTax = Boolean(rawIncludeTax);

    // 1. Validasi / Auto-generate Slug Subdomain
    let cleanSlug = String(rawSlug || '').toLowerCase().replace(/[^a-z0-9-]/g, '').trim();
    if (!cleanSlug) {
      cleanSlug = businessName.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
      if (cleanSlug.length < 3) {
        cleanSlug = `toko${Math.floor(1000 + Math.random() * 9000)}`;
      }
      const existingCheck = await prisma.tenant.findUnique({ where: { slug: cleanSlug } });
      if (existingCheck) {
        cleanSlug = `${cleanSlug}${Math.floor(100 + Math.random() * 900)}`;
      }
    }

    const reservedSlugs = ['admin', 'api', 'app', 'www', 'mail', 'blog', 'demo', 'test', 'dev', 'staging', 'platform', 'pos', 'cafe', 'codenusa', 'bengkel', 'bengkel-motor', 'posbengkel', 'bengkel-app'];
    if (reservedSlugs.includes(cleanSlug)) {
      cleanSlug = `${cleanSlug}${Math.floor(100 + Math.random() * 900)}`;
    }

    const existingTenant = await prisma.tenant.findUnique({ where: { slug: cleanSlug } });
    if (existingTenant) {
      return res.status(400).json({ error: `Subdomain slug '${cleanSlug}' sudah digunakan. Silakan gunakan nama lain.` });
    }

    // 2. Validasi / Auto-generate Owner Username
    const RESERVED_USERNAMES = new Set(['admin', 'ahmad', 'superadmin', 'developer', 'root', 'system']);
    let ownerUsername = String(rawOwnerUsername || '').toLowerCase().trim().replace(/[^a-z0-9_]/g, '');
    if (ownerUsername && RESERVED_USERNAMES.has(ownerUsername)) {
      return res.status(400).json({ error: `Username "${ownerUsername}" dicadangkan oleh sistem. Silakan pilih username lain.`, code: 'RESERVED_USERNAME' });
    }
    if (!ownerUsername) {
      ownerUsername = cleanPhone ? cleanPhone : `${cleanSlug}_owner`;
    }
    if (RESERVED_USERNAMES.has(ownerUsername)) {
      ownerUsername = `${ownerUsername}_${crypto.randomInt(100, 1000)}`;
    }

    const existingUser = await prisma.user.findFirst({ where: { username: ownerUsername } });
    if (existingUser) {
      ownerUsername = `${ownerUsername}_${crypto.randomInt(10, 100)}`;
    }

    // 3. Owner Name, Password (wajib >= 6 karakter, tanpa default lemah) & PIN acak aman
    const ownerName = rawOwnerName && rawOwnerName.trim() ? rawOwnerName.trim() : (businessName ? `Owner ${businessName}` : 'Owner');
    const trimmedPassword = String(rawOwnerPassword || '').trim();
    if (trimmedPassword.length < 6) {
      return res.status(400).json({ error: 'Password minimal harus terdiri dari 6 karakter.' });
    }
    const ownerPassword = trimmedPassword;
    const passwordHash = await bcrypt.hash(ownerPassword, 10);

    let pin: string;
    if (ownerPin !== undefined && String(ownerPin).trim().length > 0) {
      const cleanPin = String(ownerPin).trim();
      if (!/^\d{4,8}$/.test(cleanPin)) {
        return res.status(400).json({ error: 'PIN Owner harus terdiri dari 4-8 digit angka.' });
      }
      pin = cleanPin;
    } else {
      pin = String(crypto.randomInt(100000, 1000000));
    }

    const fullAddress = [rawAddress, rawCity].filter(Boolean).map(s => String(s).trim()).filter(Boolean).join(', ');

    // 4. Tentukan Plan
    const targetPlan = await prisma.plan.findUnique({ where: { code: planCode || 'STARTER' } })
      || await prisma.plan.findFirst({ where: { code: 'STARTER' } });

    // 5. Eksekusi Pendaftaran Transaksional
    const trialDays = 14;
    const trialEndsAt = new Date();
    trialEndsAt.setDate(trialEndsAt.getDate() + trialDays);

    const result = await prisma.$transaction(async (tx) => {
      // Pastikan RLS bypass untuk provisioning tenant baru
      await tx.$executeRawUnsafe("SET LOCAL app.current_tenant_id = 'PLATFORM_SUPERADMIN';").catch(() => {});

      // a. Buat Tenant (Simpan phone & metadata Facebook Ads / UTM di notes)
      const tenant = await tx.tenant.create({
        data: {
          name: businessName,
          slug: cleanSlug,
          ownerName,
          phone: cleanPhone || null,
          email: cleanEmail,
          notes: JSON.stringify({
            address: rawAddress || '',
            city: rawCity || '',
            timezone: cleanTimezone,
            currency: cleanCurrency,
            verifiedContact,
            utmSource: utmSource || null,
            utmCampaign: utmCampaign || null,
            utmMedium: utmMedium || null,
            fbclid: fbclid || null,
            registeredVia: 'SELF_SERVE_ONBOARDING',
            registeredAt: new Date().toISOString()
          }),
          planId: targetPlan?.id,
          businessType,
          status: 'TRIAL',
          trialEndsAt
        }
      });

      // b. Buat Outlet Utama (Simpan alamat & phone)
      const primaryOutlet = await tx.outlet.create({
        data: {
          tenantId: tenant.id,
          name: outletName || `${businessName} (Pusat)`,
          code: outletCode || 'OUT-01',
          phone: cleanPhone || null,
          address: fullAddress || null,
          status: 'ACTIVE'
        }
      });

      // c. Buat User Owner
      const user = await tx.user.create({
        data: {
          name: ownerName,
          username: ownerUsername,
          passwordHash,
          pin,
          tenantId: tenant.id,
          role: 'OWNER',
          employmentType: 'FULL_TIME',
          permissions: JSON.stringify({
            canVoid: true,
            canDiscount: true,
            canEditMenu: true,
            canViewReports: true,
            canManageStaff: true
          }),
          status: 'Aktif'
        }
      });

      // d. Hubungkan Membership Owner — cari role global OWNER, fallback ke upsert
      let ownerRole = await tx.role.findFirst({
        where: { OR: [{ id: 'role-system-owner' }, { name: 'OWNER', tenantId: null }] }
      });
      if (!ownerRole) {
        // Fallback: buat role system OWNER jika belum ada (idempotent)
        ownerRole = await tx.role.upsert({
          where: { id: 'role-system-owner' },
          update: {},
          create: { id: 'role-system-owner', name: 'OWNER', tenantId: null }
        });
      }

      await tx.tenantMembership.create({
        data: {
          userId: user.id,
          tenantId: tenant.id,
          roleId: ownerRole.id,
          pin,
          employmentType: 'FULL_TIME',
          status: 'ACTIVE'
        }
      });

      // e. Inisialisasi TenantPaymentConfig
      await tx.tenantPaymentConfig.create({
        data: {
          tenantId: tenant.id,
          isMidtransEnabled: false,
          midtransMode: 'SANDBOX',
          enableQRIS: true,
          enableGoPay: true
        }
      });

      // f. Inisialisasi Settings Toko Default — gunakan nested connect agar kompatibel semua versi Prisma
      // NOTE: businessType TIDAK ada di model Settings, hanya ada di Tenant
      await tx.settings.create({
        data: {
          tenant: { connect: { id: tenant.id } },
          outlet: { connect: { id: primaryOutlet.id } },
          storeName: businessName,
          phone: cleanPhone || '',
          address: fullAddress || '',
          timezone: cleanTimezone,
          currency: cleanCurrency,
          taxRate: cleanTaxPercentage,
          serviceCharge: cleanServicePercentage,
          includeTax: cleanIncludeTax,
          receiptHeader: businessType === 'RETAIL'
            ? `TOKO GROSIR & RETAIL\n${businessName}`
            : (businessType === 'BENGKEL'
              ? `BENGKEL MOTOR & MOBIL\n${businessName}`
              : (businessType === 'LAUNDRY'
                ? `LAUNDRY KILOAN & SATUAN\n${businessName}`
                : (businessType === 'RENTAL'
                  ? `PENYEWAAN BAJU BODO & BUSANA ADAT\n${businessName}`
                  : `Selamat Datang di ${businessName}`))),
          receiptFooter: businessType === 'RENTAL'
            ? 'Maksimal sewa 3 hari kerja. Mohon kembalikan busana & aksesoris dalam keadaan baik. Terima kasih!'
            : 'Terima kasih atas kunjungan Anda!'
        }
      });

      // g. Inisialisasi Kategori & Produk Bawaan Sesuai Vertikal
      if (businessType === 'RETAIL') {
        const catSembako = await tx.category.create({
          data: { tenantId: tenant.id, name: 'Sembako & Beras', icon: '🌾', sortOrder: 1, printerTarget: 'NONE', stationTarget: 'NONE' }
        });
        const catBumbu = await tx.category.create({
          data: { tenantId: tenant.id, name: 'Minyak & Bumbu Dapur', icon: '🍳', sortOrder: 2, printerTarget: 'NONE', stationTarget: 'NONE' }
        });
        const catSnack = await tx.category.create({
          data: { tenantId: tenant.id, name: 'Minuman & Snack', icon: '☕', sortOrder: 3, printerTarget: 'NONE', stationTarget: 'NONE' }
        });

        // Produk Retail Sembako Awal
        await tx.product.createMany({
          data: [
            { tenantId: tenant.id, categoryId: catSembako.id, name: 'Beras Premium 5 Kg', barcode: '899100100001', buyPrice: 65000, sellPrice: 74000, sellPriceRetail: 74000, sellPriceGrosir: 71000, minQtyGrosir: 5, stock: 50, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catBumbu.id, name: 'Minyak Goreng 2 Liter', barcode: '899100100002', buyPrice: 32000, sellPrice: 36500, sellPriceRetail: 36500, sellPriceGrosir: 35000, minQtyGrosir: 6, stock: 40, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catSembako.id, name: 'Gula Pasir Kristal 1 Kg', barcode: '899100100003', buyPrice: 15500, sellPrice: 17500, sellPriceRetail: 17500, sellPriceGrosir: 16500, minQtyGrosir: 10, stock: 60, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catSembako.id, name: 'Telur Ayam Ras 1 Kg', barcode: '899100100004', buyPrice: 25000, sellPrice: 28500, sellPriceRetail: 28500, sellPriceGrosir: 27000, minQtyGrosir: 5, stock: 35, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catSnack.id, name: 'Kopi Kapal Api Renceng (10 sachet)', barcode: '899100100005', buyPrice: 12000, sellPrice: 14500, sellPriceRetail: 14500, sellPriceGrosir: 13500, minQtyGrosir: 10, stock: 80, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catSnack.id, name: 'Indomie Goreng (Dus/40pcs)', barcode: '899100100006', buyPrice: 108000, sellPrice: 118000, sellPriceRetail: 118000, sellPriceGrosir: 115000, minQtyGrosir: 3, stock: 25, status: 'Aktif' }
          ]
        });
      } else if (businessType === 'BENGKEL') {
        const catOli = await tx.category.create({
          data: { tenantId: tenant.id, name: 'Oli & Pelumas', icon: '🛢️', sortOrder: 1, printerTarget: 'NONE', stationTarget: 'NONE' }
        });
        const catPart = await tx.category.create({
          data: { tenantId: tenant.id, name: 'Sparepart & Suku Cadang', icon: '⚙️', sortOrder: 2, printerTarget: 'NONE', stationTarget: 'NONE' }
        });
        const catJasa = await tx.category.create({
          data: { tenantId: tenant.id, name: 'Jasa & Ongkos Servis', icon: '🔧', sortOrder: 3, printerTarget: 'NONE', stationTarget: 'NONE' }
        });

        await tx.product.createMany({
          data: [
            { tenantId: tenant.id, categoryId: catOli.id, name: 'Oli Mesin Matic 10W-40 0.8L', barcode: '899200100001', buyPrice: 42000, sellPrice: 55000, sellPriceRetail: 55000, sellPriceMitra: 50000, stock: 30, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catPart.id, name: 'Kampas Rem Depan Honda/Yamaha', barcode: '899200100002', buyPrice: 30000, sellPrice: 45000, sellPriceRetail: 45000, sellPriceMitra: 40000, stock: 20, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catPart.id, name: 'Busi Standar CPR9EA-9', barcode: '899200100003', buyPrice: 18000, sellPrice: 25000, sellPriceRetail: 25000, sellPriceMitra: 22000, stock: 25, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catJasa.id, name: 'Jasa Servis Ringan + Tune Up', barcode: '899200100004', buyPrice: 0, sellPrice: 40000, sellPriceRetail: 40000, sellPriceMitra: 35000, stock: 999, status: 'Aktif' }
          ]
        });
      } else if (businessType === 'LAUNDRY') {
        const catKiloan = await tx.category.create({
          data: { tenantId: tenant.id, name: 'Cuci Kiloan (Kg)', icon: '🧺', sortOrder: 1, printerTarget: 'NONE', stationTarget: 'NONE' }
        });
        const catSatuan = await tx.category.create({
          data: { tenantId: tenant.id, name: 'Cuci Satuan & Bedcover', icon: '👔', sortOrder: 2, printerTarget: 'NONE', stationTarget: 'NONE' }
        });

        await tx.product.createMany({
          data: [
            { tenantId: tenant.id, categoryId: catKiloan.id, name: 'Cuci Komplit Reguler (2 Hari)', barcode: '899300100001', buyPrice: 2000, sellPrice: 8000, stock: 999, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catKiloan.id, name: 'Cuci Kilat Express (1 Hari)', barcode: '899300100002', buyPrice: 3000, sellPrice: 14000, stock: 999, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catSatuan.id, name: 'Cuci Bedcover Besar', barcode: '899300100003', buyPrice: 5000, sellPrice: 35000, stock: 999, status: 'Aktif' }
          ]
        });
      } else if (businessType === 'RENTAL') {
        const catBodo = await tx.category.create({
          data: { tenantId: tenant.id, name: 'Baju Bodo Modern (Wanita)', icon: '👘', sortOrder: 1, printerTarget: 'NONE', stationTarget: 'NONE' }
        });
        const catJas = await tx.category.create({
          data: { tenantId: tenant.id, name: 'Jas Tutup & Passapu (Pria)', icon: '👑', sortOrder: 2, printerTarget: 'NONE', stationTarget: 'NONE' }
        });
        const catAksesoris = await tx.category.create({
          data: { tenantId: tenant.id, name: 'Aksesoris & Perhiasan Adat', icon: '📿', sortOrder: 3, printerTarget: 'NONE', stationTarget: 'NONE' }
        });
        const catRias = await tx.category.create({
          data: { tenantId: tenant.id, name: 'Paket Rias & Make Up Adat', icon: '💄', sortOrder: 4, printerTarget: 'NONE', stationTarget: 'NONE' }
        });

        await tx.product.createMany({
          data: [
            { tenantId: tenant.id, categoryId: catBodo.id, name: 'Baju Bodo Sutera Merah Cabe (M/L) [BBD-01]', barcode: '899400100001', buyPrice: 400000, sellPrice: 200000, stock: 1, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catBodo.id, name: 'Baju Bodo Modern Pastel Lilac Emas (All Size) [BBD-02]', barcode: '899400100002', buyPrice: 500000, sellPrice: 250000, stock: 1, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catBodo.id, name: 'Baju La\'bu Sutera Hijau Sage (XL) [BLB-01]', barcode: '899400100003', buyPrice: 550000, sellPrice: 275000, stock: 1, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catJas.id, name: 'Jas Tutup Sutera Bugis Hitam Emas (L) [JTP-01]', barcode: '899400100004', buyPrice: 450000, sellPrice: 200000, stock: 1, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catJas.id, name: 'Jas Tutup Bugis Merah Marun Pria (XL) [JTP-02]', barcode: '899400100005', buyPrice: 450000, sellPrice: 200000, stock: 1, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catAksesoris.id, name: 'Set Lengkap Bando Emas & Gelang Ponto Adat [AKS-01]', barcode: '899400100006', buyPrice: 150000, sellPrice: 50000, stock: 5, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catAksesoris.id, name: 'Sarung Sutera Corak Lagosi Tradisional [SRG-01]', barcode: '899400100007', buyPrice: 200000, sellPrice: 75000, stock: 3, status: 'Aktif' },
            { tenantId: tenant.id, categoryId: catRias.id, name: 'Paket Rias & Make Up Pengantin / Wisuda [JSA-01]', barcode: '899400100008', buyPrice: 0, sellPrice: 350000, stock: 999, status: 'Aktif' }
          ]
        });
      } else {
        // Default CAFE
        await tx.category.create({
          data: { tenantId: tenant.id, name: 'Makanan', printerTarget: 'KITCHEN', stationTarget: 'KITCHEN' }
        });
        await tx.category.create({
          data: { tenantId: tenant.id, name: 'Minuman', printerTarget: 'BAR', stationTarget: 'BAR' }
        });

        await tx.table.createMany({
          data: [
            { tenantId: tenant.id, outletId: primaryOutlet.id, tableNo: '01', name: 'Area Utama', capacity: 4, status: 'AVAILABLE', posX: 20, posY: 30 },
            { tenantId: tenant.id, outletId: primaryOutlet.id, tableNo: '02', name: 'Area Utama', capacity: 4, status: 'AVAILABLE', posX: 50, posY: 30 },
            { tenantId: tenant.id, outletId: primaryOutlet.id, tableNo: '03', name: 'Area VIP', capacity: 6, status: 'AVAILABLE', posX: 80, posY: 30 }
          ]
        });
      }

      return { tenant, primaryOutlet, user };
    });

    // Cabut token verifikasi OTP agar hanya bisa dipakai sekali
    if (verifiedTokenRaw) {
      await revokeToken(verifiedTokenRaw, 30 * 60).catch(() => {});
    }

    // 5. Generate Auth Login Response Langsung
    const authData = await generateAuthResponse(result.user.id, result.tenant.id);

    // Audit Log: Register Tenant
    await AuditLogger.log({
      tenantId: result.tenant.id,
      outletId: result.primaryOutlet.id,
      userId: result.user.id,
      userName: result.user.name,
      userRole: 'OWNER',
      action: 'REGISTER_TENANT',
      resource: 'AUTH',
      resourceId: result.tenant.id,
      description: `Pendaftaran mandiri tenant "${result.tenant.name}" (${cleanSlug}.codenusa.id) sukses.`,
      severity: 'INFO'
    }, req);

    return res.status(201).json({
      message: `🎉 Selamat! Akun bisnis '${result.tenant.name}' berhasil dibuat. Selamat datang di Codenusa SaaS POS!`,
      ...authData,
      credentials: {
        businessName: result.tenant.name,
        slug: cleanSlug,
        phone: cleanPhone,
        username: result.user.username,
        password: ownerPassword,
        pin,
        role: result.user.role,
        subdomainUrl: `https://${cleanSlug}.codenusa.id/pos`,
        posUrl: '/pos'
      }
    });
  } catch (error: any) {
    console.error('Register Tenant Error:', error);
    res.status(500).json({ error: error.message || 'Gagal melakukan registrasi tenant baru.' });
  }
});

// POST /api/auth/refresh - Perbarui Access Token menggunakan Refresh Token (dengan Token Rotation)
router.post(
  '/refresh',
  validateRequestBody({
    refreshToken: { required: true, type: 'string', minLength: 10, message: 'Refresh token wajib diisi.' }
  }),
  async (req: Request, res: Response) => {
    try {
      const { refreshToken } = req.body;
      const cleanRefresh = String(refreshToken).trim();

      if (await isTokenRevoked(cleanRefresh)) {
        return res.status(401).json({
          error: 'Refresh token sudah tidak berlaku (revoked). Silakan login kembali.',
          code: 'REFRESH_TOKEN_REVOKED'
        });
      }

      const decoded = jwt.verify(cleanRefresh, getJwtSecret()) as any;
      if (decoded?.tokenType !== 'REFRESH' || !decoded?.id) {
        return res.status(401).json({
          error: 'Token bukan bertipe Refresh Token.',
          code: 'INVALID_REFRESH_TOKEN'
        });
      }

      const user = await prisma.user.findUnique({ where: { id: Number(decoded.id) } });
      if (!user || user.status !== 'Aktif') {
        return res.status(401).json({ error: 'Akun tidak aktif atau tidak ditemukan.' });
      }

      // Rotasi token: cabut refresh token lama segera setelah dipakai
      await revokeToken(cleanRefresh, 7 * 24 * 60 * 60);

      const authData = await generateAuthResponse(user.id, decoded.tenantId);
      return res.status(200).json({
        message: 'Sesi diperbarui',
        ...authData
      });
    } catch (err) {
      return res.status(401).json({
        error: 'Refresh token tidak valid atau sudah kadaluarsa. Silakan login kembali.',
        code: 'EXPIRED_REFRESH_TOKEN'
      });
    }
  }
);

// POST /api/auth/logout - Hentikan sesi dan masukkan Access/Refresh Token ke blocklist pencabutan
router.post('/logout', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const authHeader = req.headers['authorization'];
    const accessToken = authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : (authHeader ? authHeader.split(' ')[1] : undefined);
    if (accessToken) {
      await revokeToken(accessToken, 24 * 60 * 60);
    }

    const { refreshToken } = req.body || {};
    if (refreshToken && typeof refreshToken === 'string') {
      await revokeToken(refreshToken.trim(), 7 * 24 * 60 * 60);
    }

    await AuditLogger.log({
      tenantId: req.user?.tenantId,
      outletId: req.user?.outletId,
      userId: req.user?.id,
      userName: req.user?.name,
      userRole: req.user?.role,
      action: 'LOGOUT',
      resource: 'AUTH',
      resourceId: String(req.user?.id || ''),
      description: `User ${req.user?.name || req.user?.username} melakukan logout (token dicabut).`,
      severity: 'INFO'
    }, req);

    return res.status(200).json({
      success: true,
      message: 'Logout berhasil dan sesi Anda telah dicabut dari server.'
    });
  } catch (error) {
    return res.status(500).json({ error: 'Gagal memproses logout.' });
  }
});

export default router;
