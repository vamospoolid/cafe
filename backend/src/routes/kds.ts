import prisma from '../db';
import { Router, Request, Response } from 'express';
import { authenticateToken, AuthRequest, requirePermission } from '../middlewares/authMiddleware';
import { requireFeature } from '../middlewares/featureMiddleware';
import { emitToTenant } from '../index';
import { TenantContext } from '../utils/tenantContext';
import { cacheService } from '../services/CacheService';

const router = Router();

/**
 * Helper: Hitung agregasi status KDS Order induk dari status seluruh OrderItem aktif (stationTarget !== 'NONE').
 * FASE 2: Order dianggap selesai ('Served') HANYA JIKA semua item/stasiun telah selesai ('Served').
 */
export function computeAggregateOrderKdsStatus(items: Array<{ kdsStatus?: string | null; stationTarget?: string | null }>): string {
  const trackable = items.filter(it => (it.stationTarget || 'KITCHEN').toUpperCase() !== 'NONE');
  const targetList = trackable.length > 0 ? trackable : items;
  if (targetList.length === 0) return 'Served';

  const statuses = targetList.map(it => it.kdsStatus || 'Pending');
  if (statuses.every(s => s === 'Cancelled')) return 'Cancelled';

  const activeStatuses = statuses.filter(s => s !== 'Cancelled');
  if (activeStatuses.length === 0) return 'Cancelled';

  if (activeStatuses.every(s => s === 'Served')) {
    return 'Served';
  }
  if (activeStatuses.every(s => s === 'Ready' || s === 'Served')) {
    return 'Ready';
  }
  if (activeStatuses.some(s => s === 'Cooking' || s === 'Ready' || s === 'Served')) {
    return 'Cooking';
  }
  return 'Pending';
}

// Router-level fail-closed guard: all KDS operations require authentication & tenant context
router.use(authenticateToken);
router.use((req: Request, res: Response, next) => {
  const user = (req as AuthRequest).user;
  const tenantId = user?.tenantId || TenantContext.getTenantId() || (req.headers['x-tenant-id'] as string);
  if (!tenantId) {
    return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
  }
  (req as any).tenantId = tenantId;
  next();
});

// SaaS Feature Gating: validasi hak akses paket langganan ke fitur KDS
router.use(requireFeature('pos.kds'));

// Vertical Guard: KDS khusus untuk profil usaha CAFE / F&B
router.use(async (req: Request, res: Response, next) => {
  try {
    const tenantId = (req as any).tenantId;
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

    (req as any).businessType = businessType;

    if (businessType !== 'CAFE') {
      if (req.method === 'GET') {
        return res.json([]);
      }
      return res.status(403).json({
        error: 'Fitur Kitchen Display System (KDS) hanya tersedia untuk profil usaha Kafe / Restoran.',
        currentBusinessType: businessType
      });
    }
    next();
  } catch (err) {
    console.error('KDS Vertical Guard error:', err);
    next();
  }
});

// GET Active KDS Orders (Dapur & Bar) - Terisolasi per Tenant & Mendukung Filter Stasiun (?station=KITCHEN|BAR)
router.get('/active', authenticateToken, requirePermission('kds.view'), async (req: Request, res: Response) => {
  try {
    const user = (req as AuthRequest).user;
    const tenantId = user?.tenantId || TenantContext.getTenantId();
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia' });
    }

    const stationFilter = req.query.station ? String(req.query.station).trim().toUpperCase() : null;

    const activeShift = await prisma.shift.findFirst({
      where: { 
        status: { in: ['Open', 'OPEN'] },
        tenantId
      }
    });

    const whereCondition: any = {
      tenantId,
      AND: [
        {
          OR: [
            {
              status: { not: 'Void' },
              kdsStatus: { in: ['Pending', 'Cooking', 'Ready'] }
            },
            {
              kdsStatus: 'Cancelled'
            }
          ]
        }
      ]
    };

    if (activeShift) {
      whereCondition.createdAt = { gte: activeShift.waktuBuka };
    }

    const activeOrders = await prisma.order.findMany({
      where: whereCondition,
      include: {
        table: true,
        items: {
          include: {
            product: {
              select: {
                name: true,
                imageUrl: true,
                categoryId: true,
                category: {
                  select: { id: true, name: true, stationTarget: true, printerTarget: true }
                }
              }
            }
          }
        }
      },
      orderBy: { createdAt: 'asc' } // First In, First Out
    });

    // Jika filter stasiun (KITCHEN atau BAR) diminta, saring order yang memiliki item untuk stasiun tersebut
    if (stationFilter && stationFilter !== 'ALL') {
      const filtered = activeOrders
        .map(order => {
          const stationItems = order.items.filter(it => {
            const st = (it.stationTarget || it.product?.category?.stationTarget || it.product?.category?.printerTarget || 'KITCHEN').toUpperCase();
            return st === stationFilter;
          });
          return {
            ...order,
            items: stationItems,
            stationStatus: computeAggregateOrderKdsStatus(stationItems)
          };
        })
        .filter(o => o.items.length > 0 && o.stationStatus !== 'Served');
      return res.json(filtered);
    }

    res.json(activeOrders);
  } catch (error) {
    console.error('KDS Fetch Error:', error);
    res.status(500).json({ error: 'Gagal mengambil data KDS' });
  }
});

// PATCH Update Status Masakan (Per Order, Per Stasiun Dapur/Bar, atau Per OrderItem) - Terisolasi per Tenant
router.patch('/:id/status', authenticateToken, requirePermission(['kds.manage', 'kds.cook', 'kds.serve']), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { kdsStatus, station, itemId } = req.body;
    const user = (req as AuthRequest).user;
    const tenantId = (user?.tenantId || TenantContext.getTenantId() || (req.headers['x-tenant-id'] as string)) as string;

    const validStatuses = ['Pending', 'Cooking', 'Ready', 'Served', 'Cancelled'];
    if (!validStatuses.includes(kdsStatus)) {
      return res.status(400).json({ error: 'Status KDS tidak valid' });
    }

    const existingOrder = await prisma.order.findFirst({
      where: { 
        id: Number(id),
        tenantId
      },
      include: {
        items: {
          include: {
            product: {
              include: { category: true }
            }
          }
        },
        table: true
      }
    });

    if (!existingOrder) {
      return res.status(404).json({ error: 'Order tidak ditemukan' });
    }
    if (existingOrder.status === 'Void') {
      return res.status(400).json({ error: 'Status KDS tidak dapat diubah karena pesanan telah dibatalkan (Void).', code: 'ORDER_IS_VOID' });
    }
    if (kdsStatus === 'Cancelled' && existingOrder.status === 'Paid') {
      return res.status(400).json({ error: 'Pesanan yang sudah dibayar (Paid) tidak dapat dibatalkan dari KDS. Gunakan alur Void di kasir.', code: 'CANNOT_CANCEL_PAID_ORDER_KDS' });
    }

    const now = new Date();
    const targetStation = station ? String(station).trim().toUpperCase() : null;
    const targetItemId = itemId !== undefined && itemId !== null ? Number(itemId) : null;

    const updatedOrder = await prisma.$transaction(async (tx) => {
      if (targetItemId) {
        // 1. Update spesifik 1 OrderItem
        const targetItem = existingOrder.items.find(it => it.id === targetItemId);
        if (!targetItem) {
          throw new Error('Item pesanan tidak ditemukan pada order ini');
        }
        await tx.orderItem.update({
          where: { id: targetItem.id },
          data: {
            kdsStatus,
            servedAt: kdsStatus === 'Served' ? now : null
          }
        });
      } else if (targetStation && targetStation !== 'ALL') {
        // 2. Update seluruh OrderItem pada stasiun tertentu (misal BAR atau KITCHEN secara independen)
        const matchingItemIds = existingOrder.items
          .filter(it => {
            const st = (it.stationTarget || it.product?.category?.stationTarget || it.product?.category?.printerTarget || 'KITCHEN').toUpperCase();
            return st === targetStation;
          })
          .map(it => it.id);

        if (matchingItemIds.length > 0) {
          await tx.orderItem.updateMany({
            where: { id: { in: matchingItemIds }, orderId: existingOrder.id },
            data: {
              kdsStatus,
              servedAt: kdsStatus === 'Served' ? now : null
            }
          });
        }
      } else {
        // 3. Update seluruh OrderItem dalam order ini sekaligus
        await tx.orderItem.updateMany({
          where: { orderId: existingOrder.id },
          data: {
            kdsStatus,
            servedAt: kdsStatus === 'Served' ? now : null
          }
        });
      }

      // Ambil kembali seluruh OrderItem terkini untuk menghitung status agregat Order induk
      const refreshedItems = await tx.orderItem.findMany({
        where: { orderId: existingOrder.id }
      });

      const aggregateOrderStatus = computeAggregateOrderKdsStatus(refreshedItems);
      const orderUpdateData: any = {
        kdsStatus: aggregateOrderStatus,
        servedAt: aggregateOrderStatus === 'Served' ? now : null
      };

      return tx.order.update({
        where: { id: existingOrder.id },
        data: orderUpdateData,
        include: {
          table: true,
          items: {
            include: {
              product: {
                select: { name: true, imageUrl: true, categoryId: true, category: true }
              }
            }
          }
        }
      });
    });

    emitToTenant(tenantId, 'kds:statusChanged', {
      orderId: updatedOrder.id,
      orderNumber: updatedOrder.orderNumber,
      kdsStatus: updatedOrder.kdsStatus,
      station: targetStation || 'ALL',
      itemId: targetItemId || null,
      stationKdsStatus: kdsStatus,
      tableNo: (updatedOrder as any).table?.tableNo || null
    });

    if (kdsStatus === 'Ready' || updatedOrder.kdsStatus === 'Ready') {
      emitToTenant(tenantId, 'kds:ready', {
        orderId: updatedOrder.id,
        orderNumber: updatedOrder.orderNumber,
        station: targetStation || 'ALL',
        tableNo: (updatedOrder as any).table?.tableNo || null
      });
    }

    res.json({ message: 'Status masakan berhasil diperbarui', order: updatedOrder });
  } catch (error: any) {
    console.error('KDS Status Update Error:', error);
    res.status(500).json({ error: error?.message || 'Gagal memperbarui status KDS' });
  }
});

// PATCH /api/kds/items/:itemId/status - Update status KDS per item secara langsung
router.patch('/items/:itemId/status', authenticateToken, requirePermission(['kds.manage', 'kds.cook', 'kds.serve']), async (req: Request, res: Response) => {
  try {
    const itemId = Number(req.params.itemId);
    const { kdsStatus } = req.body;
    const user = (req as AuthRequest).user;
    const tenantId = (user?.tenantId || TenantContext.getTenantId() || (req.headers['x-tenant-id'] as string)) as string;

    const validStatuses = ['Pending', 'Cooking', 'Ready', 'Served', 'Cancelled'];
    if (!validStatuses.includes(kdsStatus)) {
      return res.status(400).json({ error: 'Status KDS tidak valid' });
    }

    const orderItem = await prisma.orderItem.findFirst({
      where: {
        id: itemId,
        order: { tenantId }
      },
      include: { order: true }
    });

    if (!orderItem || orderItem.order.tenantId !== tenantId) {
      return res.status(404).json({ error: 'Item pesanan tidak ditemukan pada tenant ini' });
    }
    if (orderItem.order.status === 'Void') {
      return res.status(400).json({ error: 'Status item KDS tidak dapat diubah karena pesanan telah Void.', code: 'ORDER_IS_VOID' });
    }
    if (kdsStatus === 'Cancelled' && orderItem.order.status === 'Paid') {
      return res.status(400).json({ error: 'Item pesanan yang sudah dibayar (Paid) tidak dapat dibatalkan dari KDS.', code: 'CANNOT_CANCEL_PAID_ORDER_KDS' });
    }

    const now = new Date();
    const updatedOrder = await prisma.$transaction(async (tx) => {
      await tx.orderItem.update({
        where: { id: orderItem.id },
        data: {
          kdsStatus,
          servedAt: kdsStatus === 'Served' ? now : null
        }
      });

      const allItems = await tx.orderItem.findMany({
        where: { orderId: orderItem.orderId }
      });

      const aggregateStatus = computeAggregateOrderKdsStatus(allItems);
      return tx.order.update({
        where: { id: orderItem.orderId },
        data: {
          kdsStatus: aggregateStatus,
          servedAt: aggregateStatus === 'Served' ? now : null
        },
        include: { table: true, items: true }
      });
    });

    emitToTenant(tenantId, 'kds:statusChanged', {
      orderId: updatedOrder.id,
      orderNumber: updatedOrder.orderNumber,
      kdsStatus: updatedOrder.kdsStatus,
      itemId: orderItem.id,
      itemKdsStatus: kdsStatus,
      tableNo: (updatedOrder as any).table?.tableNo || null
    });

    return res.json({ message: 'Status item KDS berhasil diperbarui', order: updatedOrder });
  } catch (error: any) {
    console.error('KDS Item Status Error:', error);
    return res.status(500).json({ error: error?.message || 'Gagal memperbarui status item KDS' });
  }
});

// GET last served order for global recall - Terisolasi per Tenant
router.get('/last-served', authenticateToken, requirePermission('kds.view'), async (req: Request, res: Response) => {
  try {
    const user = (req as AuthRequest).user;
    const tenantId = user?.tenantId || TenantContext.getTenantId();

    const lastServed = await prisma.order.findFirst({
      where: { 
        kdsStatus: 'Served',
        tenantId
      },
      orderBy: { servedAt: 'desc' },
      include: {
        table: true,
        items: {
          include: {
            product: { select: { name: true } }
          }
        }
      }
    });
    res.json(lastServed);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal mengambil data pesanan terakhir' });
  }
});

// POST undo status for KDS order - Terisolasi per Tenant
router.post('/:id/undo', authenticateToken, requirePermission(['kds.manage', 'kds.cook', 'kds.serve']), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const user = (req as AuthRequest).user;
    const tenantId = (user?.tenantId || TenantContext.getTenantId() || (req.headers['x-tenant-id'] as string)) as string;

    const order = await prisma.order.findFirst({
      where: { 
        id: Number(id),
        tenantId
      }
    });

    if (!order) {
      return res.status(404).json({ error: 'Order tidak ditemukan' });
    }
    if (order.status === 'Void') {
      return res.status(400).json({ error: 'Order berstatus Void tidak dapat di-undo di KDS.', code: 'ORDER_IS_VOID' });
    }

    let previousStatus = '';
    if (order.kdsStatus === 'Cooking') previousStatus = 'Pending';
    else if (order.kdsStatus === 'Ready') previousStatus = 'Cooking';
    else if (order.kdsStatus === 'Served') previousStatus = 'Ready';
    else {
      return res.status(400).json({ error: 'Status saat ini tidak dapat di-undo' });
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.orderItem.updateMany({
        where: { orderId: order.id },
        data: { kdsStatus: previousStatus, servedAt: null }
      });

      return tx.order.update({
        where: { id: order.id },
        data: { 
          kdsStatus: previousStatus,
          servedAt: null
        },
        include: { table: true, items: true }
      });
    });

    emitToTenant(tenantId, 'kds:statusChanged', {
      orderId: updated.id,
      orderNumber: updated.orderNumber,
      kdsStatus: previousStatus,
      tableNo: (updated as any).table?.tableNo || null
    });

    res.json({ message: 'Undo berhasil', order: updated });
  } catch (error) {
    console.error('KDS Undo Error:', error);
    res.status(500).json({ error: 'Gagal melakukan undo status KDS' });
  }
});

// GET served history for today - Terisolasi per Tenant
router.get('/history', authenticateToken, requirePermission('kds.view'), async (req: Request, res: Response) => {
  try {
    const user = (req as AuthRequest).user;
    const tenantId = user?.tenantId || TenantContext.getTenantId();

    const activeShift = await prisma.shift.findFirst({
      where: { 
        status: 'Open',
        tenantId
      }
    });

    const whereCondition: any = {
      kdsStatus: 'Served',
      tenantId
    };

    if (activeShift) {
      whereCondition.servedAt = { gte: activeShift.waktuBuka };
    } else {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      whereCondition.servedAt = { gte: today };
    }

    const history = await prisma.order.findMany({
      where: whereCondition,
      include: {
        table: true,
        items: {
          include: {
            product: { select: { name: true, categoryId: true } }
          }
        }
      },
      orderBy: { servedAt: 'desc' }
    });
    res.json(history);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal memuat riwayat saji' });
  }
});

export default router;
