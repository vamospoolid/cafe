import { Router, Response } from 'express';
import { AuthRequest, requirePermission } from '../../middlewares/authMiddleware';
import { requireQuota } from '../../middlewares/quotaMiddleware';
import { AuditLogger } from '../../services/AuditLogger';
import prisma from '../../db';

const router = Router();

const VALID_PART_REQUEST_STATUSES = new Set(['PENDING', 'IN_PURCHASE_LIST', 'PURCHASED', 'CANCELLED']);

function parseNonNegativeNumber(val: unknown): number | null {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

/**
 * GET /api/bengkel/part-requests
 * Mengambil daftar catatan permintaan sparepart / lost sales defecta
 */
router.get(
  '/',
  requirePermission(['pos.view', 'inventory.po', 'warehouse.view', 'products.view', 'bengkel.spk.work']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId || (req as any).user?.tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak tersedia' });
      }

      const { status, search, brand, vehicleType } = req.query;

      const whereClause: any = {
        tenantId
      };

      if (status && status !== 'ALL') {
        whereClause.status = String(status).toUpperCase();
      }

      if (brand && brand !== 'ALL') {
        whereClause.brand = { equals: String(brand), mode: 'insensitive' };
      }

      if (vehicleType && vehicleType !== 'ALL') {
        whereClause.vehicleType = String(vehicleType).toUpperCase();
      }

      if (search && String(search).trim()) {
        const q = String(search).trim();
        whereClause.OR = [
          { partName: { contains: q, mode: 'insensitive' } },
          { brand: { contains: q, mode: 'insensitive' } },
          { customerName: { contains: q, mode: 'insensitive' } },
          { customerPhone: { contains: q, mode: 'insensitive' } },
          { notes: { contains: q, mode: 'insensitive' } }
        ];
      }

      const [items, total, pendingCount, inPurchaseListCount, purchasedCount] = await Promise.all([
        prisma.partRequest.findMany({
          where: whereClause,
          include: {
            product: {
              select: {
                id: true,
                name: true,
                barcode: true,
                buyPrice: true,
                sellPrice: true,
                sellPriceRetail: true,
                stock: true,
                minStock: true,
                storageLocation: true,
                brand: true
              }
            }
          },
          orderBy: [{ status: 'asc' }, { createdAt: 'desc' }]
        }),
        prisma.partRequest.count({ where: { tenantId } }),
        prisma.partRequest.count({ where: { tenantId, status: 'PENDING' } }),
        prisma.partRequest.count({ where: { tenantId, status: 'IN_PURCHASE_LIST' } }),
        prisma.partRequest.count({ where: { tenantId, status: 'PURCHASED' } })
      ]);

      return res.json({
        items,
        stats: {
          total,
          pendingCount,
          inPurchaseListCount,
          purchasedCount
        }
      });
    } catch (error: any) {
      console.error('Error fetching part requests:', error);
      return res.status(500).json({ error: 'Gagal memuat catatan permintaan barang' });
    }
  }
);

/**
 * GET /api/bengkel/part-requests/shopping-sheet
 * Lembar Rekomendasi Belanja Pengadaan (Kombinasi Stok Minimum + Permintaan Aktif, anti double-counting)
 */
router.get(
  '/shopping-sheet',
  requirePermission(['pos.view', 'inventory.po', 'warehouse.view', 'products.view', 'bengkel.spk.work']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId || (req as any).user?.tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak tersedia' });
      }

      // 1. Ambil produk yang stoknya sudah mencapai batas minimum atau habis (stok <= minStock)
      const allProducts = await prisma.product.findMany({
        where: {
          tenantId,
          deletedAt: null,
          status: 'Aktif'
        },
        include: {
          category: {
            select: { id: true, name: true }
          }
        }
      });

      const lowStockProducts = allProducts.filter(p => p.stock <= p.minStock);

      // 2. Ambil catatan permintaan konsumen yang belum dibelanjakan (PENDING atau IN_PURCHASE_LIST)
      const activeRequests = await prisma.partRequest.findMany({
        where: {
          tenantId,
          status: { in: ['PENDING', 'IN_PURCHASE_LIST'] }
        },
        include: {
          product: {
            select: {
              id: true,
              name: true,
              buyPrice: true,
              stock: true,
              minStock: true,
              storageLocation: true,
              brand: true,
              category: { select: { id: true, name: true } }
            }
          }
        },
        orderBy: { createdAt: 'desc' }
      });

      // 3. Normalisasi item belanja & deduplikasi productId agar estimasi modal tidak double-counting
      type ShoppingItem = {
        type: 'RESTOCK_MINIMUM' | 'CUSTOMER_REQUEST';
        id: string;
        productId?: number | null;
        partName: string;
        brand: string;
        categoryName: string;
        vehicleType?: string | null;
        currentStock: number;
        minStock: number;
        targetBuyQty: number;
        estimatedUnitPrice: number;
        estimatedSubtotal: number;
        storageLocation?: string | null;
        customerName?: string | null;
        notes?: string | null;
        requestId?: string;
      };

      const shoppingList: ShoppingItem[] = [];
      const productItemMap = new Map<number, ShoppingItem>();

      // A. Masukkan barang stok minimum
      for (const p of lowStockProducts) {
        const neededQty = Math.max(1, (p.minStock * 2) - p.stock);
        const estPrice = p.buyPrice || 0;
        const item: ShoppingItem = {
          type: 'RESTOCK_MINIMUM',
          id: `prod-${p.id}`,
          productId: p.id,
          partName: p.name,
          brand: p.brand || 'Umum',
          categoryName: p.category?.name || 'Suku Cadang',
          vehicleType: p.vehicleType || 'UMUM',
          currentStock: p.stock,
          minStock: p.minStock,
          targetBuyQty: neededQty,
          estimatedUnitPrice: estPrice,
          estimatedSubtotal: estPrice * neededQty,
          storageLocation: p.storageLocation || '-'
        };
        shoppingList.push(item);
        productItemMap.set(p.id, item);
      }

      // B. Masukkan barang permintaan konsumen (gabungkan bila productId sudah ada di daftar restock)
      for (const reqItem of activeRequests) {
        const targetQty = Math.max(1, reqItem.requestedQty || 1);
        if (reqItem.productId && productItemMap.has(reqItem.productId)) {
          const existing = productItemMap.get(reqItem.productId)!;
          existing.targetBuyQty = Math.max(existing.targetBuyQty, targetQty);
          existing.estimatedSubtotal = existing.estimatedUnitPrice * existing.targetBuyQty;
          const extraNote = reqItem.customerName
            ? `Permintaan ${reqItem.customerName} (${targetQty} pcs)`
            : `Permintaan konsumen (${targetQty} pcs)`;
          existing.notes = existing.notes ? `${existing.notes}; ${extraNote}` : extraNote;
          if (!existing.requestId) existing.requestId = reqItem.id;
          continue;
        }

        const estPrice = reqItem.product?.buyPrice || 0;
        const item: ShoppingItem = {
          type: 'CUSTOMER_REQUEST',
          id: `req-${reqItem.id}`,
          requestId: reqItem.id,
          productId: reqItem.productId,
          partName: reqItem.partName,
          brand: reqItem.brand || reqItem.product?.brand || 'Umum',
          categoryName: reqItem.product?.category?.name || 'Permintaan Part',
          vehicleType: reqItem.vehicleType || 'UMUM',
          currentStock: reqItem.product ? reqItem.product.stock : 0,
          minStock: reqItem.product ? reqItem.product.minStock : 0,
          targetBuyQty: targetQty,
          estimatedUnitPrice: estPrice,
          estimatedSubtotal: estPrice * targetQty,
          storageLocation: reqItem.product?.storageLocation || '-',
          customerName: reqItem.customerName,
          notes: reqItem.notes
        };
        shoppingList.push(item);
        if (reqItem.productId) {
          productItemMap.set(reqItem.productId, item);
        }
      }

      // 4. Hitung total estimasi modal
      const totalEstimatedModal = shoppingList.reduce((acc, item) => acc + item.estimatedSubtotal, 0);

      // 5. Kelompokkan per Brand
      const groupedByBrand: Record<string, ShoppingItem[]> = {};
      for (const item of shoppingList) {
        const b = (item.brand || 'Lainnya').toUpperCase();
        if (!groupedByBrand[b]) groupedByBrand[b] = [];
        groupedByBrand[b].push(item);
      }

      // 6. Kelompokkan per Kategori
      const groupedByCategory: Record<string, ShoppingItem[]> = {};
      for (const item of shoppingList) {
        const c = item.categoryName || 'Suku Cadang';
        if (!groupedByCategory[c]) groupedByCategory[c] = [];
        groupedByCategory[c].push(item);
      }

      return res.json({
        summary: {
          totalItems: shoppingList.length,
          lowStockItemsCount: lowStockProducts.length,
          activeRequestsCount: activeRequests.length,
          totalEstimatedModal
        },
        items: shoppingList,
        groupedByBrand,
        groupedByCategory
      });
    } catch (error: any) {
      console.error('Error generating shopping sheet:', error);
      return res.status(500).json({ error: 'Gagal menghasilkan lembar rekomendasi belanja' });
    }
  }
);

/**
 * POST /api/bengkel/part-requests
 * Menambahkan catatan permintaan barang / lost sales baru
 */
router.post(
  '/',
  requirePermission(['pos.create', 'inventory.po', 'warehouse.inbound', 'bengkel.spk.work']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId || (req as any).user?.tenantId;
      if (!tenantId) {
        return res.status(400).json({ error: 'Tenant context tidak tersedia' });
      }

      const {
        partName,
        brand,
        vehicleType,
        requestedQty,
        notes,
        customerName,
        customerPhone,
        productId,
        targetPurchaseDate
      } = req.body;

      if (!partName || !String(partName).trim()) {
        return res.status(400).json({ error: 'Nama sparepart wajib diisi' });
      }

      const parsedQty = requestedQty === undefined ? 1 : Number(requestedQty);
      if (!Number.isInteger(parsedQty) || parsedQty < 1) {
        return res.status(400).json({ error: 'Jumlah permintaan harus bilangan bulat minimal 1' });
      }

      let parsedTargetDate: Date | null = null;
      if (targetPurchaseDate) {
        parsedTargetDate = new Date(targetPurchaseDate);
        if (Number.isNaN(parsedTargetDate.getTime())) {
          return res.status(400).json({ error: 'Format target tanggal belanja tidak valid' });
        }
      }

      // Strict productId ownership verification to prevent cross-tenant FK injection
      let validProductId: number | null = null;
      if (productId !== undefined && productId !== null && productId !== '') {
        const pid = Number(productId);
        if (!Number.isInteger(pid) || pid <= 0) {
          return res.status(400).json({ error: 'ID produk tidak valid' });
        }
        const existingProduct = await prisma.product.findFirst({
          where: { id: pid, tenantId, deletedAt: null }
        });
        if (!existingProduct) {
          return res.status(404).json({ error: 'Produk tidak ditemukan pada bengkel ini' });
        }
        validProductId = existingProduct.id;
      }

      const newRequest = await prisma.partRequest.create({
        data: {
          tenantId,
          productId: validProductId,
          partName: String(partName).trim(),
          brand: brand ? String(brand).trim() : null,
          vehicleType: vehicleType ? String(vehicleType).toUpperCase() : 'MOTOR',
          requestedQty: parsedQty,
          notes: notes ? String(notes).trim() : null,
          customerName: customerName ? String(customerName).trim() : null,
          customerPhone: customerPhone ? String(customerPhone).trim() : null,
          targetPurchaseDate: parsedTargetDate,
          status: 'PENDING'
        },
        include: {
          product: {
            select: { id: true, name: true, buyPrice: true, stock: true, brand: true }
          }
        }
      });

      // Real-time notification strictly inside tenant room
      req.app.get('io')?.to(`tenant:${tenantId}`).emit('bengkel:part_request_created', newRequest);

      return res.status(201).json(newRequest);
    } catch (error: any) {
      console.error('Error creating part request:', error);
      return res.status(500).json({ error: 'Gagal menyimpan catatan permintaan sparepart' });
    }
  }
);

/**
 * PATCH /api/bengkel/part-requests/:id/status
 * Memperbarui status catatan permintaan barang
 */
router.patch(
  '/:id/status',
  requirePermission(['pos.create', 'inventory.po', 'warehouse.inbound', 'bengkel.spk.work']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId || (req as any).user?.tenantId;
      const id = String(req.params.id);
      const status = String(req.body.status || '').trim().toUpperCase();

      if (!VALID_PART_REQUEST_STATUSES.has(status)) {
        return res.status(400).json({ error: 'Status tidak valid' });
      }

      const existing = await prisma.partRequest.findFirst({
        where: { id, tenantId }
      });

      if (!existing) {
        return res.status(404).json({ error: 'Catatan permintaan tidak ditemukan' });
      }

      const updated = await prisma.partRequest.update({
        where: { id: existing.id },
        data: { status }
      });

      req.app.get('io')?.to(`tenant:${tenantId}`).emit('bengkel:part_request_updated', updated);

      return res.json(updated);
    } catch (error: any) {
      console.error('Error updating part request status:', error);
      return res.status(500).json({ error: 'Gagal memperbarui status permintaan' });
    }
  }
);

/**
 * PUT /api/bengkel/part-requests/:id
 * Mengubah detail catatan permintaan
 */
router.put(
  '/:id',
  requirePermission(['pos.create', 'inventory.po', 'warehouse.inbound', 'bengkel.spk.work']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId || (req as any).user?.tenantId;
      const id = String(req.params.id);
      const {
        partName,
        brand,
        vehicleType,
        requestedQty,
        notes,
        customerName,
        customerPhone,
        status,
        targetPurchaseDate
      } = req.body;

      const existing = await prisma.partRequest.findFirst({
        where: { id, tenantId }
      });

      if (!existing) {
        return res.status(404).json({ error: 'Catatan permintaan tidak ditemukan' });
      }

      let normalizedStatus: string | undefined;
      if (status !== undefined && status !== null && status !== '') {
        const up = String(status).trim().toUpperCase();
        if (!VALID_PART_REQUEST_STATUSES.has(up)) {
          return res.status(400).json({ error: 'Status permintaan tidak valid' });
        }
        normalizedStatus = up;
      }

      let parsedQty: number | undefined;
      if (requestedQty !== undefined) {
        const q = Number(requestedQty);
        if (!Number.isInteger(q) || q < 1) {
          return res.status(400).json({ error: 'Jumlah permintaan harus bilangan bulat minimal 1' });
        }
        parsedQty = q;
      }

      let parsedDate: Date | null | undefined;
      if (targetPurchaseDate !== undefined) {
        if (!targetPurchaseDate) {
          parsedDate = null;
        } else {
          const d = new Date(targetPurchaseDate);
          if (Number.isNaN(d.getTime())) {
            return res.status(400).json({ error: 'Format tanggal belanja tidak valid' });
          }
          parsedDate = d;
        }
      }

      const updated = await prisma.partRequest.update({
        where: { id: existing.id },
        data: {
          ...(partName && { partName: String(partName).trim() }),
          ...(brand !== undefined && { brand: brand ? String(brand).trim() : null }),
          ...(vehicleType && { vehicleType: String(vehicleType).toUpperCase() }),
          ...(parsedQty !== undefined && { requestedQty: parsedQty }),
          ...(notes !== undefined && { notes: notes ? String(notes).trim() : null }),
          ...(customerName !== undefined && { customerName: customerName ? String(customerName).trim() : null }),
          ...(customerPhone !== undefined && { customerPhone: customerPhone ? String(customerPhone).trim() : null }),
          ...(normalizedStatus && { status: normalizedStatus }),
          ...(parsedDate !== undefined && { targetPurchaseDate: parsedDate })
        }
      });

      return res.json(updated);
    } catch (error: any) {
      console.error('Error updating part request:', error);
      return res.status(500).json({ error: 'Gagal memperbarui catatan permintaan' });
    }
  }
);

/**
 * DELETE /api/bengkel/part-requests/:id
 * Menghapus catatan permintaan
 */
router.delete(
  '/:id',
  requirePermission(['inventory.po', 'pos.void', 'products.manage']),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId || (req as any).user?.tenantId;
      const id = String(req.params.id);

      const existing = await prisma.partRequest.findFirst({
        where: { id, tenantId }
      });

      if (!existing) {
        return res.status(404).json({ error: 'Catatan permintaan tidak ditemukan' });
      }

      await prisma.partRequest.delete({
        where: { id: existing.id }
      });

      AuditLogger.log({
        tenantId,
        action: 'BENGKEL_PART_REQUEST_DELETED',
        resource: 'PART_REQUEST',
        resourceId: existing.id,
        description: `Hapus defecta sparepart: ${existing.partName}`,
        oldValue: { partName: existing.partName, status: existing.status }
      }, req);

      return res.json({ message: 'Catatan permintaan berhasil dihapus' });
    } catch (error: any) {
      console.error('Error deleting part request:', error);
      return res.status(500).json({ error: 'Gagal menghapus catatan permintaan' });
    }
  }
);

/**
 * POST /api/bengkel/part-requests/:id/convert-to-product
 * 1-Klik Konversi Catatan Permintaan Menjadi Master Produk Baru di Katalog (Anti Double-Convert + Quota Guard)
 */
router.post(
  '/:id/convert-to-product',
  requirePermission(['products.manage', 'inventory.po']),
  requireQuota('product'),
  async (req: AuthRequest, res: Response) => {
    try {
      const tenantId = (req as any).tenantId || (req as any).user?.tenantId;
      const id = String(req.params.id);
      const {
        categoryId,
        buyPrice = 0,
        sellPriceRetail,
        sellPriceMitra,
        sellPriceGrosir,
        stock = 0,
        minStock = 1,
        barcode,
        storageLocation
      } = req.body;

      const existingRequest = await prisma.partRequest.findFirst({
        where: { id, tenantId }
      });

      if (!existingRequest) {
        return res.status(404).json({ error: 'Catatan permintaan tidak ditemukan' });
      }

      if (existingRequest.productId !== null || existingRequest.status === 'PURCHASED') {
        return res.status(400).json({ error: 'Catatan permintaan ini sudah pernah dikonversi menjadi produk atau sudah berstatus PURCHASED' });
      }

      if (!categoryId) {
        return res.status(400).json({ error: 'Kategori produk wajib dipilih' });
      }

      const parsedBuy = parseNonNegativeNumber(buyPrice);
      const parsedStock = parseNonNegativeNumber(stock);
      const parsedMinStock = parseNonNegativeNumber(minStock);
      if (parsedBuy === null || parsedStock === null || parsedMinStock === null || !Number.isInteger(parsedStock) || !Number.isInteger(parsedMinStock)) {
        return res.status(400).json({ error: 'Harga beli, stok awal, dan stok minimum harus angka non-negatif valid' });
      }

      const retailPrice = sellPriceRetail !== undefined && sellPriceRetail !== null && sellPriceRetail !== ''
        ? parseNonNegativeNumber(sellPriceRetail)
        : Math.round(parsedBuy * 1.25);
      if (retailPrice === null) {
        return res.status(400).json({ error: 'Harga jual retail tidak valid' });
      }

      const mitraPrice = sellPriceMitra !== undefined && sellPriceMitra !== null && sellPriceMitra !== ''
        ? parseNonNegativeNumber(sellPriceMitra)
        : null;
      const grosirPrice = sellPriceGrosir !== undefined && sellPriceGrosir !== null && sellPriceGrosir !== ''
        ? parseNonNegativeNumber(sellPriceGrosir)
        : null;
      if ((sellPriceMitra !== undefined && sellPriceMitra !== null && sellPriceMitra !== '' && mitraPrice === null) ||
          (sellPriceGrosir !== undefined && sellPriceGrosir !== null && sellPriceGrosir !== '' && grosirPrice === null)) {
        return res.status(400).json({ error: 'Harga jual mitra/grosir tidak valid' });
      }

      // Verify category belongs to tenant & is not soft-deleted
      const category = await prisma.category.findFirst({
        where: { id: Number(categoryId), tenantId, deletedAt: null }
      });
      if (!category) {
        return res.status(404).json({ error: 'Kategori tidak ditemukan pada bengkel ini' });
      }

      // Atomic Transaction: claim PartRequest & create Product
      const result = await prisma.$transaction(async (tx) => {
        const newProduct = await tx.product.create({
          data: {
            tenantId,
            name: existingRequest.partName,
            brand: existingRequest.brand,
            vehicleType: existingRequest.vehicleType || 'MOTOR',
            categoryId: category.id,
            buyPrice: parsedBuy,
            sellPrice: retailPrice,
            sellPriceRetail: retailPrice,
            sellPriceMitra: mitraPrice,
            sellPriceGrosir: grosirPrice,
            stock: parsedStock,
            minStock: Math.max(0, parsedMinStock),
            barcode: barcode ? String(barcode).trim() : null,
            storageLocation: storageLocation ? String(storageLocation).trim() : null,
            status: 'Aktif'
          }
        });

        const claimed = await tx.partRequest.updateMany({
          where: {
            id: existingRequest.id,
            tenantId,
            productId: null,
            status: { not: 'PURCHASED' }
          },
          data: {
            productId: newProduct.id,
            status: 'PURCHASED'
          }
        });

        if (claimed.count === 0) {
          throw new Error('ALREADY_CONVERTED');
        }

        const updatedRequest = await tx.partRequest.findUnique({ where: { id: existingRequest.id } });
        return { product: newProduct, partRequest: updatedRequest };
      });

      AuditLogger.log({
        tenantId,
        action: 'BENGKEL_PART_REQUEST_CONVERTED',
        resource: 'PART_REQUEST',
        resourceId: existingRequest.id,
        description: `Konversi defecta ke master produk: ${result.product.name}`,
        newValue: { productId: result.product.id, productName: result.product.name, buyPrice: parsedBuy, retailPrice }
      }, req);

      req.app.get('io')?.to(`tenant:${tenantId}`).emit('bengkel:part_request_converted', result);

      return res.status(201).json({
        message: 'Berhasil mendaftarkan produk baru dari catatan permintaan',
        data: result
      });
    } catch (error: any) {
      if (error?.message === 'ALREADY_CONVERTED') {
        return res.status(409).json({ error: 'Permintaan ini baru saja dikonversi oleh sesi lain' });
      }
      console.error('Error converting part request to product:', error);
      return res.status(500).json({ error: 'Gagal mengonversi catatan ke produk baru' });
    }
  }
);

export default router;
