import prisma from '../db';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { TenantContext } from '../utils/tenantContext';
import { StandaloneConfig } from '../utils/standaloneConfig';
import { getJwtSecret, isTokenRevoked } from '../utils/jwtSecret';

export interface AuthUser {
  id: number;
  username: string;
  name?: string;
  tenantId?: string;
  outletId?: string;
  role: string;
  roleId?: string;
  permissions: string[] | Record<string, boolean>;
  isPlatformAdmin?: boolean;
  isImpersonated?: boolean;
  impersonatorId?: number;
}

export interface AuthRequest extends Request {
  user?: AuthUser;
}

/**
 * Standar matriks izin (RBAC) bawaan berdasarkan nama Role (Owner, Manager, Cashier/Kasir, Barista/Kitchen/Dapur, Waiter).
 * Digunakan apabila role belum memiliki kustomisasi RolePermission di database.
 */
export function getDefaultPermissionsForRole(roleName?: string): string[] {
  const r = String(roleName || '').trim().toUpperCase();
  if (r === 'OWNER' || r === 'ADMIN' || r === 'SUPERADMIN') {
    return [
      'pos.view', 'pos.create', 'pos.discount', 'pos.void', 'pos.refund', 'pos.reprint', 'bengkel.spk.work',
      'tables.view', 'tables.manage', 'reservations.view', 'reservations.manage',
      'products.view', 'products.manage', 'categories.view', 'categories.manage',
      'cashflow.view', 'cashflow.manage', 'shifts.manage',
      'employees.view', 'employees.manage', 'attendance.view', 'attendance.clock', 'loans.view', 'loans.manage',
      'reports.view', 'reports.export', 'analytics.view', 'crm.view', 'crm.manage',
      'inventory.view', 'inventory.adjust', 'inventory.po', 'suppliers.manage',
      'warehouse.view', 'warehouse.inbound', 'warehouse.requisition', 'warehouse.sales',
      'settings.view', 'settings.manage', 'kds.view', 'kds.manage'
    ];
  }
  if (r === 'MANAGER' || r === 'MANAJER') {
    return [
      'pos.view', 'pos.create', 'pos.discount', 'pos.void', 'pos.refund', 'pos.reprint', 'bengkel.spk.work',
      'tables.view', 'tables.manage', 'reservations.view', 'reservations.manage',
      'products.view', 'products.manage', 'categories.view', 'categories.manage',
      'cashflow.view', 'cashflow.manage', 'shifts.manage',
      'employees.view', 'attendance.view', 'attendance.clock',
      'reports.view', 'reports.export', 'analytics.view', 'crm.view', 'crm.manage',
      'inventory.view', 'inventory.adjust', 'inventory.po', 'suppliers.manage',
      'settings.view', 'kds.view', 'kds.manage'
    ];
  }
  if (r === 'CASHIER' || r === 'KASIR') {
    return [
      'pos.view', 'pos.create', 'pos.reprint', 'bengkel.spk.work',
      'tables.view', 'tables.manage', 'reservations.view', 'reservations.manage',
      'products.view', 'categories.view',
      'cashflow.view', 'cashflow.manage', 'shifts.manage',
      'attendance.clock', 'crm.view', 'crm.manage', 'kds.view'
    ];
  }
  if (r === 'SERVICE_ADVISOR' || r === 'FRONT_DESK' || r === 'SA') {
    return [
      'pos.view', 'pos.create', 'pos.reprint', 'bengkel.spk.work',
      'products.view', 'categories.view',
      'crm.view', 'crm.manage', 'attendance.clock'
    ];
  }
  if (r === 'MEKANIK' || r === 'MECHANIC' || r === 'MONTIR') {
    return [
      'pos.view', 'products.view', 'bengkel.spk.work', 'attendance.clock'
    ];
  }
  if (r === 'GUDANG' || r === 'WAREHOUSE') {
    return [
      'products.view', 'products.manage', 'categories.view',
      'inventory.view', 'inventory.adjust', 'inventory.po', 'suppliers.manage',
      'warehouse.view', 'warehouse.inbound', 'warehouse.requisition', 'warehouse.sales',
      'attendance.clock'
    ];
  }
  if (r === 'BARISTA' || r === 'KITCHEN' || r === 'DAPUR') {
    return [
      'kds.view', 'kds.manage',
      'products.view', 'categories.view',
      'inventory.view',
      'attendance.clock'
    ];
  }
  if (r === 'WAITER' || r === 'PELAYAN') {
    return [
      'pos.view', 'pos.create',
      'tables.view', 'tables.manage', 'reservations.view',
      'products.view', 'categories.view',
      'kds.view', 'attendance.clock'
    ];
  }
  return ['pos.view', 'products.view', 'attendance.clock'];
}

export const authenticateToken = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : (authHeader ? authHeader.split(' ')[1] : undefined);

  if (!token) {
    return res.status(401).json({ error: 'Akses Ditolak: Token autentikasi tidak ditemukan.' });
  }

  if (await isTokenRevoked(token)) {
    return res.status(401).json({
      error: 'Sesi Anda telah dihentikan atau sudah logout. Silakan login kembali.',
      code: 'TOKEN_REVOKED'
    });
  }

  try {
    const verified = jwt.verify(token, getJwtSecret()) as any;
    if (verified.tokenType === 'REFRESH') {
      return res.status(401).json({
        error: 'Token tidak valid untuk akses API langsung (gunakan Access Token).',
        code: 'INVALID_TOKEN_TYPE'
      });
    }
    
    // Cek keberadaan user di database
    const userExists = await prisma.user.findUnique({
      where: { id: verified.id },
      include: {
        memberships: {
          include: {
            tenant: true,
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

    if (!userExists || userExists.status !== 'Aktif') {
      return res.status(401).json({ error: 'Sesi tidak valid: Akun tidak ditemukan atau telah dinonaktifkan.' });
    }

    // Resolusi Tenant Context
    let activeTenantId = verified.tenantId;
    let activeRole = verified.role;
    let activeRoleId = verified.roleId;
    let permissionsArray: string[] = [];

    // [SECURITY FIX] Prioritaskan x-tenant-id header HANYA jika user memiliki membership aktif di tenant tersebut (atau SuperAdmin).
    // Jika user non-SuperAdmin mengirim x-tenant-id / query.tenantId milik tenant lain yang bukan haknya, TOLAK dengan 403!
    const isSuper = Boolean(userExists.isPlatformAdmin || userExists.role === 'SUPERADMIN');
    const explicitHeaderTenant = (req.headers['x-tenant-id'] as string) || (req.query?.tenantId as string);
    if (explicitHeaderTenant) {
      if (isSuper) {
        const headerTenantCheck = await prisma.tenant.findUnique({ where: { id: explicitHeaderTenant } });
        if (headerTenantCheck) {
          activeTenantId = headerTenantCheck.id;
        }
      } else {
        const hasMembership =
          userExists.tenantId === explicitHeaderTenant ||
          userExists.memberships.some(m => m.tenantId === explicitHeaderTenant && m.status === 'ACTIVE');
        if (!hasMembership) {
          return res.status(403).json({
            error: 'Akses Lintas Tenant Ditolak: Anda tidak terdaftar pada tenant yang diminta.',
            code: 'CROSS_TENANT_ACCESS_DENIED'
          });
        }
        const headerTenantCheck = await prisma.tenant.findUnique({ where: { id: explicitHeaderTenant } });
        if (headerTenantCheck) {
          activeTenantId = headerTenantCheck.id;
        }
      }
    }

    // Blokir juga percobaan injeksi body.tenantId lintas tenant oleh user non-SuperAdmin
    if (!isSuper && req.body && typeof req.body === 'object' && req.body.tenantId) {
      const bodyTenant = String(req.body.tenantId);
      const hasBodyMembership =
        userExists.tenantId === bodyTenant ||
        userExists.memberships.some(m => m.tenantId === bodyTenant && m.status === 'ACTIVE');
      if (!hasBodyMembership) {
        return res.status(403).json({
          error: 'Akses Lintas Tenant Ditolak: Tidak diizinkan memanipulasi data tenant lain.',
          code: 'CROSS_TENANT_ACCESS_DENIED'
        });
      }
    }

    // Jika activeTenantId ada di token (dan belum di-override oleh header), pastikan masih eksis
    if (activeTenantId && activeTenantId !== explicitHeaderTenant) {
      const tenantCheck = await prisma.tenant.findUnique({ where: { id: activeTenantId } });
      if (!tenantCheck) {
        activeTenantId = undefined; // Auto-heal jika tenant telah dihapus
      }
    }

    // Jika token sudah membawa array permission keys
    if (Array.isArray(verified.permissions)) {
      permissionsArray = verified.permissions;
    }

    // Jika tenantId belum ada di token (legacy token tanpa tenantId)
    if (!activeTenantId) {
      if (userExists.tenantId) {
        activeTenantId = userExists.tenantId;
      } else if (userExists.memberships.length > 0) {
        const firstActive = userExists.memberships.find(m => m.status === 'ACTIVE') || userExists.memberships[0];
        activeTenantId = firstActive.tenantId;
      }
    }

    if (activeTenantId) {
      const currentMembership = userExists.memberships.find(m => m.tenantId === activeTenantId && m.status === 'ACTIVE');
      if (currentMembership && currentMembership.role) {
        activeRole = currentMembership.role.name;
        activeRoleId = currentMembership.role.id;
        permissionsArray = currentMembership.role.permissions.map(rp => rp.permission.key);
      }
      // [SECURITY FIX] Dihapus: auto-heal fallback yang berbahaya.
      // Sebelumnya kode ini men-override activeTenantId ke tenant random jika membership tidak cocok.
      // Ini menyebabkan cross-tenant data leak. Biarkan request gagal dengan MISSING_TENANT_CONTEXT
      // daripada silently redirect ke tenant yang salah.
    }

    // Platform SuperAdmin fallback ke firstTenant jika masih belum ada tenant (tidak ada header, tidak ada token tenant)
    if (!activeTenantId && (userExists.isPlatformAdmin || userExists.role === 'SUPERADMIN')) {
      const firstTenant = await prisma.tenant.findFirst({
        where: { status: 'ACTIVE' },
        orderBy: { createdAt: 'asc' }
      });
      if (firstTenant) activeTenantId = firstTenant.id;
    }

    // Standalone Mode fallback ke local standalone tenant
    if (!activeTenantId && StandaloneConfig.isStandalone()) {
      activeTenantId = StandaloneConfig.getTenantId();
    }

    // Fallback untuk legacy boolean object permissions jika belum terisi
    if (permissionsArray.length === 0 && verified.permissions && typeof verified.permissions === 'object') {
      if (verified.permissions.canVoid) permissionsArray.push('pos.void');
      if (verified.permissions.canDiscount) permissionsArray.push('pos.discount');
      if (verified.permissions.canEditMenu) permissionsArray.push('products.manage');
      if (verified.permissions.canViewReports) permissionsArray.push('reports.view');
      if (verified.permissions.canManageStaff) permissionsArray.push('employees.manage');
      if (verified.role === 'Admin') {
        permissionsArray.push('pos.view', 'pos.create', 'products.view', 'cashflow.view', 'cashflow.manage', 'settings.view', 'settings.manage', 'inventory.view');
      }
    }

    // Jika role belum memiliki RolePermission kustom, gunakan matriks RBAC default berdasarkan nama Role
    if (permissionsArray.length === 0) {
      permissionsArray = getDefaultPermissionsForRole(activeRole || userExists.role);
    }

    req.user = {
      id: userExists.id,
      username: userExists.username,
      name: userExists.name,
      tenantId: activeTenantId || undefined,
      outletId: verified.outletId || undefined,
      role: activeRole || userExists.role,
      roleId: activeRoleId,
      permissions: permissionsArray,
      isPlatformAdmin: userExists.isPlatformAdmin || false,
      isImpersonated: verified.isImpersonated === true,
      impersonatorId: verified.impersonatorId ? Number(verified.impersonatorId) : undefined
    };

    // Sinkronkan req.tenantId, header, dan AsyncLocalStorage TenantContext ke tenantId yang sudah diverifikasi
    (req as any).tenantId = activeTenantId || undefined;
    if (activeTenantId && !isSuper) {
      req.headers['x-tenant-id'] = activeTenantId;
      if (req.query && 'tenantId' in req.query) {
        (req.query as any).tenantId = activeTenantId;
      }
      if (req.body && typeof req.body === 'object' && 'tenantId' in req.body) {
        req.body.tenantId = activeTenantId;
      }
    }

    TenantContext.set({
      tenantId: activeTenantId || undefined,
      outletId: verified.outletId || undefined,
      userId: userExists.id,
      role: activeRole || userExists.role,
      permissions: permissionsArray,
      isPlatformAdmin: isSuper,
      isAuthenticated: true
    });

    // Jalankan pemeriksaan status tenant & masa aktif langganan (Read-Only guard saat expired)
    return await requireActiveTenant(req, res, next);
  } catch (err) {
    return res.status(401).json({ error: 'Token tidak valid atau sudah kadaluarsa.' });
  }
};

/**
 * Middleware untuk membatasi akses berdasarkan granular permission key.
 * Mengizinkan jika user memiliki permission, atau role adalah 'OWNER'/'Admin', atau user adalah platform admin.
 */
export const requirePermission = (requiredPermission: string | string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Akses Ditolak: Memerlukan login.' });
    }

    // Super Admin / Owner bypass
    if (req.user.isPlatformAdmin || req.user.role === 'SUPERADMIN' || req.user.role === 'OWNER' || req.user.role === 'Admin') {
      return next();
    }

    const userPerms = Array.isArray(req.user.permissions) ? req.user.permissions : [];
    const required = Array.isArray(requiredPermission) ? requiredPermission : [requiredPermission];

    const hasAccess = required.some(p => userPerms.includes(p));
    if (!hasAccess) {
      return res.status(403).json({
        error: `Akses Ditolak: Memerlukan izin '${Array.isArray(requiredPermission) ? requiredPermission.join(' atau ') : requiredPermission}'`
      });
    }

    next();
  };
};

/**
 * Middleware untuk membatasi akses ke role tertentu
 */
export const requireRole = (...allowedRoles: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Akses Ditolak: Memerlukan login.' });
    }

    if (req.user.isPlatformAdmin || req.user.role === 'OWNER') {
      return next();
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Akses Ditolak: Fitur ini hanya untuk role [${allowedRoles.join(', ')}].`
      });
    }

    next();
  };
};

// Middleware khusus Platform Developer / SuperAdmin
export const requirePlatformAdmin = (req: AuthRequest, res: Response, next: NextFunction) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Akses Ditolak: Memerlukan login.' });
  }

  // Celah Keamanan: Sesi impersonasi dilarang keras mengakses endpoint platform developer
  if (req.user.isImpersonated) {
    return res.status(403).json({
      error: 'Akses Ditolak: Sesi impersonasi tidak diizinkan mengakses Master Console.'
    });
  }

  const isSuper = Boolean(
    req.user.isPlatformAdmin === true ||
    req.user.role === 'SUPERADMIN'
  );
  if (!isSuper) {
    return res.status(403).json({
      error: 'Akses Ditolak: Hanya Platform Developer / SuperAdmin yang memiliki wewenang ke Master Console.'
    });
  }

  next();
};

// Legacy backwards compatibility alias
export const requireAdmin = requirePermission(['settings.manage', 'employees.manage']);

/**
 * Middleware — Blokir akses jika tenant berstatus SUSPENDED atau INACTIVE,
 * serta terapkan Mode Baca Saja (Read-Only) saat langganan/trial habis (EXPIRED/PAST_DUE/CANCELLED/TRIAL habis).
 * Platform Admin (isPlatformAdmin = true) selalu diizinkan bypass.
 * Fail-open saat DB error agar tidak memblokir shift aktif saat gangguan DB.
 */
export const requireActiveTenant = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  // Cegah eksekusi ganda jika sudah dicek pada request yang sama
  if ((req as any)._activeTenantChecked) return next();
  (req as any)._activeTenantChecked = true;

  // Platform Admin tidak terikat status tenant — bypass selalu
  if (req.user?.isPlatformAdmin) return next();

  // Ambil tenantId dari request context (diisi oleh tenantResolverMiddleware / authenticateToken / TenantContext)
  const tenantId = (req as any).tenantId || req.user?.tenantId || TenantContext.getTenantId();
  if (!tenantId) return next(); // Route publik / tanpa konteks tenant

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        name: true,
        status: true,
        trialEndsAt: true,
        subscriptions: {
          where: { status: 'ACTIVE' },
          select: { id: true, currentPeriodEnd: true },
          orderBy: { createdAt: 'desc' },
          take: 1
        }
      }
    });

    if (!tenant) {
      res.status(403).json({
        error: 'Tenant tidak ditemukan.',
        code: 'TENANT_NOT_FOUND'
      });
      return;
    }

    if (tenant.status === 'SUSPENDED') {
      res.status(403).json({
        error: 'Akun tenant Anda sedang ditangguhkan. Hubungi administrator platform untuk informasi lebih lanjut.',
        code: 'TENANT_SUSPENDED',
        tenantName: tenant.name
      });
      return;
    }

    if (tenant.status === 'INACTIVE') {
      res.status(403).json({
        error: 'Akun tenant tidak aktif.',
        code: 'TENANT_INACTIVE',
        tenantName: tenant.name
      });
      return;
    }

    // Cek apakah masa langganan / trial telah habis (Read-Only Mode — tidak kehilangan data)
    const now = Date.now();
    const activeSub = tenant.subscriptions?.[0];
    const hasValidPaidSub = Boolean(
      activeSub && (!activeSub.currentPeriodEnd || new Date(activeSub.currentPeriodEnd).getTime() >= now)
    );
    const isTrialExpired = Boolean(
      tenant.status === 'TRIAL' &&
      tenant.trialEndsAt &&
      new Date(tenant.trialEndsAt).getTime() < now &&
      !hasValidPaidSub
    );
    const isSubExpired = Boolean(
      tenant.status === 'EXPIRED' ||
      tenant.status === 'PAST_DUE' ||
      tenant.status === 'CANCELLED' ||
      isTrialExpired
    );

    if (isSubExpired) {
      (req as any).isTenantReadOnly = true;
      const method = (req.method || 'GET').toUpperCase();
      const isReadMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';

      // Izinkan endpoint billing, perpanjangan, autentikasi, dan ekspor data meskipun sedang Read-Only
      const fullPath = `${req.baseUrl || ''}${req.path || ''}`.toLowerCase();
      const isAllowedDuringReadOnly =
        isReadMethod ||
        fullPath.startsWith('/api/auth') ||
        fullPath.startsWith('/api/payments') ||
        fullPath.includes('/my-subscription') ||
        fullPath.includes('/export') ||
        fullPath.includes('/backup');

      if (!isAllowedDuringReadOnly) {
        res.status(402).json({
          error: 'Masa aktif langganan atau uji coba (Trial) Anda telah berakhir. Akun saat ini berada dalam Mode Baca Saja (Read-Only). Data Anda tetap aman — silakan perpanjang langganan untuk kembali mencatat transaksi atau mengubah data.',
          code: 'SUBSCRIPTION_EXPIRED_READ_ONLY',
          readOnly: true,
          tenantName: tenant.name
        });
        return;
      }
    }

    next();
  } catch (err: any) {
    // Fail-open: jika DB error, jangan blokir request agar shift kasir yang sedang berjalan tidak terganggu
    console.error('[requireActiveTenant] DB error saat cek status tenant:', err?.message || err);
    next();
  }
};
