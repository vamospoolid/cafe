import { Router, Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import prisma from '../../db';
import { AuthRequest, requirePermission } from '../../middlewares/authMiddleware';
import { requireQuota } from '../../middlewares/quotaMiddleware';
import { AuditLogger } from '../../services/AuditLogger';
import { isBengkelSupervisor } from '../../utils/bengkelPricing';

const router = Router();

const RESERVED_USERNAMES = new Set(['admin', 'ahmad', 'superadmin', 'developer', 'root', 'system']);
const VALID_COMMISSION_TYPES = new Set(['PERCENT', 'FLAT', 'NONE']);
const VALID_CASH_POCKETS = new Set(['LACI_KASIR', 'BANK_ACCOUNT', 'KAS_OPERASIONAL']);

export interface BengkelConfig {
  enableCommission: boolean;
  defaultCommissionRate: number; // e.g. 0.20 (20%)
  requireMechanicOnService: boolean;
  commissionBase: 'SERVICE_ONLY' | 'SERVICE_AND_PARTS';
}

export async function getBengkelConfig(tenantId: string): Promise<BengkelConfig> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { notes: true }
  });

  const defaults: BengkelConfig = {
    enableCommission: true,
    defaultCommissionRate: 0.20,
    requireMechanicOnService: false,
    commissionBase: 'SERVICE_ONLY'
  };

  if (!tenant?.notes) return defaults;

  try {
    const parsed = JSON.parse(tenant.notes);
    const bc = parsed && typeof parsed === 'object' ? (parsed.bengkel || parsed.bengkelConfig) : null;
    if (bc && typeof bc === 'object') {
      return {
        enableCommission: bc.enableCommission !== undefined ? Boolean(bc.enableCommission) : defaults.enableCommission,
        defaultCommissionRate: typeof bc.defaultCommissionRate === 'number' && bc.defaultCommissionRate >= 0 && bc.defaultCommissionRate <= 1
          ? bc.defaultCommissionRate
          : defaults.defaultCommissionRate,
        requireMechanicOnService: Boolean(bc.requireMechanicOnService),
        commissionBase: bc.commissionBase === 'SERVICE_AND_PARTS' ? 'SERVICE_AND_PARTS' : 'SERVICE_ONLY'
      };
    }
  } catch {
    // Plain text notes — keep defaults
  }
  return defaults;
}

export async function saveBengkelConfig(tenantId: string, rawConfig: any): Promise<BengkelConfig> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { notes: true }
  });

  let existingJson: any = {};
  if (tenant?.notes) {
    try {
      const parsed = JSON.parse(tenant.notes);
      existingJson = parsed && typeof parsed === 'object' ? parsed : { rawNotes: tenant.notes };
    } catch {
      existingJson = { rawNotes: tenant.notes };
    }
  }

  const currentConfig = await getBengkelConfig(tenantId);
  // Strict field allowlist — prevent arbitrary JSON pollution in tenant.notes
  const updatedConfig: BengkelConfig = {
    enableCommission: rawConfig?.enableCommission !== undefined ? Boolean(rawConfig.enableCommission) : currentConfig.enableCommission,
    defaultCommissionRate: rawConfig?.defaultCommissionRate !== undefined
      ? Math.max(0, Math.min(1, Number(rawConfig.defaultCommissionRate) || 0))
      : currentConfig.defaultCommissionRate,
    requireMechanicOnService: rawConfig?.requireMechanicOnService !== undefined
      ? Boolean(rawConfig.requireMechanicOnService)
      : currentConfig.requireMechanicOnService,
    commissionBase: rawConfig?.commissionBase === 'SERVICE_AND_PARTS'
      ? 'SERVICE_AND_PARTS'
      : (rawConfig?.commissionBase === 'SERVICE_ONLY' ? 'SERVICE_ONLY' : currentConfig.commissionBase)
  };

  existingJson.bengkel = updatedConfig;

  await prisma.tenant.update({
    where: { id: tenantId },
    data: { notes: JSON.stringify(existingJson) }
  });

  return updatedConfig;
}

function validateCommissionInput(rawType: any, rawRate: any): { commissionType: string; commissionRate: number; error?: string } {
  const commissionType = String(rawType || 'PERCENT').trim().toUpperCase();
  if (!VALID_COMMISSION_TYPES.has(commissionType)) {
    return { commissionType: 'PERCENT', commissionRate: 0, error: 'Tipe komisi tidak valid (gunakan PERCENT, FLAT, atau NONE).' };
  }
  if (commissionType === 'NONE') {
    return { commissionType: 'NONE', commissionRate: 0 };
  }
  const rateNum = Number(rawRate);
  if (!Number.isFinite(rateNum) || rateNum < 0) {
    return { commissionType, commissionRate: 0, error: 'Nilai komisi tidak valid (tidak boleh negatif).' };
  }
  if (commissionType === 'PERCENT' && rateNum > 1) {
    return { commissionType, commissionRate: 0, error: 'Persentase komisi harus berada pada rentang 0 sampai 1 (contoh: 0.20 untuk 20%).' };
  }
  return { commissionType, commissionRate: rateNum };
}

// GET /api/bengkel/mechanics (List semua mekanik di tenant + status kehadiran hari ini)
router.get('/', requirePermission(['pos.view', 'employees.view', 'bengkel.spk.work']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const activeAttendances = await prisma.attendance.findMany({
      where: {
        tenantId,
        clockIn: { gte: todayStart },
        clockOut: null
      },
      select: { userId: true, clockIn: true }
    });
    const presentUserMap = new Map<number, Date>();
    for (const a of activeAttendances) {
      presentUserMap.set(a.userId, a.clockIn);
    }

    const memberships = await prisma.tenantMembership.findMany({
      where: {
        tenantId,
        status: 'ACTIVE'
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            username: true,
            role: true,
            status: true,
            mechanicProfiles: {
              where: { tenantId }
            }
          }
        },
        role: true
      }
    });

    const directUsers = await prisma.user.findMany({
      where: {
        tenantId,
        status: 'Aktif'
      },
      select: {
        id: true,
        name: true,
        username: true,
        role: true,
        mechanicProfiles: {
          where: { tenantId }
        }
      }
    });

    const mechanicMap = new Map<number, any>();

    for (const m of memberships) {
      const u = m.user;
      if (!u || u.status !== 'Aktif') continue;
      const profile = u.mechanicProfiles?.[0] || null;
      const roleName = m.role?.name || u.role;
      const isMechanic = profile !== null || roleName?.toLowerCase().includes('mekanik') || roleName?.toLowerCase().includes('mechanic');

      if (isMechanic) {
        mechanicMap.set(u.id, {
          id: u.id,
          name: u.name,
          username: u.username,
          role: roleName,
          commissionType: profile?.commissionType || 'PERCENT',
          commissionRate: profile ? Number(profile.commissionRate) : 0.20,
          pendingCommission: profile?.pendingCommission || 0,
          paidCommission: profile?.paidCommission || 0,
          profileId: profile?.id || null,
          isPresentToday: presentUserMap.has(u.id),
          clockInAt: presentUserMap.get(u.id) || null
        });
      }
    }

    for (const u of directUsers) {
      if (!mechanicMap.has(u.id)) {
        const profile = u.mechanicProfiles?.[0] || null;
        const roleName = u.role;
        const isMechanic = profile !== null || roleName?.toLowerCase().includes('mekanik') || roleName?.toLowerCase().includes('mechanic');

        if (isMechanic) {
          mechanicMap.set(u.id, {
            id: u.id,
            name: u.name,
            username: u.username,
            role: roleName,
            commissionType: profile?.commissionType || 'PERCENT',
            commissionRate: profile ? Number(profile.commissionRate) : 0.20,
            pendingCommission: profile?.pendingCommission || 0,
            paidCommission: profile?.paidCommission || 0,
            profileId: profile?.id || null,
            isPresentToday: presentUserMap.has(u.id),
            clockInAt: presentUserMap.get(u.id) || null
          });
        }
      }
    }

    let mechanics = Array.from(mechanicMap.values());

    if (req.query.presentOnly === 'true') {
      const presentOnly = mechanics.filter((m) => m.isPresentToday);
      if (presentOnly.length > 0) {
        mechanics = presentOnly;
      }
    }

    res.json(mechanics);
  } catch (error) {
    console.error('Error fetching mechanics:', error);
    res.status(500).json({ error: 'Gagal memuat data mekanik' });
  }
});

// POST /api/bengkel/mechanics/profile (Setup atau perbarui rate komisi mekanik — Owner/Manager only)
router.post('/profile', requirePermission('employees.manage'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    if (!isBengkelSupervisor(req.user)) {
      return res.status(403).json({ error: 'Hanya Owner/Manager yang dapat mengubah tarif komisi mekanik.', code: 'FORBIDDEN_SUPERVISOR_ONLY' });
    }

    const { userId, commissionType, commissionRate } = req.body;
    if (!userId) {
      return res.status(400).json({ error: 'User ID wajib diisi' });
    }

    const userIdNum = parseInt(String(userId), 10);
    if (isNaN(userIdNum)) {
      return res.status(400).json({ error: 'User ID tidak valid' });
    }

    const validated = validateCommissionInput(commissionType, commissionRate ?? 0.20);
    if (validated.error) {
      return res.status(400).json({ error: validated.error, code: 'INVALID_COMMISSION_RATE' });
    }

    // Verify user has ACTIVE membership in this tenant (prevents cross-tenant profile overwrite!)
    const membership = await prisma.tenantMembership.findFirst({
      where: { tenantId, userId: userIdNum, status: 'ACTIVE' }
    });
    if (!membership) {
      return res.status(404).json({ error: 'Pengguna tidak terdaftar aktif di bengkel ini', code: 'FOREIGN_MECHANIC_REJECTED' });
    }

    const profile = await prisma.mechanicProfile.upsert({
      where: { tenantId_userId: { tenantId, userId: userIdNum } },
      update: {
        commissionType: validated.commissionType,
        commissionRate: validated.commissionRate
      },
      create: {
        tenantId,
        userId: userIdNum,
        commissionType: validated.commissionType,
        commissionRate: validated.commissionRate,
        pendingCommission: 0,
        paidCommission: 0
      },
      include: {
        user: { select: { id: true, name: true, username: true } }
      }
    });

    AuditLogger.log({
      tenantId,
      action: 'MECHANIC_COMMISSION_UPDATED',
      resource: 'MECHANIC',
      resourceId: String(userIdNum),
      description: `Tarif komisi mekanik ${profile.user?.name || userIdNum} diubah menjadi ${validated.commissionType} (${validated.commissionRate})`,
      severity: 'INFO'
    }, req).catch(() => {});

    res.json(profile);
  } catch (error) {
    console.error('Error updating mechanic profile:', error);
    res.status(500).json({ error: 'Gagal memperbarui profil mekanik' });
  }
});

// GET /api/bengkel/mechanics/payouts (Riwayat pembayaran komisi)
router.get('/payouts', requirePermission(['employees.view', 'reports.view', 'cashflow.view']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    const { mechanicId, period, limit } = req.query;
    const takeLimit = Math.min(200, Math.max(1, parseInt(String(limit || '100'), 10) || 100));

    const where: any = { tenantId };
    if (mechanicId) where.mechanicId = String(mechanicId);
    if (period) where.period = String(period);

    const payouts = await prisma.commissionPayout.findMany({
      where,
      include: {
        mechanic: {
          include: {
            user: { select: { id: true, name: true, username: true } }
          }
        }
      },
      orderBy: { createdAt: 'desc' },
      take: takeLimit
    });

    res.json(payouts);
  } catch (error) {
    console.error('Error fetching commission payouts:', error);
    res.status(500).json({ error: 'Gagal memuat riwayat payout komisi' });
  }
});

// POST /api/bengkel/mechanics/payout (Bayar komisi mekanik — Atomic anti-TOCTOU & anti-overpay)
router.post('/payout', requirePermission('cashflow.manage'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    if (!isBengkelSupervisor(req.user)) {
      return res.status(403).json({ error: 'Hanya Owner/Manager yang dapat mencairkan komisi mekanik.', code: 'FORBIDDEN_SUPERVISOR_ONLY' });
    }
    const currentUserId = Number(req.user?.id);
    if (!currentUserId) return res.status(401).json({ error: 'Sesi pengguna tidak valid' });

    const { mechanicProfileId, amount, period, notes, cashPocket } = req.body;
    if (!mechanicProfileId || amount == null) {
      return res.status(400).json({ error: 'Mechanic Profile ID dan jumlah bayar wajib diisi' });
    }

    const payAmount = Math.round(Number(amount));
    if (!Number.isFinite(payAmount) || payAmount <= 0) {
      return res.status(400).json({ error: 'Nominal pembayaran komisi harus lebih besar dari 0', code: 'INVALID_AMOUNT' });
    }

    const resolvedPocket = cashPocket && VALID_CASH_POCKETS.has(String(cashPocket).toUpperCase())
      ? String(cashPocket).toUpperCase()
      : 'LACI_KASIR';
    const currentPeriod = period ? String(period) : new Date().toISOString().slice(0, 7);

    const result = await prisma.$transaction(async (tx) => {
      const profile = await tx.mechanicProfile.findFirst({
        where: { id: String(mechanicProfileId), tenantId },
        include: {
          user: { select: { id: true, name: true } }
        }
      });

      if (!profile) {
        throw Object.assign(new Error('Profil mekanik tidak ditemukan'), { statusCode: 404 });
      }

      // Atomic balance guard: prevents overpayment AND concurrent double-payout!
      const deducted = await tx.mechanicProfile.updateMany({
        where: {
          id: profile.id,
          tenantId,
          pendingCommission: { gte: payAmount }
        },
        data: {
          pendingCommission: { decrement: payAmount },
          paidCommission: { increment: payAmount }
        }
      });

      if (deducted.count === 0) {
        throw Object.assign(
          new Error(`Nominal pencairan (Rp ${payAmount.toLocaleString('id-ID')}) melebihi saldo komisi pending (Rp ${Math.round(profile.pendingCommission).toLocaleString('id-ID')})`),
          { statusCode: 400, code: 'INSUFFICIENT_PENDING_COMMISSION' }
        );
      }

      const payout = await tx.commissionPayout.create({
        data: {
          tenantId,
          mechanicId: profile.id,
          period: currentPeriod,
          amount: payAmount,
          paidById: currentUserId,
          notes: notes ? String(notes).trim() : null
        }
      });

      await tx.cashFlow.create({
        data: {
          tenantId,
          outletId: (req as any).outletId || null,
          type: 'Pengeluaran',
          category: 'KOMISI_MEKANIK',
          cashPocket: resolvedPocket,
          status: 'APPROVED',
          amount: payAmount,
          description: `Pembayaran komisi mekanik (${profile.user?.name || 'Mekanik'}) - Periode ${currentPeriod}${notes ? ` (${notes})` : ''}`,
          userId: currentUserId,
          date: new Date()
        }
      });

      const updatedProfile = await tx.mechanicProfile.findUnique({ where: { id: profile.id } });
      return { payout, updatedProfile: updatedProfile!, mechanicName: profile.user?.name || 'Mekanik' };
    });

    AuditLogger.log({
      tenantId,
      action: 'MECHANIC_COMMISSION_PAYOUT',
      resource: 'MECHANIC',
      resourceId: String(mechanicProfileId),
      description: `Pencairan komisi Rp ${payAmount} untuk ${result.mechanicName} (${resolvedPocket})`,
      severity: 'INFO'
    }, req).catch(() => {});

    res.json({
      success: true,
      message: 'Pembayaran komisi berhasil dicatat',
      payout: result.payout,
      remainingPendingCommission: result.updatedProfile.pendingCommission
    });
  } catch (error: any) {
    console.error('Error processing commission payout:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Gagal memproses pembayaran komisi', code: error.code });
  }
});

// GET /api/bengkel/mechanics/settings
router.get('/settings', requirePermission(['pos.view', 'settings.view', 'employees.view']), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia' });
    const config = await getBengkelConfig(tenantId);
    res.json(config);
  } catch (error) {
    console.error('Error fetching bengkel settings:', error);
    res.status(500).json({ error: 'Gagal memuat pengaturan bengkel' });
  }
});

// POST & PUT /api/bengkel/mechanics/settings (Owner/Manager only)
const handleSaveSettings = async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia' });
    if (!isBengkelSupervisor(req.user)) {
      return res.status(403).json({ error: 'Hanya Owner/Manager yang dapat mengubah pengaturan komisi bengkel.' });
    }
    const updated = await saveBengkelConfig(tenantId, req.body);
    res.json({ success: true, message: 'Pengaturan bengkel berhasil disimpan', config: updated });
  } catch (error) {
    console.error('Error updating bengkel settings:', error);
    res.status(500).json({ error: 'Gagal menyimpan pengaturan bengkel' });
  }
};
router.post('/settings', requirePermission('settings.manage'), handleSaveSettings);
router.put('/settings', requirePermission('settings.manage'), handleSaveSettings);

// POST /api/bengkel/mechanics/register (Tambah staf mekanik baru — RBAC + User Quota)
router.post('/register', requirePermission('employees.manage'), requireQuota('user'), async (req: AuthRequest, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) return res.status(400).json({ error: 'Tenant context tidak tersedia' });
    if (!isBengkelSupervisor(req.user)) {
      return res.status(403).json({ error: 'Hanya Owner/Manager yang dapat mendaftarkan staf mekanik.' });
    }

    const { name, username, password, pin, commissionRate, commissionType } = req.body;
    if (!name || !username) {
      return res.status(400).json({ error: 'Nama dan username mekanik wajib diisi' });
    }

    const cleanUsername = String(username).trim().toLowerCase();
    if (RESERVED_USERNAMES.has(cleanUsername)) {
      return res.status(400).json({ error: `Username "${cleanUsername}" tidak diizinkan (reserved).`, code: 'RESERVED_USERNAME' });
    }
    if (password && String(password).length < 6) {
      return res.status(400).json({ error: 'Password minimal 6 karakter.' });
    }

    const existing = await prisma.user.findFirst({
      where: {
        username: cleanUsername,
        OR: [
          { tenantId },
          { memberships: { some: { tenantId } } }
        ]
      }
    });
    if (existing) {
      return res.status(400).json({ error: `Username "${cleanUsername}" sudah digunakan oleh staf lain.` });
    }

    // Cari role MEKANIK (system atau milik tenant; jika belum ada buat sebagai custom role milik tenant — bukan isSystem global!)
    let mekanikRole = await prisma.role.findFirst({
      where: {
        OR: [
          { name: 'MEKANIK', tenantId },
          { name: 'MEKANIK', isSystem: true, tenantId: null },
          { id: 'role-system-mekanik', isSystem: true }
        ]
      }
    });
    if (!mekanikRole) {
      mekanikRole = await prisma.role.create({
        data: {
          tenantId,
          name: 'MEKANIK',
          description: 'Mekanik / Teknisi Servis',
          isSystem: false
        }
      });
    }

    const generatedPassword = password ? String(password) : crypto.randomBytes(8).toString('hex');
    const passwordHash = await bcrypt.hash(generatedPassword, 10);
    const staffPin = pin && /^\d{4,6}$/.test(String(pin))
      ? String(pin)
      : String(crypto.randomInt(100000, 1000000));

    const bConfig = await getBengkelConfig(tenantId);
    const resolvedType = commissionType
      ? String(commissionType).trim().toUpperCase()
      : (bConfig.enableCommission ? 'PERCENT' : 'NONE');
    let rawRate = commissionRate != null ? Number(commissionRate) : bConfig.defaultCommissionRate;
    if (resolvedType === 'PERCENT' && rawRate > 1 && rawRate <= 100) {
      rawRate = rawRate / 100;
    }
    const validated = validateCommissionInput(resolvedType, rawRate);
    if (validated.error) {
      return res.status(400).json({ error: validated.error, code: 'INVALID_COMMISSION_RATE' });
    }

    const result = await prisma.$transaction(async (tx) => {
      const newUser = await tx.user.create({
        data: {
          name: String(name).trim(),
          username: cleanUsername,
          passwordHash,
          pin: staffPin,
          role: 'MEKANIK',
          tenantId,
          employmentType: 'FULL_TIME',
          permissions: JSON.stringify(['pos.view', 'products.view', 'bengkel.spk.work', 'attendance.clock']),
          status: 'Aktif'
        }
      });

      await tx.tenantMembership.create({
        data: {
          userId: newUser.id,
          tenantId,
          roleId: mekanikRole!.id,
          pin: staffPin,
          employmentType: 'FULL_TIME',
          status: 'ACTIVE'
        }
      });

      const profile = await tx.mechanicProfile.create({
        data: {
          tenantId,
          userId: newUser.id,
          commissionType: validated.commissionType,
          commissionRate: validated.commissionRate,
          pendingCommission: 0,
          paidCommission: 0
        }
      });

      return { user: newUser, profile };
    });

    AuditLogger.log({
      tenantId,
      action: 'MECHANIC_REGISTERED',
      resource: 'USER',
      resourceId: String(result.user.id),
      description: `Mekanik baru terdaftar: ${result.user.name} (${result.user.username})`,
      severity: 'INFO'
    }, req).catch(() => {});

    res.status(201).json({
      success: true,
      message: `Mekanik ${result.user.name} berhasil didaftarkan`,
      generatedCredentials: {
        ...(!password ? { password: generatedPassword } : {}),
        ...(!(pin && /^\d{4,6}$/.test(String(pin))) ? { pin: staffPin } : {})
      },
      mechanic: {
        id: result.user.id,
        name: result.user.name,
        username: result.user.username,
        role: 'MEKANIK',
        hasPin: true,
        commissionType: result.profile.commissionType,
        commissionRate: result.profile.commissionRate,
        pendingCommission: 0,
        paidCommission: 0,
        profileId: result.profile.id
      }
    });
  } catch (error) {
    console.error('Error registering mechanic:', error);
    res.status(500).json({ error: 'Gagal mendaftarkan mekanik baru' });
  }
});

export default router;
