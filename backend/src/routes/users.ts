import prisma from '../db';
import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import * as bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { authenticateToken, requirePermission, AuthRequest } from '../middlewares/authMiddleware';
import { requireQuota } from '../middlewares/quotaMiddleware';
import { quotaService } from '../services/QuotaService';
import { AuditLogger } from '../services/AuditLogger';
import { getJwtSecret } from '../utils/jwtSecret';
import { getEphemeralJson, setEphemeralJson } from '../lib/ephemeralStore';

const router = Router();
const STAFF_INVITE_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60; // Link undangan berlaku 7 hari
const STAFF_INVITE_OTP_TTL_SECONDS = 24 * 60 * 60; // Kode OTP 6-digit berlaku maks 24 jam

const RESERVED_USERNAMES = new Set(['admin', 'ahmad', 'superadmin', 'developer', 'root', 'system']);
const ALLOWED_TENANT_ROLES = new Set([
  'OWNER', 'ADMIN', 'MANAGER', 'MANAJER',
  'CASHIER', 'KASIR', 'BARISTA',
  'KITCHEN', 'DAPUR', 'WAITER', 'PELAYAN',
  'WAREHOUSE', 'GUDANG', 'HR', 'MEKANIK', 'STAFF'
]);
const OWNER_ONLY_ASSIGNABLE_ROLES = new Set(['OWNER', 'ADMIN']);

function normalizeTenantRole(rawRole?: string): string {
  const upper = String(rawRole || 'CASHIER').trim().toUpperCase();
  if (upper === 'KASIR') return 'CASHIER';
  if (upper === 'DAPUR') return 'KITCHEN';
  if (upper === 'PELAYAN') return 'WAITER';
  if (upper === 'GUDANG') return 'WAREHOUSE';
  if (upper === 'MANAJER') return 'MANAGER';
  return upper;
}

interface StaffInviteRecord {
  jti: string;
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  name: string;
  phone?: string;
  email?: string;
  role: string;
  employmentType: string;
  otp: string;
  inviteToken: string;
  expiresAt: number;
  otpExpiresAt: number;
  used: boolean;
}

// GET /api/users/roles-permissions - Daftar role dan permission yang tersedia
router.get('/roles-permissions', authenticateToken, requirePermission('employees.view'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }

    const [tenant, rawRoles, permissions] = await Promise.all([
      prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { businessType: true }
      }),
      prisma.role.findMany({
        where: {
          OR: [
            { isSystem: true, tenantId: null },
            { tenantId }
          ]
        },
        include: {
          permissions: {
            include: {
              permission: true
            }
          }
        },
        orderBy: { name: 'asc' }
      }),
      prisma.permission.findMany({
        orderBy: [{ module: 'asc' }, { name: 'asc' }]
      })
    ]);

    const businessType = tenant?.businessType || 'CAFE';

    // Pastikan role MEKANIK tersedia di database jika profil bisnis adalah BENGKEL
    if (businessType === 'BENGKEL') {
      const hasMekanik = rawRoles.some(r => r.name.toUpperCase() === 'MEKANIK');
      if (!hasMekanik) {
        try {
          const seededMekanik = await prisma.role.upsert({
            where: { id: 'role-system-mekanik' },
            update: {
              name: 'MEKANIK',
              description: 'Mekanik / Teknisi Servis',
              isSystem: true
            },
            create: {
              id: 'role-system-mekanik',
              name: 'MEKANIK',
              description: 'Mekanik / Teknisi Servis',
              isSystem: true
            },
            include: {
              permissions: {
                include: { permission: true }
              }
            }
          });
          rawRoles.push(seededMekanik);
        } catch (e) {
          console.error('Failed to auto-upsert role MEKANIK:', e);
        }
      }
    }

    // Filter role sesuai profil vertikal bisnis & jangan pernah tampilkan SUPERADMIN untuk tenant
    const filteredRoles = rawRoles.filter(r => {
      const roleName = r.name.toUpperCase();
      if (roleName === 'SUPERADMIN') return false;
      if (businessType === 'BENGKEL') {
        // Bengkel tidak memiliki dapur / barista / waiter
        return roleName !== 'KITCHEN' && roleName !== 'WAITER';
      }
      if (businessType === 'RETAIL') {
        // Retail tidak memiliki dapur dan mekanik servis
        return roleName !== 'KITCHEN' && roleName !== 'WAITER' && roleName !== 'MEKANIK';
      }
      // Kafe / Resto tidak memiliki mekanik
      return roleName !== 'MEKANIK';
    });

    const formattedRoles = filteredRoles.map(r => {
      const roleName = r.name.toUpperCase();
      let customDesc = r.description;

      // Adaptasi deskripsi per vertikal
      if (businessType === 'BENGKEL') {
        if (roleName === 'OWNER') customDesc = 'Pemilik Bengkel';
        else if (roleName === 'ADMIN') customDesc = 'Admin Operasional Bengkel';
        else if (roleName === 'MANAGER') customDesc = 'Kepala Bengkel / Service Advisor';
        else if (roleName === 'CASHIER') customDesc = 'Kasir Front Desk Bengkel';
        else if (roleName === 'MEKANIK') customDesc = 'Mekanik / Teknisi Servis';
        else if (roleName === 'WAREHOUSE') customDesc = 'Kepala Gudang Sparepart / Partman';
        else if (roleName === 'HR') customDesc = 'Personalia Bengkel';
      } else if (businessType === 'RETAIL') {
        if (roleName === 'OWNER') customDesc = 'Pemilik Toko';
        else if (roleName === 'ADMIN') customDesc = 'Admin Toko';
        else if (roleName === 'MANAGER') customDesc = 'Manager Toko';
        else if (roleName === 'CASHIER') customDesc = 'Kasir Toko';
        else if (roleName === 'WAREHOUSE') customDesc = 'Staf Gudang & Logistik';
        else if (roleName === 'HR') customDesc = 'Personalia';
      }

      return {
        id: r.id,
        name: r.name,
        description: customDesc,
        isSystem: r.isSystem,
        permissions: r.permissions.map(p => p.permission.key)
      };
    });

    res.json({
      roles: formattedRoles,
      permissions
    });
  } catch (error) {
    console.error('Error fetching roles and permissions:', error);
    res.status(500).json({ error: 'Gagal mengambil data role dan izin' });
  }
});

// GET /api/users/me - Profil akun aktif saat ini
router.get('/me', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        username: true,
        role: true,
        employmentType: true,
        pin: true,
        status: true,
        permissions: true,
        createdAt: true,
        updatedAt: true
      }
    });

    if (!user) return res.status(404).json({ error: 'Pengguna tidak ditemukan' });

    res.json({
      ...user,
      tenantId: req.user?.tenantId,
      role: req.user?.role,
      permissions: req.user?.permissions
    });
  } catch (error) {
    console.error('Get profile error:', error);
    res.status(500).json({ error: 'Gagal mengambil profil akun' });
  }
});

// PUT /api/users/me/security - Update password / PIN akun sendiri
router.put('/me/security', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const { oldPin, newPin, oldPassword, newPassword } = req.body || {};

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return res.status(404).json({ error: 'Pengguna tidak ditemukan' });

    const currentMembership = req.user?.tenantId
      ? await prisma.tenantMembership.findUnique({
        where: { userId_tenantId: { userId, tenantId: req.user.tenantId } }
      })
      : null;
    const currentEffectivePin = currentMembership?.pin || user.pin;

    const updateData: any = {};

    // Update PIN — wajib verifikasi oldPin ATAU oldPassword (bcrypt)
    if (newPin !== undefined && newPin !== null && String(newPin).trim() !== '') {
      const cleanNewPin = String(newPin).trim();
      if (!/^\d{4,8}$/.test(cleanNewPin)) {
        return res.status(400).json({ error: 'PIN harus terdiri dari 4-8 digit angka.' });
      }
      let verified = false;
      if (oldPin !== undefined && String(oldPin).trim() !== '' && currentEffectivePin) {
        verified = String(oldPin).trim() === String(currentEffectivePin);
      }
      if (!verified && oldPassword !== undefined && String(oldPassword).length > 0) {
        verified = await bcrypt.compare(String(oldPassword), user.passwordHash);
      }
      if (!verified) {
        return res.status(400).json({ error: 'PIN lama atau password lama yang valid wajib disertakan untuk mengubah PIN.' });
      }
      updateData.pin = cleanNewPin;
    }

    // Update Password — wajib verifikasi oldPassword melalui bcrypt.compare (bukan PIN)
    if (newPassword !== undefined && newPassword !== null && String(newPassword) !== '') {
      const cleanNewPassword = String(newPassword);
      if (cleanNewPassword.length < 6) {
        return res.status(400).json({ error: 'Password baru minimal 6 karakter.' });
      }
      if (!oldPassword || typeof oldPassword !== 'string') {
        return res.status(400).json({ error: 'Password lama wajib diisi untuk mengubah password.' });
      }
      const isMatch = await bcrypt.compare(oldPassword, user.passwordHash);
      if (!isMatch) {
        return res.status(400).json({ error: 'Password lama tidak cocok.' });
      }
      updateData.passwordHash = await bcrypt.hash(cleanNewPassword, 10);
    }

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({ error: 'Tidak ada data keamanan yang diubah.' });
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data: updateData,
      select: { id: true, name: true, username: true, role: true, employmentType: true }
    });

    // Update PIN juga di TenantMembership
    if (updateData.pin && req.user?.tenantId) {
      await prisma.tenantMembership.updateMany({
        where: { userId, tenantId: req.user.tenantId },
        data: { pin: updateData.pin }
      });
    }

    res.json({
      message: 'Keamanan akun berhasil diperbarui',
      user: { ...updated, hasPin: Boolean(updateData.pin || currentEffectivePin) }
    });
  } catch (error) {
    console.error('Update security error:', error);
    res.status(500).json({ error: 'Gagal memperbarui keamanan akun' });
  }
});

// PUT /api/users/me/profile - Update nama profil sendiri
router.put('/me/profile', authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const { name } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Nama tidak boleh kosong' });
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data: { name: name.trim() },
      select: { id: true, name: true, username: true, role: true, employmentType: true, pin: true }
    });

    res.json({ message: 'Profil berhasil diperbarui', user: updated });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({ error: 'Gagal memperbarui profil' });
  }
});

// GET /api/users - Daftar seluruh staf dalam tenant aktif
router.get('/', authenticateToken, requirePermission('employees.view'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }

    // Cari user yang tergabung dalam membership tenant aktif
    const memberships = await prisma.tenantMembership.findMany({
      where: { tenantId },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            username: true,
            role: true,
            employmentType: true,
            pin: true,
            status: true,
            createdAt: true,
            mechanicProfiles: {
              where: { tenantId }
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
      },
      orderBy: { user: { name: 'asc' } }
    });

    const mappedUsers = memberships.map(m => {
      const permissionKeys = m.role?.permissions.map(p => p.permission.key) || [];
      const userMechProfile = m.user.mechanicProfiles?.[0] || null;

      // Deteksi role secara akurat
      let resolvedRole = m.role?.name;
      if (!resolvedRole || resolvedRole === 'CASHIER') {
        if (userMechProfile) {
          resolvedRole = 'MEKANIK';
        } else if (m.user.role) {
          const legacyUpper = m.user.role.toUpperCase();
          if (legacyUpper === 'ADMIN') resolvedRole = 'ADMIN';
          else if (legacyUpper === 'OWNER') resolvedRole = 'OWNER';
          else if (legacyUpper === 'KASIR' || legacyUpper === 'CASHIER') resolvedRole = 'CASHIER';
          else if (legacyUpper === 'STAFF') resolvedRole = userMechProfile ? 'MEKANIK' : 'STAFF';
          else resolvedRole = legacyUpper;
        }
      } else if (resolvedRole === 'STAFF' && userMechProfile) {
        resolvedRole = 'MEKANIK';
      }
      if (!resolvedRole) resolvedRole = 'CASHIER';

      return {
        id: m.user.id,
        name: m.user.name,
        username: m.user.username,
        role: resolvedRole,
        roleId: m.roleId,
        employmentType: m.employmentType || m.user.employmentType || 'FULL_TIME',
        hasPin: Boolean(m.pin || m.user.pin),
        status: m.status === 'ACTIVE' ? 'Aktif' : 'Nonaktif',
        permissionKeys,
        permissions: {
          canVoid: permissionKeys.includes('pos.void') || resolvedRole === 'OWNER' || resolvedRole === 'ADMIN',
          canDiscount: permissionKeys.includes('pos.discount') || resolvedRole === 'OWNER' || resolvedRole === 'ADMIN',
          canEditMenu: permissionKeys.includes('products.manage') || resolvedRole === 'OWNER' || resolvedRole === 'ADMIN',
          canViewReports: permissionKeys.includes('reports.view') || resolvedRole === 'OWNER' || resolvedRole === 'ADMIN',
          canManageStaff: permissionKeys.includes('employees.manage') || resolvedRole === 'OWNER' || resolvedRole === 'ADMIN'
        },
        createdAt: m.user.createdAt
      };
    });

    res.json(mappedUsers);
  } catch (error) {
    console.error('Get employees error:', error);
    res.status(500).json({ error: 'Gagal mengambil data karyawan' });
  }
});

// POST /api/users - Tambah staf baru ke dalam tenant
router.post('/', authenticateToken, requirePermission('employees.manage'), requireQuota('user'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }
    const { name, username, password, pin, role, roleId, employmentType, permissions, status } = req.body;

    if (!name || !username) {
      return res.status(400).json({ error: 'Nama dan username wajib diisi' });
    }

    const cleanUsername = String(username).trim().toLowerCase();
    if (RESERVED_USERNAMES.has(cleanUsername)) {
      return res.status(400).json({ error: `Username "${cleanUsername}" dicadangkan oleh sistem.`, code: 'RESERVED_USERNAME' });
    }

    if (!password || String(password).length < 6) {
      return res.status(400).json({ error: 'Password staf wajib diisi minimal 6 karakter.' });
    }

    if (pin !== undefined && pin !== null && String(pin).trim() !== '' && !/^\d{4,8}$/.test(String(pin).trim())) {
      return res.status(400).json({ error: 'PIN harus terdiri dari 4-8 digit angka.' });
    }

    const requesterRoleUpper = (req.user?.role || '').toUpperCase();
    const isRequesterOwner = requesterRoleUpper === 'OWNER' || Boolean(req.user?.isPlatformAdmin);

    const normalizedRequestedRole = normalizeTenantRole(role || 'CASHIER');
    if (normalizedRequestedRole === 'SUPERADMIN' || !ALLOWED_TENANT_ROLES.has(normalizedRequestedRole)) {
      return res.status(403).json({ error: `Role "${role}" tidak diizinkan untuk akun staf tenant.`, code: 'FORBIDDEN_ROLE' });
    }
    if (OWNER_ONLY_ASSIGNABLE_ROLES.has(normalizedRequestedRole) && !isRequesterOwner) {
      return res.status(403).json({ error: 'Hanya OWNER yang dapat membuat akun dengan role OWNER atau ADMIN.', code: 'FORBIDDEN_ROLE_ASSIGNMENT' });
    }

    // Validasi keunikan username di dalam tenant aktif
    const existingInTenant = await prisma.user.findFirst({
      where: {
        username: cleanUsername,
        OR: [
          { tenantId },
          { memberships: { some: { tenantId } } }
        ]
      }
    });

    if (existingInTenant) {
      return res.status(400).json({ error: `Karyawan dengan username "${cleanUsername}" sudah terdaftar di outlet Anda.` });
    }

    // USR-005: Validasi ketat Role ID (harus milik tenant aktif atau role sistem non-SUPERADMIN)
    let targetRoleId: string | undefined;
    let resolvedRoleName = normalizedRequestedRole;
    if (roleId) {
      const roleObj = await prisma.role.findFirst({
        where: {
          id: String(roleId),
          OR: [{ tenantId }, { isSystem: true, tenantId: null }]
        }
      });
      if (!roleObj) {
        return res.status(403).json({ error: 'Role ID tidak valid atau bukan milik outlet Anda.', code: 'INVALID_ROLE_ID' });
      }
      const roleObjUpper = roleObj.name.toUpperCase();
      if (roleObjUpper === 'SUPERADMIN' || !ALLOWED_TENANT_ROLES.has(roleObjUpper)) {
        return res.status(403).json({ error: 'Role yang dipilih tidak diizinkan.', code: 'FORBIDDEN_ROLE' });
      }
      if (OWNER_ONLY_ASSIGNABLE_ROLES.has(roleObjUpper) && !isRequesterOwner) {
        return res.status(403).json({ error: 'Hanya OWNER yang dapat menetapkan role OWNER atau ADMIN.', code: 'FORBIDDEN_ROLE_ASSIGNMENT' });
      }
      targetRoleId = roleObj.id;
      resolvedRoleName = roleObjUpper;
    } else {
      const matchedRole = await prisma.role.findFirst({
        where: {
          OR: [
            { name: normalizedRequestedRole },
            { id: `role-system-${normalizedRequestedRole.toLowerCase()}` }
          ],
          AND: [
            {
              OR: [
                { isSystem: true, tenantId: null },
                { tenantId }
              ]
            }
          ]
        }
      });
      targetRoleId = matchedRole?.id || 'role-system-cashier';
    }

    const passwordHash = await bcrypt.hash(String(password), 10);
    const staffPin = pin && String(pin).trim() ? String(pin).trim() : String(crypto.randomInt(100000, 1000000));

    // Buat user baru terikat pada tenant aktif
    const newUser = await prisma.user.create({
      data: {
        name: String(name).trim(),
        username: cleanUsername,
        passwordHash,
        pin: staffPin,
        role: resolvedRoleName,
        tenantId,
        employmentType: employmentType || 'FULL_TIME',
        permissions: JSON.stringify(permissions || {}),
        status: status || 'Aktif'
      }
    });

    // Buat membership untuk tenant aktif
    const membership = await prisma.tenantMembership.create({
      data: {
        userId: newUser.id,
        tenantId,
        roleId: targetRoleId,
        pin: staffPin,
        employmentType: employmentType || 'FULL_TIME',
        status: status === 'Nonaktif' ? 'SUSPENDED' : 'ACTIVE'
      },
      include: {
        role: true
      }
    });

    // Otomatis inisialisasi MechanicProfile jika role adalah MEKANIK
    const isMechanicRole = (role && role.toUpperCase().includes('MEKANIK')) ||
      (membership.role?.name && membership.role.name.toUpperCase().includes('MEKANIK'));
    if (isMechanicRole) {
      try {
        await prisma.mechanicProfile.upsert({
          where: { tenantId_userId: { tenantId, userId: newUser.id } },
          update: {},
          create: {
            tenantId,
            userId: newUser.id,
            commissionType: 'PERCENT',
            commissionRate: 0.20,
            pendingCommission: 0,
            paidCommission: 0
          }
        });
      } catch (e) {
        console.error('Failed to auto-create MechanicProfile for user:', e);
      }
    }

    // Audit Log: User Create
    await AuditLogger.log({
      tenantId,
      action: 'USER_CREATE',
      resource: 'USER',
      resourceId: String(newUser.id),
      description: `Menambahkan staf "${newUser.name}" (@${newUser.username}) dengan role ${membership.role?.name || role}.`,
      newValue: { name: newUser.name, username: newUser.username, role: membership.role?.name || role },
      severity: 'INFO'
    }, req);

    res.status(201).json({
      id: newUser.id,
      name: newUser.name,
      username: newUser.username,
      role: membership.role?.name || role,
      employmentType: membership.employmentType,
      status: membership.status === 'ACTIVE' ? 'Aktif' : 'Nonaktif'
    });
  } catch (error) {
    console.error('Create employee error:', error);
    res.status(500).json({ error: 'Gagal membuat akun karyawan' });
  }
});

// PUT /api/users/:id - Update data staf & role dalam tenant
router.put('/:id', authenticateToken, requirePermission('employees.manage'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }
    const { id } = req.params;
    const { name, username, password, pin, role, roleId, employmentType, permissions, status } = req.body;

    // USR-001: Strict tenant ownership check - pastikan user terdaftar di tenant requester
    const targetMembership = await prisma.tenantMembership.findUnique({
      where: {
        userId_tenantId: {
          userId: Number(id),
          tenantId
        }
      },
      include: { user: true, role: true }
    });

    if (!targetMembership && !req.user?.isPlatformAdmin) {
      return res.status(404).json({ error: 'Karyawan tidak ditemukan di outlet Anda.' });
    }

    const targetUser = targetMembership ? targetMembership.user : await prisma.user.findUnique({ where: { id: Number(id) } });
    if (!targetUser) return res.status(404).json({ error: 'User tidak ditemukan' });

    const requesterRoleUpper = (req.user?.role || '').toUpperCase();
    const isRequesterOwner = requesterRoleUpper === 'OWNER' || Boolean(req.user?.isPlatformAdmin);
    const targetCurrentRoleUpper = (targetMembership?.role?.name || targetUser.role || '').toUpperCase();

    // Cegah non-PlatformAdmin mengubah akun SUPERADMIN
    if ((targetCurrentRoleUpper === 'SUPERADMIN' || targetUser.isPlatformAdmin) && !req.user?.isPlatformAdmin) {
      return res.status(403).json({ error: 'Tidak memiliki izin untuk mengubah akun Platform Admin.' });
    }

    // Cegah non-OWNER menurunkan jabatan atau mengubah akun OWNER / ADMIN
    if ((targetCurrentRoleUpper === 'OWNER' || targetCurrentRoleUpper === 'ADMIN') && req.user?.id !== targetUser.id && !isRequesterOwner) {
      return res.status(403).json({ error: 'Tidak memiliki izin untuk mengubah data OWNER / Admin utama.' });
    }

    // Validasi role / roleId baru (anti-eskalasi privilege & self-elevation)
    let resolvedRoleName: string | undefined;
    let targetRoleId: string | undefined;

    if (role !== undefined && role !== null && String(role).trim() !== '') {
      const normalizedNewRole = normalizeTenantRole(String(role));
      if (normalizedNewRole === 'SUPERADMIN' || !ALLOWED_TENANT_ROLES.has(normalizedNewRole)) {
        return res.status(403).json({ error: `Role "${role}" tidak diizinkan.`, code: 'FORBIDDEN_ROLE' });
      }
      if (OWNER_ONLY_ASSIGNABLE_ROLES.has(normalizedNewRole) && !isRequesterOwner) {
        return res.status(403).json({ error: 'Hanya OWNER yang dapat menetapkan role OWNER atau ADMIN.', code: 'FORBIDDEN_ROLE_ASSIGNMENT' });
      }
      resolvedRoleName = normalizedNewRole;
    }

    if (roleId !== undefined && roleId !== null && String(roleId).trim() !== '') {
      const roleObj = await prisma.role.findFirst({
        where: {
          id: String(roleId),
          OR: [{ tenantId }, { isSystem: true, tenantId: null }]
        }
      });
      if (!roleObj) {
        return res.status(403).json({ error: 'Role ID tidak valid atau bukan milik outlet Anda.', code: 'INVALID_ROLE_ID' });
      }
      const roleObjUpper = roleObj.name.toUpperCase();
      if (roleObjUpper === 'SUPERADMIN' || !ALLOWED_TENANT_ROLES.has(roleObjUpper)) {
        return res.status(403).json({ error: 'Role yang dipilih tidak diizinkan.', code: 'FORBIDDEN_ROLE' });
      }
      if (OWNER_ONLY_ASSIGNABLE_ROLES.has(roleObjUpper) && !isRequesterOwner) {
        return res.status(403).json({ error: 'Hanya OWNER yang dapat menetapkan role OWNER atau ADMIN.', code: 'FORBIDDEN_ROLE_ASSIGNMENT' });
      }
      targetRoleId = roleObj.id;
      resolvedRoleName = roleObjUpper;
    } else if (resolvedRoleName) {
      const matchedRole = await prisma.role.findFirst({
        where: {
          OR: [
            { name: resolvedRoleName },
            { id: `role-system-${resolvedRoleName.toLowerCase()}` }
          ],
          AND: [
            {
              OR: [
                { isSystem: true, tenantId: null },
                { tenantId }
              ]
            }
          ]
        }
      });
      targetRoleId = matchedRole?.id;
    }

    // Cegah self-role elevation pada PUT /:id
    if (
      req.user?.id === targetUser.id &&
      !req.user?.isPlatformAdmin &&
      ((resolvedRoleName && resolvedRoleName !== targetCurrentRoleUpper) || (targetRoleId && targetRoleId !== targetMembership?.roleId))
    ) {
      return res.status(403).json({ error: 'Tidak diperbolehkan mengubah role akun Anda sendiri.', code: 'SELF_ROLE_CHANGE_FORBIDDEN' });
    }

    // Validasi kekuatan password & format PIN jika disertakan
    if (password !== undefined && password !== null && String(password) !== '' && String(password).length < 6) {
      return res.status(400).json({ error: 'Password minimal harus terdiri dari 6 karakter.' });
    }
    if (pin !== undefined && pin !== null && String(pin).trim() !== '' && !/^\d{4,8}$/.test(String(pin).trim())) {
      return res.status(400).json({ error: 'PIN harus terdiri dari 4-8 digit angka.' });
    }

    const totalMemberships = await prisma.tenantMembership.count({ where: { userId: targetUser.id } });
    const canMutateGlobalUser = totalMemberships <= 1 || Boolean(req.user?.isPlatformAdmin);

    const updateUserData: any = {};
    if (name && canMutateGlobalUser) updateUserData.name = String(name).trim();
    if (username && canMutateGlobalUser) {
      const cleanUsername = String(username).trim().toLowerCase();
      if (cleanUsername !== targetUser.username) {
        if (RESERVED_USERNAMES.has(cleanUsername)) {
          return res.status(400).json({ error: `Username "${cleanUsername}" dicadangkan oleh sistem.`, code: 'RESERVED_USERNAME' });
        }
        const existingUsername = await prisma.user.findFirst({
          where: {
            username: cleanUsername,
            id: { not: targetUser.id },
            OR: [
              { tenantId: req.user?.tenantId },
              { memberships: { some: { tenantId: req.user?.tenantId } } }
            ]
          }
        });
        if (existingUsername) {
          return res.status(400).json({ error: `Username "${cleanUsername}" sudah digunakan oleh staf lain di outlet Anda.` });
        }
        updateUserData.username = cleanUsername;
      }
    }

    if (password && canMutateGlobalUser) {
      updateUserData.passwordHash = await bcrypt.hash(String(password), 10);
    }
    if (pin && canMutateGlobalUser) {
      updateUserData.pin = String(pin).trim();
    }
    if (status && canMutateGlobalUser) {
      updateUserData.status = status;
    }
    if (resolvedRoleName && canMutateGlobalUser) {
      updateUserData.role = resolvedRoleName;
    }
    if (employmentType && canMutateGlobalUser) {
      updateUserData.employmentType = employmentType;
    }

    const updatedUser = Object.keys(updateUserData).length > 0
      ? await prisma.user.update({
        where: { id: Number(id) },
        data: updateUserData
      })
      : targetUser;

    const updateMembershipData: any = {};
    if (targetRoleId) updateMembershipData.roleId = targetRoleId;
    if (pin) updateMembershipData.pin = String(pin).trim();
    if (employmentType) updateMembershipData.employmentType = employmentType;
    if (status) updateMembershipData.status = status === 'Nonaktif' ? 'SUSPENDED' : 'ACTIVE';

    await prisma.tenantMembership.upsert({
      where: {
        userId_tenantId: {
          userId: Number(id),
          tenantId
        }
      },
      update: updateMembershipData,
      create: {
        userId: Number(id),
        tenantId,
        roleId: targetRoleId || 'role-system-cashier',
        pin: pin ? String(pin).trim() : targetUser.pin,
        employmentType: employmentType || 'FULL_TIME',
        status: status === 'Nonaktif' ? 'SUSPENDED' : 'ACTIVE'
      }
    });

    // Otomatis pastikan MechanicProfile jika user diubah ke role MEKANIK
    const isNowMechanic = (resolvedRoleName && resolvedRoleName.includes('MEKANIK')) ||
      (updatedUser.role && updatedUser.role.toUpperCase().includes('MEKANIK'));
    if (isNowMechanic) {
      try {
        await prisma.mechanicProfile.upsert({
          where: { tenantId_userId: { tenantId, userId: Number(id) } },
          update: {},
          create: {
            tenantId,
            userId: Number(id),
            commissionType: 'PERCENT',
            commissionRate: 0.20,
            pendingCommission: 0,
            paidCommission: 0
          }
        });
      } catch (e) {
        console.error('Failed to sync MechanicProfile on user update:', e);
      }
    }

    // Audit Log: User Update
    await AuditLogger.log({
      tenantId,
      action: 'USER_UPDATE',
      resource: 'USER',
      resourceId: String(id),
      description: `Mengubah data staf "${updatedUser.name}" (@${updatedUser.username}).`,
      oldValue: { name: targetUser.name, role: targetUser.role, status: targetUser.status },
      newValue: { name: updatedUser.name, role: role || updatedUser.role, status: updatedUser.status },
      severity: 'WARNING'
    }, req);

    res.json({
      id: updatedUser.id,
      name: updatedUser.name,
      username: updatedUser.username,
      role: role || updatedUser.role,
      employmentType: employmentType || updatedUser.employmentType
    });
  } catch (error) {
    console.error('Update employee error:', error);
    res.status(500).json({ error: 'Gagal mengubah data karyawan' });
  }
});

// DELETE /api/users/:id - Nonaktifkan staf dari tenant (Soft delete)
router.delete('/:id', authenticateToken, requirePermission('employees.manage'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }
    const { id } = req.params;

    // USR-003: Strict membership validation
    const targetMembership = await prisma.tenantMembership.findUnique({
      where: {
        userId_tenantId: {
          userId: Number(id),
          tenantId
        }
      },
      include: { user: true, role: true }
    });

    if (!targetMembership && !req.user?.isPlatformAdmin) {
      return res.status(404).json({ error: 'Karyawan tidak ditemukan di outlet Anda.' });
    }

    const targetUser = targetMembership?.user;
    if (!targetUser) return res.status(404).json({ error: 'User tidak ditemukan' });

    if (targetUser.id === req.user?.id) {
      return res.status(400).json({ error: 'Tidak dapat menonaktifkan akun sendiri.' });
    }

    const requesterRoleUpper = (req.user?.role || '').toUpperCase();
    const isRequesterOwner = requesterRoleUpper === 'OWNER' || Boolean(req.user?.isPlatformAdmin);
    const targetRoleUpper = (targetMembership?.role?.name || targetUser.role || '').toUpperCase();
    if ((targetRoleUpper === 'SUPERADMIN' || targetUser.isPlatformAdmin) && !req.user?.isPlatformAdmin) {
      return res.status(403).json({ error: 'Tidak memiliki izin untuk menonaktifkan Platform Admin.' });
    }
    if ((targetRoleUpper === 'OWNER' || targetRoleUpper === 'ADMIN') && !isRequesterOwner) {
      return res.status(403).json({ error: 'Hanya OWNER yang dapat menonaktifkan akun OWNER / ADMIN.' });
    }

    // Suspend membership di tenant ini
    await prisma.tenantMembership.updateMany({
      where: { userId: Number(id), tenantId },
      data: { status: 'SUSPENDED' }
    });

    // Audit Log: User Suspend
    await AuditLogger.log({
      tenantId,
      action: 'USER_SUSPEND',
      resource: 'USER',
      resourceId: String(id),
      description: `Menonaktifkan akses staf "${targetUser.name}" (@${targetUser.username}).`,
      oldValue: { status: 'ACTIVE' },
      newValue: { status: 'SUSPENDED' },
      severity: 'WARNING'
    }, req);

    res.json({ message: 'Status karyawan berhasil dinonaktifkan dari outlet ini.' });
  } catch (error) {
    console.error('Delete employee error:', error);
    res.status(500).json({ error: 'Gagal menonaktifkan akun karyawan' });
  }
});

// POST /api/users/invite - Buat undangan staf baru via Link & Kode OTP 6 digit
router.post('/invite', authenticateToken, requirePermission('employees.manage'), requireQuota('user'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }

    const { name, phone, email, role = 'CASHIER', employmentType = 'FULL_TIME' } = req.body;
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Nama calon staf wajib diisi.' });
    }

    const cleanRole = normalizeTenantRole(role || 'CASHIER');
    if (cleanRole === 'SUPERADMIN' || !ALLOWED_TENANT_ROLES.has(cleanRole)) {
      return res.status(403).json({ error: `Role "${role}" tidak diizinkan untuk undangan staf.`, code: 'FORBIDDEN_ROLE' });
    }
    const requesterRoleUpper = (req.user?.role || '').toUpperCase();
    const isRequesterOwner = requesterRoleUpper === 'OWNER' || Boolean(req.user?.isPlatformAdmin);
    if (OWNER_ONLY_ASSIGNABLE_ROLES.has(cleanRole) && !isRequesterOwner) {
      return res.status(403).json({ error: 'Hanya OWNER yang dapat mengundang staf dengan role OWNER atau ADMIN.', code: 'FORBIDDEN_ROLE_ASSIGNMENT' });
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, name: true, slug: true }
    });
    if (!tenant) {
      return res.status(404).json({ error: 'Data tenant tidak ditemukan.' });
    }

    const cleanName = String(name).trim();
    const cleanPhone = phone ? String(phone).replace(/[^0-9]/g, '') : undefined;
    const cleanEmail = email ? String(email).trim().toLowerCase() : undefined;
    const otp = String(crypto.randomInt(100000, 1000000));
    const jti = crypto.randomUUID();
    const now = Date.now();
    const expiresAt = now + STAFF_INVITE_TOKEN_TTL_SECONDS * 1000; // Link berlaku 7 hari
    const otpExpiresAt = now + STAFF_INVITE_OTP_TTL_SECONDS * 1000; // OTP berlaku maks 24 jam

    const inviteToken = jwt.sign(
      {
        jti,
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        tenantName: tenant.name,
        name: cleanName,
        phone: cleanPhone,
        email: cleanEmail,
        role: cleanRole,
        employmentType,
        purpose: 'STAFF_INVITE'
      },
      getJwtSecret(),
      { expiresIn: '7d' }
    );

    const record: StaffInviteRecord = {
      jti,
      tenantId: tenant.id,
      tenantSlug: tenant.slug,
      tenantName: tenant.name,
      name: cleanName,
      phone: cleanPhone,
      email: cleanEmail,
      role: cleanRole,
      employmentType: String(employmentType || 'FULL_TIME'),
      otp,
      inviteToken,
      expiresAt,
      otpExpiresAt,
      used: false
    };

    // Simpan HANYA pada kunci terikat tenant/jti (TIDAK pernah menyimpan kunci global tanpa tenantId)
    await Promise.all([
      setEphemeralJson(`users:invite:jti:${jti}`, record, STAFF_INVITE_TOKEN_TTL_SECONDS),
      setEphemeralJson(`users:invite:${tenant.id}:${otp}`, record, STAFF_INVITE_OTP_TTL_SECONDS),
      setEphemeralJson(`users:invite:slug:${tenant.slug}:${otp}`, record, STAFF_INVITE_OTP_TTL_SECONDS)
    ]);

    const inviteUrl = `/invite?token=${encodeURIComponent(inviteToken)}&tenant=${encodeURIComponent(tenant.slug)}`;

    // Kirim via WhatsApp jika nomor HP disertakan
    if (cleanPhone && cleanPhone.length >= 8) {
      try {
        const { whatsAppManager } = require('../services/WhatsAppManager');
        if (whatsAppManager && typeof whatsAppManager.sendMessage === 'function') {
          await whatsAppManager.sendMessage(
            tenant.id,
            cleanPhone,
            `*Undangan Staf ${tenant.name}*\n\nHalo *${cleanName}*, Anda diundang bergabung sebagai *${cleanRole}* di *${tenant.name}*.\n\nKode Kafe/Toko: *${tenant.slug}*\nKode OTP Aktivasi (berlaku 24 jam): *${otp}*\nLink Aktivasi: ${inviteUrl}`
          ).catch(() => { });
        }
      } catch (_) { }
    }

    await AuditLogger.log({
      tenantId: tenant.id,
      action: 'STAFF_INVITE_CREATED',
      resource: 'USER',
      description: `Membuat link/OTP undangan staf untuk "${cleanName}" sebagai ${cleanRole}.`,
      severity: 'INFO'
    }, req);

    return res.status(201).json({
      success: true,
      message: `Undangan staf untuk ${cleanName} (${cleanRole}) berhasil dibuat.`,
      tenantSlug: tenant.slug,
      inviteToken,
      inviteCode: otp,
      inviteUrl,
      expiresAt: new Date(expiresAt).toISOString(),
      otpExpiresAt: new Date(otpExpiresAt).toISOString()
    });
  } catch (error: any) {
    console.error('Staff invite error:', error);
    return res.status(500).json({ error: error.message || 'Gagal membuat undangan staf.' });
  }
});

// POST /api/users/accept-invite - Aktivasi akun staf dari Link Undangan atau Kode OTP (terikat tenant & sekali pakai)
router.post('/accept-invite', async (req: Request, res: Response) => {
  try {
    const { inviteToken, inviteCode, tenantId: rawTenantId, tenantSlug: rawTenantSlug, username, password, pin } = req.body || {};

    if (!username || !password) {
      return res.status(400).json({ error: 'Username dan password baru wajib diisi untuk mengaktifkan akun staf.' });
    }

    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password baru minimal harus terdiri dari 6 karakter.' });
    }

    const cleanUsername = String(username).trim().toLowerCase();
    if (!cleanUsername || cleanUsername.length < 3) {
      return res.status(400).json({ error: 'Username minimal 3 karakter.' });
    }
    if (RESERVED_USERNAMES.has(cleanUsername)) {
      return res.status(400).json({ error: `Username "${cleanUsername}" dicadangkan oleh sistem.`, code: 'RESERVED_USERNAME' });
    }

    if (pin !== undefined && pin !== null && String(pin).trim() !== '' && !/^\d{4,8}$/.test(String(pin).trim())) {
      return res.status(400).json({ error: 'PIN harus terdiri dari 4-8 digit angka.' });
    }

    let inviteRecord: StaffInviteRecord | null = null;

    if (inviteToken) {
      let decoded: any;
      try {
        decoded = jwt.verify(String(inviteToken).trim(), getJwtSecret()) as any;
      } catch {
        return res.status(400).json({ error: 'Token undangan tidak valid atau sudah kedaluwarsa.', code: 'EXPIRED_INVITE_TOKEN' });
      }
      if (decoded?.purpose !== 'STAFF_INVITE' || !decoded?.jti) {
        return res.status(400).json({ error: 'Token undangan tidak valid.', code: 'INVALID_INVITE_TOKEN' });
      }

      // Wajib ada di ephemeral store — tidak menerima stateless fallback setelah hangus/terpakai
      const stored = await getEphemeralJson<StaffInviteRecord>(`users:invite:jti:${String(decoded.jti)}`);
      if (!stored) {
        return res.status(400).json({ error: 'Link undangan tidak ditemukan atau telah kedaluwarsa.', code: 'INVITE_NOT_FOUND' });
      }
      if (stored.used) {
        return res.status(400).json({ error: 'Link undangan ini sudah pernah digunakan.', code: 'INVITE_ALREADY_USED' });
      }
      if (Date.now() > stored.expiresAt) {
        return res.status(400).json({ error: 'Link undangan sudah kedaluwarsa.', code: 'EXPIRED_INVITE_TOKEN' });
      }
      inviteRecord = stored;
    } else if (inviteCode) {
      const cleanOtp = String(inviteCode).trim();
      const cleanTenantId = rawTenantId ? String(rawTenantId).trim() : '';
      const cleanTenantSlug = rawTenantSlug ? String(rawTenantSlug).trim().toLowerCase() : '';

      if (!cleanTenantId && !cleanTenantSlug) {
        return res.status(400).json({
          error: 'Kode/Slug Kafe (tenantSlug) atau Tenant ID wajib disertakan saat menggunakan kode OTP undangan.',
          code: 'TENANT_SCOPE_REQUIRED'
        });
      }

      const lookupKey = cleanTenantId
        ? `users:invite:${cleanTenantId}:${cleanOtp}`
        : `users:invite:slug:${cleanTenantSlug}:${cleanOtp}`;
      const otpStored = await getEphemeralJson<StaffInviteRecord>(lookupKey);
      if (!otpStored) {
        return res.status(400).json({ error: 'Kode OTP undangan tidak valid atau sudah kedaluwarsa.', code: 'INVALID_INVITE_OTP' });
      }

      // Selalu cek status terbaru pada primary key jti untuk mencegah replay lintas link/OTP
      const primaryRecord = (await getEphemeralJson<StaffInviteRecord>(`users:invite:jti:${otpStored.jti}`)) || otpStored;
      if (primaryRecord.used) {
        return res.status(400).json({ error: 'Undangan ini sudah pernah digunakan.', code: 'INVITE_ALREADY_USED' });
      }
      if (Date.now() > (primaryRecord.otpExpiresAt || primaryRecord.expiresAt)) {
        return res.status(400).json({ error: 'Kode OTP undangan sudah kedaluwarsa (maks 24 jam).', code: 'EXPIRED_INVITE_OTP' });
      }
      inviteRecord = primaryRecord;
    } else {
      return res.status(400).json({ error: 'Token undangan atau Kode OTP wajib disertakan.' });
    }

    const targetTenantId = inviteRecord.tenantId;
    const roleUpper = normalizeTenantRole(inviteRecord.role || 'CASHIER');
    if (roleUpper === 'SUPERADMIN' || !ALLOWED_TENANT_ROLES.has(roleUpper)) {
      return res.status(403).json({ error: 'Role undangan tidak valid.', code: 'FORBIDDEN_ROLE' });
    }

    // Validasi kuota staf tenant sebelum aktivasi akun
    const quotaCheck = await quotaService.canCreateUser(targetTenantId);
    if (!quotaCheck.allowed) {
      return res.status(403).json({
        error: quotaCheck.message || 'Kuota pengguna paket langganan kafe ini sudah penuh.',
        code: 'QUOTA_EXCEEDED'
      });
    }

    // Pastikan username belum dipakai di tenant ini
    const existingInTenant = await prisma.user.findFirst({
      where: {
        username: cleanUsername,
        OR: [
          { tenantId: targetTenantId },
          { memberships: { some: { tenantId: targetTenantId } } }
        ]
      }
    });
    if (existingInTenant) {
      return res.status(400).json({ error: `Username "${cleanUsername}" sudah digunakan di toko ini. Silakan pilih username lain.` });
    }

    // Cari role sistem/tenant yang sudah ada (JANGAN PERNAH membuat global isSystem: true role)
    const matchedRole = await prisma.role.findFirst({
      where: {
        OR: [
          { name: roleUpper },
          { id: `role-system-${roleUpper.toLowerCase()}` }
        ],
        AND: [{ OR: [{ isSystem: true, tenantId: null }, { tenantId: targetTenantId }] }]
      }
    });
    const targetRoleId = matchedRole?.id || 'role-system-cashier';

    // Tandai undangan sudah terpakai secara konsisten di semua kunci sebelum membuat user
    const usedRecord: StaffInviteRecord = { ...inviteRecord, used: true };
    await Promise.all([
      setEphemeralJson(`users:invite:jti:${usedRecord.jti}`, usedRecord, STAFF_INVITE_TOKEN_TTL_SECONDS),
      setEphemeralJson(`users:invite:${usedRecord.tenantId}:${usedRecord.otp}`, usedRecord, STAFF_INVITE_OTP_TTL_SECONDS),
      setEphemeralJson(`users:invite:slug:${usedRecord.tenantSlug}:${usedRecord.otp}`, usedRecord, STAFF_INVITE_OTP_TTL_SECONDS)
    ]);

    const passwordHash = await bcrypt.hash(String(password), 10);
    const staffPin = pin && String(pin).trim() ? String(pin).trim() : String(crypto.randomInt(100000, 1000000));

    const newUser = await prisma.user.create({
      data: {
        name: inviteRecord.name || cleanUsername,
        username: cleanUsername,
        passwordHash,
        pin: staffPin,
        role: roleUpper,
        tenantId: targetTenantId,
        employmentType: inviteRecord.employmentType || 'FULL_TIME',
        permissions: JSON.stringify({}),
        status: 'Aktif'
      }
    });

    await prisma.tenantMembership.create({
      data: {
        userId: newUser.id,
        tenantId: targetTenantId,
        roleId: targetRoleId,
        pin: staffPin,
        employmentType: inviteRecord.employmentType || 'FULL_TIME',
        status: 'ACTIVE'
      }
    });

    await AuditLogger.log({
      tenantId: targetTenantId,
      userId: newUser.id,
      userName: newUser.name,
      userRole: roleUpper,
      action: 'STAFF_INVITE_ACCEPTED',
      resource: 'USER',
      resourceId: String(newUser.id),
      description: `Staf "${newUser.name}" (@${newUser.username}) mengaktifkan akun sebagai ${roleUpper}.`,
      severity: 'INFO'
    }, req);

    return res.status(201).json({
      success: true,
      message: `Selamat bergabung, ${newUser.name}! Akun staf (${roleUpper}) berhasil diaktifkan.`,
      user: {
        id: newUser.id,
        name: newUser.name,
        username: newUser.username,
        role: roleUpper,
        tenantId: targetTenantId
      }
    });
  } catch (error: any) {
    console.error('Accept invite error:', error);
    return res.status(500).json({ error: error.message || 'Gagal mengaktifkan undangan staf.' });
  }
});

export default router;
