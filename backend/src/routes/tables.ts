import prisma from '../db';
import { Router, Request, Response } from 'express';
import { authenticateToken, AuthRequest, requirePermission, requireRole } from '../middlewares/authMiddleware';
import { requireFeature } from '../middlewares/featureMiddleware';
import { io, emitToTenant } from '../index';
import { TenantContext } from '../utils/tenantContext';
import { cacheService } from '../services/CacheService';
import { normalizeTableStatus, migrateLegacyTableStatuses, isReservationWithinActiveWindow, resolveTableStatus } from '../utils/tableStatus';
import { getTodayDateStr, getLocalMinutesSinceMidnight } from '../utils/dateHelper';
import { signTableQrToken, verifyTableQrToken } from '../utils/publicTokens';

const PUBLIC_TABLE_TENANT_SELECT = {
  id: true,
  name: true,
  slug: true,
  status: true,
  businessType: true,
  logoUrl: true,
  settings: {
    select: {
      storeName: true,
      address: true,
      phone: true,
      logoUrl: true,
      primaryColor: true,
      accentColor: true,
      taxRate: true,
      serviceCharge: true,
      includeTax: true,
      enableDrinkCustomization: true,
      currency: true,
      qrisUrl: true
    }
  }
} as const;

const router = Router();

// Get table detail (Public - for Dine-In customers to verify table number)
router.get('/public/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const rawQrToken = (req.query.t as string) || (req.query.tableToken as string) || '';
    const verifiedToken = rawQrToken ? verifyTableQrToken(rawQrToken) : null;
    if (rawQrToken && !verifiedToken) {
      return res.status(401).json({ error: 'Token QR meja tidak valid.', code: 'INVALID_TABLE_TOKEN' });
    }

    let tenantId: string | undefined =
      verifiedToken?.tenantId ||
      (req.query.tenantId as string) ||
      (req.headers['x-tenant-id'] as string) ||
      undefined;
    const tenantSlug = (req.query.tenant as string) || (req.query.tenantSlug as string);

    if (!tenantId && tenantSlug) {
      const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug.trim().toLowerCase() } });
      if (tenant) tenantId = tenant.id;
    }

    if (!tenantId) {
      const { resolveTenantFromRequest } = require('../middlewares/tenantResolver');
      const resolved = await resolveTenantFromRequest(req);
      if (resolved) tenantId = resolved.id;
    }

    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context atau token QR meja wajib disertakan.', code: 'MISSING_TENANT_CONTEXT' });
    }

    const numId = Number(id);
    if (verifiedToken && !isNaN(numId) && verifiedToken.tableId !== numId) {
      return res.status(403).json({ error: 'Token QR tidak cocok dengan meja yang diminta.', code: 'TABLE_TOKEN_MISMATCH' });
    }

    let table: any = null;

    if (!isNaN(numId)) {
      table = await prisma.table.findFirst({
        where: { id: numId, tenantId, deletedAt: null },
        select: {
          id: true,
          tenantId: true,
          outletId: true,
          tableNo: true,
          name: true,
          capacity: true,
          status: true,
          tenant: { select: PUBLIC_TABLE_TENANT_SELECT }
        }
      });
    }

    const paramId = String(id);
    if (!table && !verifiedToken) {
      table = await prisma.table.findFirst({
        where: { tableNo: paramId, tenantId, deletedAt: null },
        select: {
          id: true,
          tenantId: true,
          outletId: true,
          tableNo: true,
          name: true,
          capacity: true,
          status: true,
          tenant: { select: PUBLIC_TABLE_TENANT_SELECT }
        }
      });
    }

    if (!table && !verifiedToken) {
      const allTables = await prisma.table.findMany({
        where: { tenantId, deletedAt: null },
        select: {
          id: true,
          tenantId: true,
          outletId: true,
          tableNo: true,
          name: true,
          capacity: true,
          status: true,
          tenant: { select: PUBLIC_TABLE_TENANT_SELECT }
        }
      });
      table = allTables.find(t => t.tableNo.toLowerCase() === paramId.toLowerCase()) || null;
    }

    if (!table) {
      return res.status(404).json({ error: 'Meja tidak ditemukan di restoran ini' });
    }

    if (table.tenant?.status === 'SUSPENDED' || table.tenant?.status === 'INACTIVE') {
      return res.status(403).json({ error: 'Layanan pemesanan mandiri restoran ini sedang tidak aktif.', code: 'TENANT_UNAVAILABLE' });
    }
    if (table.tenant?.businessType && table.tenant.businessType !== 'CAFE') {
      return res.status(403).json({ error: 'Layanan QR Dine-In hanya tersedia untuk kafe/restoran.', code: 'INVALID_VERTICAL' });
    }

    res.json({
      ...table,
      qrToken: signTableQrToken(tenantId, table.id)
    });
  } catch (error) {
    console.error('Error fetching public table:', error);
    res.status(500).json({ error: 'Failed to fetch table details' });
  }
});

// POST /api/tables/public/call-waiter - Customer calls waiter from table (wajib cocok tableId <-> tenantId)
router.post('/public/call-waiter', async (req: Request, res: Response) => {
  try {
    const { tableId, tableNo, tenantId: rawTenantId, tenantSlug: rawTenantSlug, tableToken } = req.body || {};
    const verifiedToken = tableToken ? verifyTableQrToken(String(tableToken)) : null;
    if (tableToken && !verifiedToken) {
      return res.status(401).json({ error: 'Token QR meja tidak valid.', code: 'INVALID_TABLE_TOKEN' });
    }

    let targetTenantId: string | undefined =
      verifiedToken?.tenantId ||
      (rawTenantId ? String(rawTenantId).trim() : undefined) ||
      (req.headers['x-tenant-id'] as string) ||
      undefined;

    if (!targetTenantId && rawTenantSlug) {
      const tenant = await prisma.tenant.findUnique({ where: { slug: String(rawTenantSlug).trim().toLowerCase() } });
      if (tenant) targetTenantId = tenant.id;
    }

    if (!targetTenantId) {
      const { resolveTenantFromRequest } = require('../middlewares/tenantResolver');
      const resolved = await resolveTenantFromRequest(req);
      if (resolved) targetTenantId = resolved.id;
    }

    if (!targetTenantId) {
      return res.status(400).json({ error: 'Tenant context atau token QR meja wajib disertakan.', code: 'MISSING_TENANT_CONTEXT' });
    }

    const numTableId = verifiedToken?.tableId ?? Number(tableId);
    if (isNaN(numTableId) || numTableId <= 0) {
      return res.status(400).json({ error: 'ID meja tidak valid.' });
    }

    if (verifiedToken && tableId && Number(tableId) !== verifiedToken.tableId) {
      return res.status(403).json({ error: 'Token QR tidak cocok dengan meja yang diminta.', code: 'TABLE_TOKEN_MISMATCH' });
    }

    // Verifikasi ketat kepemilikan tableId <-> tenantId
    const table = await prisma.table.findFirst({
      where: { id: numTableId, tenantId: targetTenantId, deletedAt: null },
      select: { id: true, tableNo: true, tenantId: true }
    });

    if (!table) {
      return res.status(404).json({ error: 'Meja tidak ditemukan pada restoran ini.' });
    }

    emitToTenant(targetTenantId, 'waiter:call', {
      tableId: table.id,
      tableNo: table.tableNo || tableNo || 'Dine-In',
      timestamp: new Date().toISOString()
    });

    res.json({ success: true, message: 'Pelayan telah diberitahu' });
  } catch (error) {
    console.error('Call waiter error:', error);
    res.status(500).json({ error: 'Gagal memanggil pelayan' });
  }
});

// ─── Authenticated & SaaS Feature Gate (pos.tables) + Vertical Guard (CAFE) ──
router.use(authenticateToken);
router.use(requireFeature('pos.tables'));
router.use(async (req: Request, res: Response, next: any) => {
  // Biarkan public routes lolos tanpa guard (sudah ditangani di atas)
  if (req.path.startsWith('/public')) {
    return next();
  }
  try {
    const user = (req as AuthRequest).user;
    const tenantId = user?.tenantId || TenantContext.getTenantId() || (req.headers['x-tenant-id'] as string);
    if (!tenantId) {
      return next();
    }
    const businessType = await cacheService.remember(
      `cache:tenant:businessType:${tenantId}`,
      300,
      async () => {
        const tenant = await prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { businessType: true }
        });
        return tenant?.businessType || 'CAFE';
      }
    );

    if (businessType !== 'CAFE') {
      if (req.method === 'GET') {
        return res.json([]);
      }
      return res.status(403).json({
        error: 'Fitur manajemen meja hanya tersedia untuk profil usaha Kafe / Restoran.',
        currentBusinessType: businessType
      });
    }
    next();
  } catch (err) {
    console.error('Tables Vertical Guard error:', err);
    next();
  }
});

// Get all tables (Scoped to active tenant, with standardized status & reservation/order sync)
router.get('/', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = (req as AuthRequest).user;
    const tenantId = user?.tenantId || TenantContext.getTenantId();
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia' });
    }

    // FASE 2: Migrasikan status lama ('Aktif'/'Kosong'/'Terisi'/'Dipesan') ke enum standar AVAILABLE/OCCUPIED/RESERVED/CLEANING
    await migrateLegacyTableStatuses(prisma, tenantId);

    const [tables, settings, activeOrders] = await Promise.all([
      prisma.table.findMany({
        where: { deletedAt: null, tenantId },
        orderBy: { tableNo: 'asc' }
      }),
      prisma.settings.findFirst({ where: { tenantId } }),
      prisma.order.findMany({
        where: {
          tenantId,
          OR: [
            { status: 'Pending' },
            { status: 'Paid', kdsStatus: { in: ['Pending', 'Cooking', 'Ready'] } }
          ]
        },
        select: { id: true, tableId: true, joinedTableIds: true }
      })
    ]);

    const tz = settings?.timezone || 'Asia/Jakarta';
    const todayStr = getTodayDateStr(tz);
    const nowMinutes = getLocalMinutesSinceMidnight(tz);
    const windowBefore = settings?.reservationWindowMinutes ?? 120;

    const todayReservations = await prisma.reservation.findMany({
      where: {
        tenantId,
        date: todayStr,
        status: { in: ['Booking', 'DP Dibayar', 'Confirmed'] }
      },
      orderBy: { time: 'asc' }
    });

    const occupiedTableIds = new Set<number>();
    for (const o of activeOrders) {
      if (o.tableId) occupiedTableIds.add(o.tableId);
      if (o.joinedTableIds) {
        try {
          const joined = typeof o.joinedTableIds === 'string' ? JSON.parse(o.joinedTableIds) : o.joinedTableIds;
          if (Array.isArray(joined)) {
            joined.forEach((id: any) => occupiedTableIds.add(Number(id)));
          }
        } catch (_) {}
      }
    }

    const enrichedTables = await Promise.all(
      tables.map(async (table) => {
        const hasActiveOrder = occupiedTableIds.has(table.id);
        const upcomingRes = todayReservations.find(r =>
          r.tableId === table.id &&
          isReservationWithinActiveWindow(r.date, r.time, todayStr, nowMinutes, windowBefore)
        );
        const effectiveStatus = resolveTableStatus({
          rawStatus: table.status,
          hasActiveOrder,
          hasUpcomingReservation: Boolean(upcomingRes)
        });

        // Sinkronkan ke DB jika status di DB berbeda (kecuali jika meja sedang CLEANING manual dan belum ada order)
        if (table.status !== effectiveStatus) {
          await prisma.table.updateMany({
            where: { id: table.id, tenantId },
            data: { status: effectiveStatus }
          });
        }

        return {
          ...table,
          qrToken: signTableQrToken(tenantId, table.id),
          status: effectiveStatus,
          upcomingReservation: upcomingRes || null
        };
      })
    );

    res.json(enrichedTables);
  } catch (error) {
    console.error('Failed to fetch tables:', error);
    res.status(500).json({ error: 'Failed to fetch tables' });
  }
});

// Create new table (Scoped to active tenant)
router.post('/', authenticateToken, requirePermission('tables.manage'), async (req: Request, res: Response) => {
  try {
    const user = (req as AuthRequest).user;
    const tenantId = user?.tenantId || TenantContext.getTenantId();
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }
    const { tableNo, name, capacity, status, qrUrl } = req.body;
    
    if (!tableNo) return res.status(400).json({ error: 'Table Number is required' });
    
    const table = await prisma.table.create({
      data: {
        tenantId,
        tableNo,
        name: name || `Meja ${tableNo}`,
        capacity: Number(capacity) || 4,
        status: normalizeTableStatus(status),
        qrUrl,
        posX: req.body.posX !== undefined ? Number(req.body.posX) : 10,
        posY: req.body.posY !== undefined ? Number(req.body.posY) : 10,
        shape: req.body.shape || 'square'
      }
    });
    res.status(201).json(table);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to create table' });
  }
});

// Batch update table layouts (positions) - Scoped to tenant
router.put('/layout', authenticateToken, requirePermission('tables.manage'), async (req: Request, res: Response) => {
  try {
    const user = (req as AuthRequest).user;
    const tenantId = user?.tenantId || TenantContext.getTenantId();
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }
    const { layouts } = req.body;
    if (!Array.isArray(layouts)) {
      return res.status(400).json({ error: 'Format layouts tidak valid' });
    }

    const updates = await prisma.$transaction(
      layouts.map((lay: any) => 
        prisma.table.updateMany({
          where: { 
            id: Number(lay.id),
            tenantId
          },
          data: {
            posX: lay.posX !== undefined ? Number(lay.posX) : undefined,
            posY: lay.posY !== undefined ? Number(lay.posY) : undefined
          }
        })
      )
    );

    res.json({ message: 'Tata letak meja berhasil diperbarui', count: updates.length });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal memperbarui tata letak meja' });
  }
});

// Update table (Scoped to active tenant)
router.put('/:id', authenticateToken, requirePermission('tables.manage'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const tableId = Number(id);
    const user = (req as AuthRequest).user;
    const tenantId = user?.tenantId || TenantContext.getTenantId();
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }
    const { tableNo, name, capacity, status, qrUrl } = req.body;
    
    const existing = await prisma.table.findFirst({
      where: {
        id: tableId,
        tenantId
      }
    });

    if (!existing) {
      return res.status(404).json({ error: 'Meja tidak ditemukan atau Anda tidak memiliki akses.' });
    }

    // Anti-IDOR: gunakan updateMany dengan { id, tenantId } bukan update dengan { id } saja
    const updateResult = await prisma.table.updateMany({
      where: { id: tableId, tenantId },
      data: {
        tableNo,
        name,
        capacity: capacity !== undefined ? Number(capacity) : undefined,
        status: status !== undefined ? normalizeTableStatus(status) : undefined,
        qrUrl,
        posX: req.body.posX !== undefined ? Number(req.body.posX) : undefined,
        posY: req.body.posY !== undefined ? Number(req.body.posY) : undefined,
        shape: req.body.shape
      }
    });

    if (updateResult.count === 0) {
      return res.status(404).json({ error: 'Meja tidak ditemukan atau akses ditolak.' });
    }

    const table = await prisma.table.findFirst({ where: { id: tableId, tenantId } });
    res.json(table);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to update table' });
  }
});

// Delete table (Scoped to active tenant) - Hanya Owner/Admin/Manager
router.delete('/:id', authenticateToken, requireRole('SUPERADMIN', 'OWNER', 'ADMIN', 'Admin', 'MANAGER', 'MANAJER'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const tableId = Number(id);
    const user = (req as AuthRequest).user;
    const tenantId = user?.tenantId || TenantContext.getTenantId();
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }
    
    const existing = await prisma.table.findFirst({
      where: {
        id: tableId,
        tenantId
      }
    });

    if (!existing) {
      return res.status(404).json({ error: 'Meja tidak ditemukan atau Anda tidak memiliki akses.' });
    }

    // Optional check if table has active orders
    const allPendingOrders = await prisma.order.findMany({
      where: { 
        status: 'Pending',
        tenantId
      },
      select: { id: true, tableId: true, joinedTableIds: true }
    });
    
    const hasActiveOrders = allPendingOrders.some(o => {
      if (o.tableId === tableId) return true;
      if (o.joinedTableIds) {
        try {
          const ids = typeof o.joinedTableIds === 'string' ? JSON.parse(o.joinedTableIds) : o.joinedTableIds;
          if (Array.isArray(ids) && ids.includes(tableId)) return true;
        } catch (e) {}
      }
      return false;
    });
    
    if (hasActiveOrders) {
      return res.status(400).json({ error: 'Tidak dapat menghapus meja yang sedang memiliki pesanan aktif.' });
    }
    
    // Anti-IDOR: gunakan updateMany dengan { id, tenantId } untuk soft-delete
    const softDeleteResult = await prisma.table.updateMany({
      where: { id: tableId, tenantId },
      data: { deletedAt: new Date() }
    });

    if (softDeleteResult.count === 0) {
      return res.status(404).json({ error: 'Meja tidak ditemukan atau akses ditolak.' });
    }
    res.json({ success: true, message: 'Meja berhasil dipindahkan ke Keranjang Sampah.' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete table' });
  }
});

// Clear / Release Table (Kosongkan Meja Langsung) - Scoped to tenant
router.post('/:id/clear', authenticateToken, requirePermission('tables.manage'), async (req: Request, res: Response) => {
  try {
    const user = (req as AuthRequest).user;
    const tenantId = user?.tenantId || TenantContext.getTenantId();
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }
    const { id } = req.params;
    const tableId = Number(id);

    if (req.body.forceDetach) {
      const roleUpper = String(user?.role || '').toUpperCase();
      const isSupervisor = Boolean(
        user?.isPlatformAdmin || ['SUPERADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'MANAJER'].includes(roleUpper)
      );
      if (!isSupervisor) {
        return res.status(403).json({
          error: 'Akses Ditolak: Hanya Owner, Admin, atau Manager yang dapat memaksa lepas (forceDetach) pesanan belum lunas dari meja.',
          code: 'FORCE_DETACH_FORBIDDEN'
        });
      }
    }

    const candidateOrders = await prisma.order.findMany({
      where: {
        tenantId,
        OR: [
          { status: 'Pending' },
          {
            status: 'Paid',
            kdsStatus: { in: ['Pending', 'Cooking', 'Ready', 'Cancelled'] }
          }
        ]
      }
    });

    const activeOrders = candidateOrders.filter(o => {
      if (o.tableId === tableId) return true;
      if (o.joinedTableIds) {
        try {
          const ids = typeof o.joinedTableIds === 'string' ? JSON.parse(o.joinedTableIds) : o.joinedTableIds;
          if (Array.isArray(ids) && ids.includes(tableId)) return true;
        } catch (e) {}
      }
      return false;
    });

    const pendingUnpaid = activeOrders.filter(o => o.status === 'Pending');
    if (pendingUnpaid.length > 0 && !req.body.forceDetach) {
      const orderNums = pendingUnpaid.map(o => o.orderNumber).join(', ');
      return res.status(400).json({
        error: `Terdapat pesanan belum lunas (${orderNums}) di meja ini. Harap selesaikan pembayaran terlebih dahulu atau batalkan pesanan.`,
        code: 'TABLE_HAS_UNPAID_ORDERS',
        pendingOrders: pendingUnpaid.map(o => ({ id: o.id, orderNumber: o.orderNumber, total: o.total }))
      });
    }

    const now = new Date();
    await prisma.order.updateMany({
      where: {
        id: { in: activeOrders.map(o => o.id) },
        tenantId
      },
      data: {
        kdsStatus: 'Served',
        servedAt: now,
        ...(req.body.forceDetach ? { tableId: null } : {})
      }
    });

    // Perbarui status meja menjadi standar enum 'AVAILABLE' di database
    await prisma.table.updateMany({
      where: { id: tableId, tenantId },
      data: { status: 'AVAILABLE' }
    });

    if (tenantId) {
      emitToTenant(tenantId, 'table:update', { tableId, status: 'AVAILABLE' });
      emitToTenant(tenantId, 'order:paid', { tableId });
      emitToTenant(tenantId, 'order:new', { tableId });
      emitToTenant(tenantId, 'kds:statusChanged', { tableId, kdsStatus: 'Served' });
    }

    res.json({ message: 'Meja berhasil dibersihkan & dikosongkan', clearedCount: activeOrders.length });
  } catch (error: any) {
    console.error('Clear table error:', error);
    res.status(500).json({ error: error.message || 'Gagal mengosongkan meja' });
  }
});

export default router;
