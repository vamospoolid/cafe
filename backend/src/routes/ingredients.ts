import { Router, Request, Response } from 'express';
import { authenticateToken, requireRole, requirePermission } from '../middlewares/authMiddleware';
import { requireFeature } from '../middlewares/featureMiddleware';
import { emitToTenant } from '../index';
import { TenantContext } from '../utils/tenantContext';
import { STARTER_PACKS_BY_VERTICAL } from '../utils/starterPacksData';
import { escapeCsvCell, parseCsvToObjects, MAX_CSV_IMPORT_ROWS } from '../utils/csvSafe';
import prisma from '../db';

// Helper: apakah role punya akses bahan baku (read)
const INGREDIENT_READER_ROLES = ['Admin', 'Dapur', 'Kasir', 'Owner', 'OWNER', 'ADMIN', 'KITCHEN', 'BARISTA', 'MANAGER', 'MANAJER', 'CASHIER', 'WAITER'];
// Helper: hanya Admin / Manager / Owner ke atas yang boleh CRUD master bahan baku
const INGREDIENT_ADMIN_ROLES = ['Admin', 'Owner', 'OWNER', 'ADMIN', 'MANAGER', 'MANAJER'];

/** Sembunyikan buyPrice dari response jika role Dapur / Barista */
function filterIngredientForRole(ing: any, role: string): any {
  const roleUpper = (role || '').toUpperCase();
  if (roleUpper === 'DAPUR' || roleUpper === 'KITCHEN' || roleUpper === 'BARISTA') {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { buyPrice, ...rest } = ing;
    return rest;
  }
  return ing;
}

const router = Router();

// Helper to extract tenantId from request context
function getTenantId(req: Request): string | undefined {
  const user = (req as any).user;
  return user?.tenantId || TenantContext.getTenantId() || (req.headers['x-tenant-id'] as string);
}

// Router-level fail-closed guard: semua operasi bahan baku wajib terautentikasi, memiliki tenantId & fitur inventory.advanced
router.use(authenticateToken);
router.use(requireFeature('inventory.advanced'));
router.use((req: Request, res: Response, next) => {
  const tenantId = getTenantId(req);
  const user = (req as any).user;
  if (!tenantId && !user?.isPlatformAdmin) {
    return res.status(400).json({
      error: 'Tenant context tidak tersedia. Silakan login ulang.',
      code: 'MISSING_TENANT_CONTEXT'
    });
  }
  (req as any).tenantId = tenantId;
  next();
});

// Helper to check and emit sold out status in real-time
export async function syncMenuSoldOutStatus(txOrPrisma: any = prisma, tenantId?: string) {
  try {
    const whereCondition: any = { status: 'Aktif' };
    if (tenantId) {
      whereCondition.tenantId = tenantId;
    }
    const products = await txOrPrisma.product.findMany({
      where: whereCondition,
      include: {
        recipes: { include: { ingredient: true } }
      }
    });

    const soldOutProducts: any[] = [];
    const availableProducts: any[] = [];

    products.forEach((prod: any) => {
      let isSoldOut = false;
      let bottleneck = null;

      if (!prod.recipes || prod.recipes.length === 0) {
        if (prod.stock <= 0) {
          isSoldOut = true;
          bottleneck = 'Stok Produk Habis (0)';
        }
      } else {
        for (const r of prod.recipes) {
          const currentIngStock = r.ingredient?.stock || 0;
          if (currentIngStock < (r.qtyPerServing || 1)) {
            isSoldOut = true;
            bottleneck = `${r.ingredient?.name || 'Bahan'} Habis (Sisa ${currentIngStock} ${r.ingredient?.unit || ''})`;
            break;
          }
        }
      }

      if (isSoldOut) {
        soldOutProducts.push({
          id: prod.id,
          name: prod.name,
          sellPrice: prod.sellPrice,
          bottleneck
        });
      } else {
        availableProducts.push({
          id: prod.id,
          name: prod.name,
          sellPrice: prod.sellPrice
        });
      }
    });

    // Emit hanya ke tenant terkait — tidak global broadcast
    if (tenantId) {
      emitToTenant(tenantId, 'menu:stock_sync', {
        soldOutProducts,
        availableProducts,
        timestamp: new Date().toISOString()
      });
      if (soldOutProducts.length > 0) {
        emitToTenant(tenantId, 'product:sold_out', {
          soldOutProducts,
          message: `Stok bahan baku diperbarui: ${soldOutProducts.length} menu sold out!`
        });
      }
    }

    return { soldOutProducts, availableProducts };
  } catch (err) {
    console.error('Error syncing menu sold out status:', err);
  }
}

// GET all ingredients — Dapur: baca stok tanpa harga beli, Admin: full data
router.get('/', authenticateToken, async (req: Request, res: Response) => {
  const userRole = (req as any).user?.role || 'Kasir';
  const roleUpper = userRole.toUpperCase();
  const tenantId = (req as any).tenantId;
  // Cek akses minimum
  if (!INGREDIENT_READER_ROLES.some(r => r.toUpperCase() === roleUpper)) {
    return res.status(403).json({ error: 'Akses Ditolak: Role Anda tidak memiliki akses ke modul Bahan Baku.' });
  }
  try {
    const where: any = { deletedAt: null };
    if (tenantId) where.tenantId = tenantId;
    const ingredients = await prisma.ingredient.findMany({
      where,
      include: { supplier: { select: { id: true, name: true } } },
      orderBy: { name: 'asc' }
    });
    // Sembunyikan harga beli dari Dapur
    const result = ingredients.map(ing => filterIngredientForRole(ing, userRole));
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Gagal mengambil data bahan baku' });
  }
});

// GET production forecast & menu capacity (Analisis Menu Hampir Habis & Sold Out)
router.get('/production-forecast', authenticateToken, requirePermission(['reports.view', 'analytics.view', 'inventory.adjust']), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const where: any = { status: 'Aktif', deletedAt: null };
    if (tenantId) where.tenantId = tenantId;
    const products = await prisma.product.findMany({
      where,
      include: {
        category: { select: { id: true, name: true } },
        recipes: {
          include: {
            ingredient: true
          }
        }
      },
      orderBy: { name: 'asc' }
    });

    const forecast = products.map((prod) => {
      if (!prod.recipes || prod.recipes.length === 0) {
        return {
          productId: prod.id,
          productName: prod.name,
          categoryName: prod.category?.name || 'Tanpa Kategori',
          sellPrice: prod.sellPrice,
          buyPrice: prod.buyPrice,
          imageUrl: prod.imageUrl,
          hasRecipe: false,
          maxPortions: prod.stock,
          status: prod.stock === 0 ? 'Habis (Sold Out)' : (prod.stock <= prod.minStock ? 'Kritis' : 'Aman'),
          bottleneck: null,
          recipeDetails: []
        };
      }

      let maxPortions = Infinity;
      let bottleneck: any = null;
      let calculatedHPP = 0;

      const recipeDetails = prod.recipes.map((r) => {
        const cost = (r.qtyPerServing || 0) * (r.ingredient?.buyPrice || 0);
        calculatedHPP += cost;
        const possible = r.qtyPerServing > 0 
          ? Math.floor((r.ingredient?.stock || 0) / r.qtyPerServing) 
          : 0;

        if (possible < maxPortions) {
          maxPortions = possible;
          bottleneck = {
            ingredientId: r.ingredient.id,
            ingredientName: r.ingredient.name,
            currentStock: r.ingredient.stock,
            qtyPerServing: r.qtyPerServing,
            unit: r.ingredient.unit,
            maxPortions: possible
          };
        }

        return {
          ingredientId: r.ingredient.id,
          ingredientName: r.ingredient.name,
          unit: r.ingredient.unit,
          qtyPerServing: r.qtyPerServing,
          currentStock: r.ingredient.stock,
          costPerServing: cost,
          maxPortions: possible
        };
      });

      if (maxPortions === Infinity) maxPortions = 0;

      let status = 'Aman';
      if (maxPortions === 0) {
        status = 'Habis (Sold Out)';
      } else if (maxPortions <= 5) {
        status = 'Kritis (Hampir Habis)';
      } else if (maxPortions <= 15) {
        status = 'Menipis';
      }

      const hpp = calculatedHPP > 0 ? calculatedHPP : (prod.buyPrice || 0);
      const sellPrice = prod.sellPrice || (prod as any).price || 0;
      const profitMargin = sellPrice > 0 ? Math.round(((sellPrice - hpp) / sellPrice) * 100) : 0;

      return {
        productId: prod.id,
        productName: prod.name,
        categoryName: prod.category?.name || 'Tanpa Kategori',
        sellPrice,
        buyPrice: hpp,
        profitMargin,
        imageUrl: prod.imageUrl,
        hasRecipe: true,
        maxPortions,
        status,
        bottleneck,
        recipeDetails
      };
    });

    res.json(forecast);
  } catch (error) {
    console.error('Error production forecast:', error);
    res.status(500).json({ error: 'Gagal menganalisis kapasitas produksi menu' });
  }
});

// POST stock opname audit (Analisis Selisih Stok Sistem vs Fisik & Auto-Adjust)
router.post('/stock-opname', authenticateToken, requirePermission(['inventory.adjust']), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const { items, auditorName } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Data item stock opname tidak boleh kosong' });
    }
    for (const item of items) {
      const phys = Number(item?.physicalStock);
      if (!Number.isFinite(phys) || phys < 0) {
        return res.status(400).json({ error: 'Stok fisik (physicalStock) harus berupa angka >= 0.', code: 'INVALID_PHYSICAL_STOCK' });
      }
    }

    const opnameRef = `OPNAME-${Date.now().toString().slice(-6)}`;
    let totalItemsChecked = 0;
    let totalMissCount = 0;
    let totalLossValue = 0; // dalam Rp
    const processedItems: any[] = [];

    await prisma.$transaction(async (tx) => {
      for (const item of items) {
        const ing = await tx.ingredient.findFirst({
          where: { id: Number(item.ingredientId), tenantId, deletedAt: null }
        });
        if (!ing) continue;

        totalItemsChecked++;
        const systemStock = ing.stock;
        const physicalStock = Number(item.physicalStock);
        const variance = physicalStock - systemStock; // (-) jika hilang/susut, (+) jika lebih
        const varianceValue = variance * ing.buyPrice;

        if (Math.abs(variance) > 0.001) {
          totalMissCount++;
          if (variance < 0) {
            totalLossValue += Math.abs(varianceValue);
          }

          // Update stok bahan baku ke jumlah fisik riil
          await tx.ingredient.update({
            where: { id: ing.id },
            data: { stock: physicalStock }
          });

          // Catat ke log
          const reasonLabel = item.reason || 'Penyesuaian Fisik';
          const noteText = item.notes ? ` - ${item.notes}` : '';
          const lossText = variance < 0 ? ` (Nominal Miss: Rp ${Math.abs(varianceValue).toLocaleString('id-ID')})` : ' (Stok Fisik Lebih)';
          
          await tx.ingredientLog.create({
            data: {
              tenantId,
              ingredientId: ing.id,
              change: variance,
              type: 'Stock Opname',
              description: `[${opnameRef}] ${reasonLabel}${noteText}${lossText} | Auditor: ${auditorName || 'Admin'} | Sistem: ${systemStock} ${ing.unit} ➔ Fisik: ${physicalStock} ${ing.unit}`,
              referenceId: opnameRef,
              userId: (req as any).user?.id || null
            }
          });
        }

        processedItems.push({
          ingredientId: ing.id,
          name: ing.name,
          unit: ing.unit,
          buyPrice: ing.buyPrice,
          systemStock,
          physicalStock,
          variance,
          varianceValue,
          reason: item.reason || 'Normal',
          notes: item.notes || ''
        });
      }
    });

    res.json({
      message: 'Stock opname berhasil disimpan dan stok telah diperbarui',
      opnameRef,
      summary: {
        totalItemsChecked,
        totalMissCount,
        totalLossValue,
        auditorName: auditorName || 'Admin',
        date: new Date().toISOString()
      },
      items: processedItems
    });
  } catch (error) {
    console.error('Error stock opname:', error);
    res.status(500).json({ error: 'Gagal memproses stock opname' });
  }
});

// GET stock opname audit history
router.get('/stock-opname/history', authenticateToken, requirePermission(['reports.view', 'analytics.view', 'inventory.adjust']), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const logs = await prisma.ingredientLog.findMany({
      where: {
        type: 'Stock Opname',
        OR: [
          { tenantId },
          { ingredient: { tenantId } }
        ]
      },
      include: {
        ingredient: { select: { id: true, name: true, unit: true, buyPrice: true } }
      },
      orderBy: { createdAt: 'desc' },
      take: 100
    });
    res.json(logs);
  } catch (error) {
    console.error('Error opname history:', error);
    res.status(500).json({ error: 'Gagal mengambil riwayat stock opname' });
  }
});

// GET low-stock ingredients (stok <= minStock)
router.get('/low-stock', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const all = await prisma.ingredient.findMany({ 
      where: { tenantId, deletedAt: null },
      include: { supplier: { select: { id: true, name: true } } },
      orderBy: { stock: 'asc' } 
    });
    const lowStock = all.filter(i => i.stock <= i.minStock);
    res.json(lowStock);
  } catch (error) {
    res.status(500).json({ error: 'Gagal mengambil data stok menipis' });
  }
});

// GET /api/ingredients/export-csv — Ekspor daftar bahan baku tenant dalam format CSV
router.get('/export-csv', authenticateToken, requireRole(...INGREDIENT_ADMIN_ROLES), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const ingredients = await prisma.ingredient.findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { name: 'asc' }
    });

    const headers = ['name', 'category', 'unit', 'stock', 'minStock', 'buyPrice', 'purchaseUnit', 'conversionRatio'];
    const lines = [headers.join(',')];
    for (const ing of ingredients) {
      lines.push([
        escapeCsvCell(ing.name),
        escapeCsvCell(ing.category),
        escapeCsvCell(ing.unit),
        escapeCsvCell(ing.stock),
        escapeCsvCell(ing.minStock),
        escapeCsvCell(ing.buyPrice),
        escapeCsvCell(ing.purchaseUnit || ''),
        escapeCsvCell(ing.conversionRatio || 1)
      ].join(','));
    }

    const csvContent = lines.join('\n');
    if (req.query.format === 'json') {
      return res.json({ success: true, count: ingredients.length, csv: csvContent, rows: ingredients });
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ingredients_${tenantId}.csv"`);
    return res.send(csvContent);
  } catch (error: any) {
    console.error('[Ingredients Export CSV Error]', error);
    return res.status(500).json({ error: error.message || 'Gagal mengekspor CSV bahan baku' });
  }
});

// POST /api/ingredients/import-csv — Impor mandiri bahan baku dari CSV / Array objek secara Idempoten
router.post('/import-csv', authenticateToken, requireRole(...INGREDIENT_ADMIN_ROLES), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia', code: 'MISSING_TENANT_CONTEXT' });
    }

    const { csvText, rows: rawRows, updateExisting = true } = req.body;
    let parsedRows: any[] = [];

    if (Array.isArray(rawRows)) {
      if (rawRows.length > MAX_CSV_IMPORT_ROWS) {
        return res.status(400).json({
          error: `Jumlah baris impor (${rawRows.length}) melebihi batas maksimal ${MAX_CSV_IMPORT_ROWS} baris per impor.`,
          code: 'CSV_ROW_LIMIT_EXCEEDED'
        });
      }
      parsedRows = rawRows;
    } else if (typeof csvText === 'string' && csvText.trim()) {
      parsedRows = parseCsvToObjects(csvText, MAX_CSV_IMPORT_ROWS);
    } else {
      return res.status(400).json({ error: 'Mohon sertakan data csvText atau rows untuk diimpor.' });
    }

    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    await prisma.$transaction(async (tx) => {
      for (const r of parsedRows) {
        const rawName = r.name || r.nama || r['nama bahan'];
        if (!rawName || !String(rawName).trim()) {
          skippedCount++;
          continue;
        }
        const cleanName = String(rawName).trim();
        const category = String(r.category || r.kategori || 'FOOD').trim().toUpperCase();
        const unit = String(r.unit || r.satuan || 'gram').trim();
        const stock = Math.max(0, Number(r.stock ?? r.stok ?? 0) || 0);
        const minStock = Math.max(0, Number(r.minstock ?? r.minStock ?? r['stok minimum'] ?? 0) || 0);
        const buyPrice = Math.max(0, Number(r.buyprice ?? r.buyPrice ?? r['harga beli'] ?? 0) || 0);
        const purchaseUnit = r.purchaseunit || r.purchaseUnit ? String(r.purchaseunit || r.purchaseUnit).trim() : null;
        const conversionRatio = Math.max(1, Number(r.conversionratio ?? r.conversionRatio ?? 1) || 1);

        const existing = await tx.ingredient.findFirst({
          where: { tenantId, name: cleanName, deletedAt: null }
        });

        if (existing) {
          if (updateExisting) {
            await tx.ingredient.update({
              where: { id: existing.id },
              data: {
                category,
                unit,
                stock,
                minStock,
                buyPrice,
                purchaseUnit,
                conversionRatio
              }
            });
            updatedCount++;
          } else {
            skippedCount++;
          }
        } else {
          await tx.ingredient.create({
            data: {
              tenantId,
              name: cleanName,
              category,
              unit,
              stock,
              minStock,
              buyPrice,
              purchaseUnit,
              conversionRatio
            }
          });
          createdCount++;
        }
      }
    });

    return res.status(200).json({
      success: true,
      message: `Impor bahan baku selesai: ${createdCount} ditambahkan, ${updatedCount} diperbarui, ${skippedCount} dilewati.`,
      createdCount,
      updatedCount,
      skippedCount
    });
  } catch (error: any) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    console.error('[Ingredients Import CSV Error]', error);
    return res.status(500).json({ error: error.message || 'Gagal mengimpor CSV bahan baku' });
  }
});

// POST create ingredient — Admin/Manager only
router.post('/', authenticateToken, requireRole(...INGREDIENT_ADMIN_ROLES), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const { name, category, subCategory, unit, stock, minStock, buyPrice, supplierId, purchaseUnit, conversionRatio, warehouseMinStock } = req.body;
    
    // Validasi supplier jika diisi agar tidak IDOR lintas tenant
    let validatedSupplierId: number | null = null;
    if (supplierId) {
      const supplierExists = await prisma.supplier.findFirst({
        where: { id: Number(supplierId), tenantId }
      });
      if (supplierExists) {
        validatedSupplierId = supplierExists.id;
      }
    }

    const ingredient = await prisma.ingredient.create({
      data: {
        tenantId,
        name: name ? name.trim() : '',
        category: category || 'FOOD',
        subCategory: subCategory ? subCategory.trim() : null,
        unit,
        stock: Number(stock) || 0,
        minStock: Number(minStock) || 0,
        buyPrice: Number(buyPrice) || 0,
        supplierId: validatedSupplierId,
        purchaseUnit: purchaseUnit ? purchaseUnit.trim() : null,
        conversionRatio: Number(conversionRatio) > 0 ? Number(conversionRatio) : 1,
        warehouseMinStock: Number(warehouseMinStock) || 0
      },
      include: { supplier: { select: { id: true, name: true } } }
    });
    res.status(201).json(ingredient);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal membuat bahan baku' });
  }
});

// PUT update ingredient — Admin/Manager only (Dapur/Barista tidak bisa edit harga beli / nama / unit)
router.put('/:id', authenticateToken, requireRole(...INGREDIENT_ADMIN_ROLES), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const { id } = req.params;
    const { name, category, subCategory, unit, stock, minStock, buyPrice, supplierId, purchaseUnit, conversionRatio, warehouseMinStock } = req.body;

    const existing = await prisma.ingredient.findFirst({
      where: { id: Number(id), tenantId }
    });
    if (!existing) {
      return res.status(404).json({ error: 'Bahan baku tidak ditemukan atau Anda tidak memiliki akses' });
    }

    let validatedSupplierId: number | null | undefined = undefined;
    if (supplierId !== undefined) {
      if (supplierId) {
        const supplierExists = await prisma.supplier.findFirst({
          where: { id: Number(supplierId), tenantId }
        });
        validatedSupplierId = supplierExists ? supplierExists.id : null;
      } else {
        validatedSupplierId = null;
      }
    }

    const ingredient = await prisma.ingredient.update({
      where: { id: Number(id) },
      data: {
        name: name !== undefined ? name.trim() : undefined,
        category: category !== undefined ? category : undefined,
        subCategory: subCategory !== undefined ? (subCategory ? subCategory.trim() : null) : undefined,
        unit,
        stock: stock !== undefined ? Number(stock) : undefined,
        minStock: minStock !== undefined ? Number(minStock) : undefined,
        buyPrice: buyPrice !== undefined ? Number(buyPrice) : undefined,
        supplierId: validatedSupplierId,
        purchaseUnit: purchaseUnit !== undefined ? (purchaseUnit ? purchaseUnit.trim() : null) : undefined,
        conversionRatio: conversionRatio !== undefined ? (Number(conversionRatio) > 0 ? Number(conversionRatio) : 1) : undefined,
        warehouseMinStock: warehouseMinStock !== undefined ? Number(warehouseMinStock) : undefined
      },
      include: { supplier: { select: { id: true, name: true } } }
    });
    res.json(ingredient);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Gagal memperbarui bahan baku' });
  }
});

// POST Catat Stock Loss / Waste (Dual-Mode: Bahan Baku Mentah & Menu / Porsi Jadi)
router.post('/loss', authenticateToken, requirePermission(['inventory.adjust', 'kds.manage']), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const { targetType = 'INGREDIENT', ingredientId, productId, qtyLoss, reason, notes } = req.body;
    const qty = Number(qtyLoss);
    if (isNaN(qty) || qty <= 0) {
      return res.status(400).json({ error: 'Jumlah kuantitas tidak valid' });
    }
    const userId = (req as any).user?.id || null;
    const userName = (req as any).user?.name || 'Staff Dapur';
    const reasonLabel = reason || 'Busuk / Basi';
    const noteText = notes ? ` (${notes})` : '';
    const lossRef = `LOSS-${Date.now().toString().slice(-6)}`;

    if (targetType === 'PRODUCT') {
      if (!productId) {
        return res.status(400).json({ error: 'Pilih menu masakan jadi terlebih dahulu' });
      }

      const result = await prisma.$transaction(async (tx) => {
        const prod = await tx.product.findFirst({
          where: { id: Number(productId), tenantId },
          include: { recipes: { include: { ingredient: true } } }
        });
        if (!prod) throw new Error('Menu masakan tidak ditemukan atau Anda tidak memiliki akses');

        let totalCost = 0;
        const createdLogs: any[] = [];

        if (prod.recipes && prod.recipes.length > 0) {
          for (const r of prod.recipes) {
            const ingQty = r.qtyPerServing * qty;
            const ingCost = ingQty * (r.ingredient?.buyPrice || 0);
            totalCost += ingCost;

            await tx.ingredient.update({
              where: { id: r.ingredientId },
              data: { stock: { decrement: ingQty } }
            });

            const log = await tx.ingredientLog.create({
              data: {
                tenantId,
                ingredientId: r.ingredientId,
                change: -ingQty,
                cost: ingCost,
                type: 'Rusak',
                reason: reasonLabel,
                description: `[Menu Waste: ${prod.name} x${qty} Porsi] ${reasonLabel}${noteText} | Dicatat oleh: ${userName} | Kerugian: Rp ${ingCost.toLocaleString('id-ID')}`,
                referenceId: lossRef,
                userId
              }
            });
            createdLogs.push(log);
          }
        } else {
          // If no recipe BOM, use product buyPrice as fallback cost
          const fallbackCost = qty * (prod.buyPrice || 0);
          totalCost = fallbackCost;
          const firstIng = await tx.ingredient.findFirst({ where: { tenantId } });
          if (firstIng) {
            const log = await tx.ingredientLog.create({
              data: {
                tenantId,
                ingredientId: firstIng.id,
                change: 0,
                cost: fallbackCost,
                type: 'Rusak',
                reason: reasonLabel,
                description: `[Menu Waste: ${prod.name} x${qty} Porsi] ${reasonLabel}${noteText} | Dicatat oleh: ${userName} | Kerugian: Rp ${fallbackCost.toLocaleString('id-ID')}`,
                referenceId: lossRef,
                userId
              }
            });
            createdLogs.push(log);
          }
        }

        return { product: prod, logs: createdLogs, totalCost };
      });

      await syncMenuSoldOutStatus(prisma, tenantId);
      return res.status(201).json({ message: 'Stock loss menu masakan berhasil dicatat', ...result });
    } else {
      // INGREDIENT MODE
      if (!ingredientId) {
        return res.status(400).json({ error: 'Pilih bahan baku terlebih dahulu' });
      }

      const result = await prisma.$transaction(async (tx) => {
        const ing = await tx.ingredient.findFirst({ where: { id: Number(ingredientId), tenantId } });
        if (!ing) throw new Error('Bahan baku tidak ditemukan atau Anda tidak memiliki akses');

        const cost = qty * ing.buyPrice;
        const updated = await tx.ingredient.update({
          where: { id: ing.id },
          data: { stock: { decrement: qty } }
        });

        const log = await tx.ingredientLog.create({
          data: {
            tenantId,
            ingredientId: ing.id,
            change: -qty,
            cost,
            type: 'Rusak',
            reason: reasonLabel,
            description: `[Stock Loss] ${reasonLabel}${noteText} | Dicatat oleh: ${userName} | Kerugian: Rp ${cost.toLocaleString('id-ID')}`,
            referenceId: lossRef,
            userId
          }
        });

        return { ingredient: updated, log, cost };
      });

      await syncMenuSoldOutStatus(prisma, tenantId);
      return res.status(201).json({ message: 'Stock loss bahan baku berhasil dicatat', ...result });
    }
  } catch (error: any) {
    console.error('Error logging stock loss:', error);
    res.status(500).json({ error: error.message || 'Gagal mencatat stock loss' });
  }
});

// DELETE /loss/:id - Batalkan / Void catatan stock loss — Admin only (Dapur tidak bisa void/undo)
router.delete('/loss/:id', authenticateToken, requireRole('Admin', 'Owner', 'OWNER', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const { id } = req.params;
    const targetLog = await prisma.ingredientLog.findFirst({
      where: {
        id: Number(id),
        OR: [
          { tenantId },
          { ingredient: { tenantId } }
        ]
      }
    });

    if (!targetLog) {
      return res.status(404).json({ error: 'Data log stock loss tidak ditemukan atau Anda tidak memiliki akses' });
    }

    const ALLOWED_LOSS_TYPES = new Set(['Rusak', 'Basi', 'Tumpah', 'Waste', 'Expired', 'Loss', 'Hilang']);
    if (!ALLOWED_LOSS_TYPES.has(String(targetLog.type || '').trim())) {
      return res.status(400).json({
        error: `Log bertipe '${targetLog.type}' bukan catatan stock loss/waste sehingga tidak dapat dihapus lewat endpoint ini.`,
        code: 'INVALID_LOSS_LOG_TYPE'
      });
    }

    await prisma.$transaction(async (tx) => {
      // Jika merupakan bagian dari batch menu waste yang memiliki referenceId
      if (targetLog.referenceId && targetLog.referenceId.startsWith('LOSS-')) {
        const relatedLogs = await tx.ingredientLog.findMany({
          where: {
            referenceId: targetLog.referenceId,
            type: { in: Array.from(ALLOWED_LOSS_TYPES) },
            OR: [
              { tenantId },
              { ingredient: { tenantId } }
            ]
          }
        });

        for (const log of relatedLogs) {
          const del = await tx.ingredientLog.deleteMany({ where: { id: log.id } });
          if (del.count > 0 && log.change < 0) {
            await tx.ingredient.update({
              where: { id: log.ingredientId },
              data: { stock: { increment: Math.abs(log.change) } }
            });
          }
        }
      } else {
        // Log tunggal (atomic delete-first guard anti double-restore)
        const del = await tx.ingredientLog.deleteMany({ where: { id: targetLog.id } });
        if (del.count > 0 && targetLog.change < 0) {
          await tx.ingredient.update({
            where: { id: targetLog.ingredientId },
            data: { stock: { increment: Math.abs(targetLog.change) } }
          });
        }
      }
    });

    await syncMenuSoldOutStatus(prisma, tenantId);
    res.json({ message: 'Catatan stock loss berhasil dibatalkan dan stok dikembalikan.' });
  } catch (error: any) {
    console.error('Error voiding stock loss:', error);
    res.status(500).json({ error: error.message || 'Gagal membatalkan stock loss' });
  }
});

// GET Analisis Stock Loss & Efisiensi Yield
router.get('/loss-analytics', authenticateToken, requirePermission(['reports.view', 'analytics.view', 'inventory.adjust']), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const { startDate, endDate } = req.query;
    const whereCondition: any = {
      type: { in: ['Rusak', 'Loss'] },
      OR: [
        { tenantId },
        { ingredient: { tenantId } }
      ]
    };

    let sDate: Date | null = null;
    let eDate: Date | null = null;

    if (startDate && endDate) {
      sDate = new Date(startDate as string);
      sDate.setHours(0, 0, 0, 0);
      eDate = new Date(endDate as string);
      eDate.setHours(23, 59, 59, 999);
      whereCondition.createdAt = { gte: sDate, lte: eDate };
    }

    const lossLogs = await prisma.ingredientLog.findMany({
      where: whereCondition,
      include: {
        ingredient: { select: { id: true, name: true, unit: true, buyPrice: true, category: true } },
        user: { select: { id: true, name: true } }
      },
      orderBy: { createdAt: 'desc' }
    });

    // Hitung total kerugian
    const totalLossCost = lossLogs.reduce((sum, log) => sum + (log.cost || (Math.abs(log.change) * (log.ingredient?.buyPrice || 0))), 0);
    const totalLossCount = lossLogs.length;

    // Hitung total gross sales periode ini untuk kalkulasi Waste Ratio (scaped to tenantId)
    const orderSales = await prisma.order.aggregate({
      _sum: { total: true },
      where: {
        tenantId,
        status: { not: 'Void' },
        ...(sDate && eDate ? { createdAt: { gte: sDate, lte: eDate } } : {})
      }
    });
    const grossSales = orderSales._sum.total || 0;
    const wasteRatio = grossSales > 0 ? (totalLossCost / grossSales) * 100 : (totalLossCost > 0 ? 0.05 : 0);

    // Hitung pembagian kerugian Bahan Mentah vs Porsi Masakan Jadi
    let rawMaterialCost = 0;
    let finishedDishCost = 0;
    let failedPortionsCount = 0;
    let rawIncidentCount = 0;

    lossLogs.forEach(log => {
      const c = log.cost || (Math.abs(log.change) * (log.ingredient?.buyPrice || 0));
      if (log.description && log.description.includes('[Menu Waste:')) {
        finishedDishCost += c;
        const match = log.description.match(/x(\d+(?:\.\d+)?)\s*Porsi/i);
        if (match) {
          failedPortionsCount += parseFloat(match[1]);
        } else {
          failedPortionsCount += 1;
        }
      } else {
        rawMaterialCost += c;
        rawIncidentCount += 1;
      }
    });

    // Hitung total pemakaian produksi (scoped to tenantId)
    const productionLogs = await prisma.ingredientLog.findMany({
      where: {
        type: 'Produksi',
        OR: [
          { tenantId },
          { ingredient: { tenantId } }
        ],
        ...(sDate && eDate ? { createdAt: { gte: sDate, lte: eDate } } : {})
      },
      include: { ingredient: { select: { buyPrice: true } } }
    });
    const totalProductionCost = productionLogs.reduce((sum, log) => sum + (Math.abs(log.change) * (log.ingredient?.buyPrice || 0)), 0);

    const totalDispatchedCost = totalProductionCost + totalLossCost;
    const lossPercentage = totalDispatchedCost > 0 ? ((totalLossCost / totalDispatchedCost) * 100) : 0;
    const efficiencyPercentage = totalDispatchedCost > 0 ? ((totalProductionCost / totalDispatchedCost) * 100) : 100;

    // Breakdown per alasan
    const reasonMap: Record<string, { count: number; cost: number }> = {};
    lossLogs.forEach(log => {
      const r = log.reason || 'Lainnya';
      const c = log.cost || (Math.abs(log.change) * (log.ingredient?.buyPrice || 0));
      if (!reasonMap[r]) reasonMap[r] = { count: 0, cost: 0 };
      reasonMap[r].count += 1;
      reasonMap[r].cost += c;
    });

    // Top 5 loss items
    const itemMap: Record<string, { id: number | string; name: string; unit: string; totalQty: number; totalCost: number; isMenu: boolean }> = {};
    lossLogs.forEach(log => {
      let itemName = log.ingredient?.name || 'Unknown';
      let isMenu = false;
      if (log.description && log.description.includes('[Menu Waste:')) {
        const mMatch = log.description.match(/\[Menu Waste:\s*([^\]x]+?)(?:\s*x\d+|\s*\])/i);
        if (mMatch) {
          itemName = mMatch[1].trim();
          isMenu = true;
        }
      }

      const key = isMenu ? `MENU-${itemName}` : `ING-${log.ingredientId}`;
      const qty = Math.abs(log.change);
      const c = log.cost || (qty * (log.ingredient?.buyPrice || 0));
      if (!itemMap[key]) {
        itemMap[key] = {
          id: log.ingredientId,
          name: itemName,
          unit: isMenu ? 'porsi' : (log.ingredient?.unit || ''),
          totalQty: 0,
          totalCost: 0,
          isMenu
        };
      }
      itemMap[key].totalQty += qty;
      itemMap[key].totalCost += c;
    });

    const topLossItems = Object.values(itemMap).sort((a, b) => b.totalCost - a.totalCost).slice(0, 5);

    res.json({
      summary: {
        totalLossCost,
        totalLossCount,
        grossSales,
        wasteRatio: Math.round(wasteRatio * 100) / 100,
        rawMaterialCost,
        rawIncidentCount,
        finishedDishCost,
        failedPortionsCount: Math.round(failedPortionsCount),
        totalProductionCost,
        lossPercentage: Math.round(lossPercentage * 10) / 10,
        efficiencyPercentage: Math.round(efficiencyPercentage * 10) / 10,
        startDate: startDate || null,
        endDate: endDate || null
      },
      reasons: reasonMap,
      topLossItems,
      logs: lossLogs
    });
  } catch (error) {
    console.error('Error loss analytics:', error);
    res.status(500).json({ error: 'Gagal mengambil analisis kerugian stok' });
  }
});

// GET Analisis Aktivitas & Akuntabilitas Staf Dapur (Per-User Audit & Loss Analytics)
router.get('/staff-activity-analytics', authenticateToken, requirePermission(['reports.view', 'analytics.view', 'inventory.adjust']), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const { startDate, endDate, userId } = req.query;
    let sDate: Date | undefined;
    let eDate: Date | undefined;
    const dateFilter: any = {};

    if (startDate && endDate) {
      sDate = new Date(startDate as string);
      sDate.setHours(0, 0, 0, 0);
      eDate = new Date(endDate as string);
      eDate.setHours(23, 59, 59, 999);
      dateFilter.gte = sDate;
      dateFilter.lte = eDate;
    }

    const whereCondition: any = {
      OR: [
        { tenantId },
        { ingredient: { tenantId } }
      ],
      ...(sDate && eDate ? { createdAt: dateFilter } : {})
    };

    if (userId && userId !== 'ALL') {
      whereCondition.userId = Number(userId);
    }

    // Ambil semua log bahan baku dalam rentang tanggal
    const allLogs = await prisma.ingredientLog.findMany({
      where: whereCondition,
      include: {
        ingredient: { select: { id: true, name: true, unit: true, buyPrice: true, category: true } },
        user: { select: { id: true, name: true, role: true, username: true } }
      },
      orderBy: { createdAt: 'desc' }
    });

    // Ambil daftar user tenant ini saja untuk pemetaan
    const allUsers = await prisma.user.findMany({
      where: { tenantId },
      select: { id: true, name: true, role: true, username: true, status: true }
    });
    const userMap: Record<number, any> = {};
    allUsers.forEach(u => {
      userMap[u.id] = {
        user: u,
        totalActions: 0,
        restockCount: 0,
        lossCount: 0,
        adjustmentCount: 0,
        productionCount: 0,
        staffMealCount: 0,
        otherCount: 0,
        totalLossCost: 0,
        humanErrorCost: 0,
        spoilageCost: 0,
        staffMealCost: 0,
        recentLogs: []
      };
    });

    // User anonim/sistem untuk log tanpa userId
    userMap[0] = {
      user: { id: 0, name: 'Sistem / Tanpa Nama', role: 'Sistem', username: 'system' },
      totalActions: 0,
      restockCount: 0,
      lossCount: 0,
      adjustmentCount: 0,
      productionCount: 0,
      staffMealCount: 0,
      otherCount: 0,
      totalLossCost: 0,
      humanErrorCost: 0,
      spoilageCost: 0,
      staffMealCost: 0,
      recentLogs: []
    };

    let teamTotalActions = 0;
    let teamTotalLossCost = 0;
    let teamHumanErrorCost = 0;
    let teamSpoilageCost = 0;
    let teamStaffMealCost = 0;
    let teamRestockCount = 0;
    let teamAdjustmentCount = 0;
    let teamLossCount = 0;
    let teamProductionCount = 0;

    allLogs.forEach(log => {
      const uId = log.userId || 0;
      if (!userMap[uId]) {
        userMap[uId] = {
          user: log.user || { id: uId, name: `User #${uId}`, role: 'Staf', username: `user_${uId}` },
          totalActions: 0,
          restockCount: 0,
          lossCount: 0,
          adjustmentCount: 0,
          productionCount: 0,
          staffMealCount: 0,
          otherCount: 0,
          totalLossCost: 0,
          humanErrorCost: 0,
          spoilageCost: 0,
          staffMealCost: 0,
          recentLogs: []
        };
      }

      const target = userMap[uId];
      target.totalActions += 1;
      teamTotalActions += 1;

      if (target.recentLogs.length < 10) {
        target.recentLogs.push(log);
      }

      const logType = (log.type || '').toLowerCase();
      const reasonStr = (log.reason || log.description || '').toLowerCase();
      const itemCost = log.cost || (Math.abs(log.change) * (log.ingredient?.buyPrice || 0));

      const isStaffMeal = reasonStr.includes('makan') || reasonStr.includes('konsumsi') || reasonStr.includes('staff meal');
      const isHumanError = reasonStr.includes('gosong') || reasonStr.includes('salah') || reasonStr.includes('tumpah') || 
                           reasonStr.includes('kelalaian') || reasonStr.includes('rusak fisik') || reasonStr.includes('over');

      if (logType === 'restock' || logType === 'po') {
        target.restockCount += 1;
        teamRestockCount += 1;
      } else if (logType === 'rusak' || logType === 'loss') {
        target.lossCount += 1;
        teamLossCount += 1;
        target.totalLossCost += itemCost;
        teamTotalLossCost += itemCost;

        if (isStaffMeal) {
          target.staffMealCount += 1;
          target.staffMealCost += itemCost;
          teamStaffMealCost += itemCost;
        } else if (isHumanError) {
          target.humanErrorCost += itemCost;
          teamHumanErrorCost += itemCost;
        } else {
          target.spoilageCost += itemCost;
          teamSpoilageCost += itemCost;
        }
      } else if (logType === 'penyesuaian') {
        target.adjustmentCount += 1;
        teamAdjustmentCount += 1;
        if (log.change < 0) {
          target.totalLossCost += itemCost;
          teamTotalLossCost += itemCost;
          if (isStaffMeal) {
            target.staffMealCost += itemCost;
            teamStaffMealCost += itemCost;
          } else {
            target.humanErrorCost += itemCost;
            teamHumanErrorCost += itemCost;
          }
        }
      } else if (logType === 'produksi') {
        target.productionCount += 1;
        teamProductionCount += 1;
      } else {
        target.otherCount += 1;
      }
    });

    // Hitung persentase untuk masing-masing staf
    const staffList = Object.values(userMap)
      .filter((s: any) => s.totalActions > 0 || (s.user.id !== 0 && (s.user.role === 'Dapur' || s.user.role === 'Admin' || s.user.role === 'Kasir')))
      .map((s: any) => {
        const total = s.totalActions || 1;
        return {
          ...s,
          activityPercentages: {
            restock: Math.round(((s.restockCount / total) * 100) * 10) / 10,
            loss: Math.round(((s.lossCount / total) * 100) * 10) / 10,
            adjustment: Math.round(((s.adjustmentCount / total) * 100) * 10) / 10,
            production: Math.round(((s.productionCount / total) * 100) * 10) / 10,
            staffMeal: Math.round(((s.staffMealCount / total) * 100) * 10) / 10
          },
          lossCompositionPercentages: {
            humanError: s.totalLossCost > 0 ? Math.round(((s.humanErrorCost / s.totalLossCost) * 100) * 10) / 10 : 0,
            spoilage: s.totalLossCost > 0 ? Math.round(((s.spoilageCost / s.totalLossCost) * 100) * 10) / 10 : 0,
            staffMeal: s.totalLossCost > 0 ? Math.round(((s.staffMealCost / s.totalLossCost) * 100) * 10) / 10 : 0
          },
          teamLossSharePercentage: teamTotalLossCost > 0 ? Math.round(((s.totalLossCost / teamTotalLossCost) * 100) * 10) / 10 : 0
        };
      })
      .sort((a, b) => b.totalActions - a.totalActions);

    res.json({
      summary: {
        teamTotalActions,
        teamTotalLossCost,
        teamHumanErrorCost,
        teamSpoilageCost,
        teamStaffMealCost,
        teamRestockCount,
        teamAdjustmentCount,
        teamLossCount,
        teamProductionCount,
        teamActivityPercentages: {
          restock: teamTotalActions > 0 ? Math.round(((teamRestockCount / teamTotalActions) * 100) * 10) / 10 : 0,
          loss: teamTotalActions > 0 ? Math.round(((teamLossCount / teamTotalActions) * 100) * 10) / 10 : 0,
          adjustment: teamTotalActions > 0 ? Math.round(((teamAdjustmentCount / teamTotalActions) * 100) * 10) / 10 : 0,
          production: teamTotalActions > 0 ? Math.round(((teamProductionCount / teamTotalActions) * 100) * 10) / 10 : 0
        },
        teamLossCompositionPercentages: {
          humanError: teamTotalLossCost > 0 ? Math.round(((teamHumanErrorCost / teamTotalLossCost) * 100) * 10) / 10 : 0,
          spoilage: teamTotalLossCost > 0 ? Math.round(((teamSpoilageCost / teamTotalLossCost) * 100) * 10) / 10 : 0,
          staffMeal: teamTotalLossCost > 0 ? Math.round(((teamStaffMealCost / teamTotalLossCost) * 100) * 10) / 10 : 0
        },
        startDate: startDate || null,
        endDate: endDate || null
      },
      staffList
    });
  } catch (error) {
    console.error('Error staff activity analytics:', error);
    res.status(500).json({ error: 'Gagal mengambil analisis aktivitas staf' });
  }
});

// GET Analisis Belanja Cerdas & Restock
router.get('/shopping-analytics', authenticateToken, requirePermission(['reports.view', 'analytics.view', 'inventory.adjust']), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const horizonDays = Math.max(1, Number(req.query.days) || 14);

    const ingredients = await prisma.ingredient.findMany({
      where: { tenantId, deletedAt: null },
      include: { supplier: true },
      orderBy: { name: 'asc' }
    });

    // Ambil pemakaian sesuai horizon hari yang dipilih (default: 14 hari)
    const horizonAgo = new Date();
    horizonAgo.setDate(horizonAgo.getDate() - horizonDays);
    horizonAgo.setHours(0, 0, 0, 0);

    const recentLogs = await prisma.ingredientLog.findMany({
      where: {
        type: 'Produksi',
        OR: [
          { tenantId },
          { ingredient: { tenantId } }
        ],
        createdAt: { gte: horizonAgo }
      }
    });

    const usageMap: Record<number, number> = {};
    recentLogs.forEach(log => {
      usageMap[log.ingredientId] = (usageMap[log.ingredientId] || 0) + Math.abs(log.change);
    });

    let totalRestockCost = 0;
    const recommendations = ingredients.map(ing => {
      const totalHorizonUsage = usageMap[ing.id] || 0;
      const dailyBurnRate = Math.round((totalHorizonUsage / horizonDays) * 10) / 10;
      
      let status = 'Aman';
      if (ing.stock === 0) status = 'Kritis (Habis)';
      else if (ing.stock <= ing.minStock) status = 'Menipis';

      const targetStock = Math.max(ing.minStock * 2, dailyBurnRate * 7, 1);
      const suggestedQty = Math.max(0, Math.ceil(targetStock - ing.stock));
      const estimatedCost = suggestedQty * ing.buyPrice;

      if (ing.stock <= ing.minStock && suggestedQty > 0) {
        totalRestockCost += estimatedCost;
      }

      return {
        id: ing.id,
        name: ing.name,
        category: (ing as any).category || 'FOOD',
        unit: ing.unit,
        stock: ing.stock,
        minStock: ing.minStock,
        buyPrice: ing.buyPrice,
        supplier: ing.supplier ? { id: ing.supplier.id, name: ing.supplier.name, phone: ing.supplier.phone } : null,
        dailyBurnRate,
        status,
        suggestedQty,
        estimatedCost
      };
    });

    const lowStockItems = recommendations.filter(r => r.stock <= r.minStock);

    // Group by supplier
    const supplierGrouping: Record<string, { supplierId: number | null; supplierName: string; phone?: string | null; items: any[]; totalCost: number }> = {};
    lowStockItems.forEach(item => {
      const sName = item.supplier?.name || 'Tanpa Supplier';
      const sId = item.supplier?.id || null;
      if (!supplierGrouping[sName]) {
        supplierGrouping[sName] = {
          supplierId: sId,
          supplierName: sName,
          phone: item.supplier?.phone,
          items: [],
          totalCost: 0
        };
      }
      supplierGrouping[sName].items.push(item);
      supplierGrouping[sName].totalCost += item.estimatedCost;
    });

    res.json({
      summary: {
        totalLowStockCount: lowStockItems.length,
        totalCriticalCount: lowStockItems.filter(i => i.stock === 0).length,
        totalRestockCost,
        horizonDays
      },
      lowStockItems,
      allRecommendations: recommendations,
      supplierGrouping: Object.values(supplierGrouping)
    });
  } catch (error) {
    console.error('Error shopping analytics:', error);
    res.status(500).json({ error: 'Gagal menganalisis kebutuhan belanja' });
  }
});

// GET Analisis Tingkat Keberhasilan Porsi & Audit Efisiensi (Yield & Variance Analysis)
router.get('/yield-analytics', authenticateToken, requirePermission(['reports.view', 'analytics.view', 'inventory.adjust']), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const { days, startDate, endDate, category, scope } = req.query;

    let dStart: Date;
    let dEnd: Date = new Date();
    dEnd.setHours(23, 59, 59, 999);

    if (startDate && endDate) {
      dStart = new Date(startDate as string);
      dStart.setHours(0, 0, 0, 0);
      dEnd = new Date(endDate as string);
      dEnd.setHours(23, 59, 59, 999);
    } else {
      const horizonDays = Math.max(1, Number(days) || 14);
      dStart = new Date();
      dStart.setDate(dStart.getDate() - (horizonDays - 1));
      dStart.setHours(0, 0, 0, 0);
    }

    // 1. Ambil seluruh transaksi penjualan yang valid dalam periode (scoped to tenantId)
    const orders = await prisma.order.findMany({
      where: {
        tenantId,
        createdAt: { gte: dStart, lte: dEnd },
        status: { notIn: ['Dibatalkan', 'Void', 'Cancelled'] }
      },
      include: {
        items: {
          include: {
            product: {
              include: {
                recipes: {
                  include: {
                    ingredient: true
                  }
                }
              }
            }
          }
        }
      }
    });

    // 2. Hitung Kebutuhan Teori Resep (Theoretical Usage) & Rekam Produk Terkait
    const theoreticalMap: Record<number, {
      totalQty: number;
      portionCount: number;
      products: Record<string, { name: string; portionsSold: number; qtyPerServing: number; unit: string }>;
    }> = {};

    orders.forEach(order => {
      order.items.forEach(item => {
        if (!item.product?.recipes) return;
        item.product.recipes.forEach(rec => {
          if (!theoreticalMap[rec.ingredientId]) {
            theoreticalMap[rec.ingredientId] = {
              totalQty: 0,
              portionCount: 0,
              products: {}
            };
          }
          const usageForThisItem = item.qty * rec.qtyPerServing;
          theoreticalMap[rec.ingredientId].totalQty += usageForThisItem;
          theoreticalMap[rec.ingredientId].portionCount += item.qty;

          const pKey = `prod-${item.productId}`;
          if (!theoreticalMap[rec.ingredientId].products[pKey]) {
            theoreticalMap[rec.ingredientId].products[pKey] = {
              name: item.product.name,
              portionsSold: 0,
              qtyPerServing: rec.qtyPerServing,
              unit: rec.ingredient?.unit || ''
            };
          }
          theoreticalMap[rec.ingredientId].products[pKey].portionsSold += item.qty;
        });
      });
    });

    // 3. Ambil Mutasi Riil Pengurangan Stok Bahan (scoped to tenantId)
    const ingredientLogs = await prisma.ingredientLog.findMany({
      where: {
        OR: [
          { tenantId },
          { ingredient: { tenantId } }
        ],
        createdAt: { gte: dStart, lte: dEnd },
        change: { lt: 0 }
      }
    });

    const actualMap: Record<number, {
      totalActualQty: number;
      productionQty: number;
      lossQty: number;
      adjustmentQty: number;
    }> = {};

    ingredientLogs.forEach(log => {
      if (!actualMap[log.ingredientId]) {
        actualMap[log.ingredientId] = {
          totalActualQty: 0,
          productionQty: 0,
          lossQty: 0,
          adjustmentQty: 0
        };
      }
      const qty = Math.abs(log.change);
      actualMap[log.ingredientId].totalActualQty += qty;
      if (log.type === 'Produksi') actualMap[log.ingredientId].productionQty += qty;
      else if (log.type === 'Rusak') actualMap[log.ingredientId].lossQty += qty;
      else if (log.type === 'Penyesuaian') actualMap[log.ingredientId].adjustmentQty += qty;
    });

    // 4. Ambil Data Master Bahan Baku (scoped to tenantId)
    const whereIng: any = {
      tenantId,
      deletedAt: null
    };
    if (category && category !== 'ALL') {
      whereIng.category = category;
    }

    const ingredients = await prisma.ingredient.findMany({
      where: whereIng,
      include: {
        supplier: true,
        recipes: {
          include: {
            product: true
          }
        }
      },
      orderBy: { name: 'asc' }
    });

    // 5. Analisis Performa Hasil (Yield & Variance) per Bahan
    let totalTheoreticalCost = 0;
    let totalActualCost = 0;
    let totalVarianceCost = 0;
    let totalMissPortions = 0;
    let perfectCount = 0;
    let warningCount = 0;
    let criticalCount = 0;

    const items = ingredients.map(ing => {
      const theo = theoreticalMap[ing.id];
      const act = actualMap[ing.id];

      const theoreticalQty = theo ? Math.round(theo.totalQty * 100) / 100 : 0;
      const actualQty = act ? Math.round(act.totalActualQty * 100) / 100 : 0;
      const productionQty = act ? Math.round(act.productionQty * 100) / 100 : 0;
      const lossQty = act ? Math.round(act.lossQty * 100) / 100 : 0;
      const adjustmentQty = act ? Math.round(act.adjustmentQty * 100) / 100 : 0;

      // Hitung takaran rata-rata per porsi
      let avgQtyPerServing = 0;
      if (ing.recipes && ing.recipes.length > 0) {
        const sumQty = ing.recipes.reduce((sum, r) => sum + r.qtyPerServing, 0);
        avgQtyPerServing = sumQty / ing.recipes.length;
      }
      if (theo && theo.portionCount > 0 && theo.totalQty > 0) {
        avgQtyPerServing = theo.totalQty / theo.portionCount;
      }

      // Hitung Selisih (Variance)
      const varianceQty = Math.round((actualQty - theoreticalQty) * 100) / 100;
      const varianceCost = Math.round(varianceQty * ing.buyPrice);
      const theoreticalCost = Math.round(theoreticalQty * ing.buyPrice);
      const actualCost = Math.round(actualQty * ing.buyPrice);

      // Hitung Efisiensi / Akurasi Yield
      let efficiencyRate = 100;
      let status = 'Sempurna';
      let statusType: 'PERFECT' | 'WARNING' | 'OVER_PORTION' | 'UNDER_PORTION' | 'INACTIVE' = 'PERFECT';
      let recommendation = 'Takaran dapur sangat presisi & disiplin sesuai standar SOP.';

      if (actualQty === 0 && theoreticalQty === 0) {
        status = 'Tidak Ada Aktivitas';
        statusType = 'INACTIVE';
        efficiencyRate = 100;
        recommendation = 'Belum ada konsumsi atau penjualan menu terkait pada periode ini.';
      } else if (actualQty > 0 && theoreticalQty === 0) {
        efficiencyRate = 0;
        status = 'Loss / Tanpa Penjualan';
        statusType = 'OVER_PORTION';
        recommendation = 'Bahan terpotong/rusak namun tidak ada pesanan menu kasir yang tercatat.';
      } else if (actualQty > 0) {
        efficiencyRate = Math.round((theoreticalQty / actualQty) * 1000) / 10;
        
        if (efficiencyRate >= 98 && efficiencyRate <= 102) {
          status = 'Presisi (Sesuai Standar)';
          statusType = 'PERFECT';
          recommendation = 'Porsi saji sangat akurat dan konsisten dengan target resep.';
          perfectCount++;
        } else if (efficiencyRate >= 90 && efficiencyRate < 98) {
          status = 'Toleransi Wajar';
          statusType = 'WARNING';
          recommendation = 'Selisih kecil (<10%), wajar karena sisa wadah, busa, atau susut pemotongan (trimming).';
          warningCount++;
        } else if (efficiencyRate < 90) {
          status = 'Pemborosan / Over-Portion';
          statusType = 'OVER_PORTION';
          recommendation = 'Takaran porsi terindikasi berlebih atau terdapat bahan tumpah/bocor yang belum dicatat.';
          criticalCount++;
        } else if (efficiencyRate > 102) {
          status = 'Takaran Terlalu Sedikit';
          statusType = 'UNDER_PORTION';
          recommendation = 'Takaran bahan lebih hemat dari resep standar. Waspada keluhan rasa terlalu encer/kurang.';
          warningCount++;
        }
      } else {
        efficiencyRate = 100;
        status = 'Presisi (Sesuai Standar)';
        statusType = 'PERFECT';
        perfectCount++;
      }

      // Hitung Porsi Miss
      const missPortions = avgQtyPerServing > 0 ? Math.round((varianceQty / avgQtyPerServing) * 10) / 10 : 0;

      // Akumulasi Finansial
      totalTheoreticalCost += theoreticalCost;
      totalActualCost += actualCost;
      if (varianceCost > 0) {
        totalVarianceCost += varianceCost;
      }
      if (missPortions > 0) {
        totalMissPortions += missPortions;
      }

      // Klasifikasi Bahan Utama (Key Ingredient / High Impact)
      const isKeyIngredient = ing.buyPrice >= 50 || ing.category === 'FOOD' || ing.category === 'DRINK';

      return {
        id: ing.id,
        name: ing.name,
        category: ing.category,
        subCategory: ing.subCategory,
        unit: ing.unit,
        buyPrice: ing.buyPrice,
        isKeyIngredient,
        theoreticalQty,
        actualQty,
        productionQty,
        lossQty,
        adjustmentQty,
        varianceQty,
        varianceCost,
        theoreticalCost,
        actualCost,
        efficiencyRate,
        status,
        statusType,
        recommendation,
        avgQtyPerServing: Math.round(avgQtyPerServing * 100) / 100,
        missPortions,
        relatedProducts: theo ? Object.values(theo.products) : (ing.recipes ? ing.recipes.map(r => ({
          name: r.product.name,
          portionsSold: 0,
          qtyPerServing: r.qtyPerServing,
          unit: ing.unit
        })) : [])
      };
    });

    // Filter scope jika diminta KEY_ONLY
    const filteredItems = scope === 'KEY_ONLY' ? items.filter(i => i.isKeyIngredient) : items;

    // Hitung Skor Akumulasi Toko (Cost-Weighted Store Efficiency)
    const storeEfficiencyRate = totalActualCost > 0 
      ? Math.min(100, Math.round((totalTheoreticalCost / totalActualCost) * 1000) / 10)
      : 100;

    res.json({
      summary: {
        startDate: dStart.toISOString(),
        endDate: dEnd.toISOString(),
        storeEfficiencyRate,
        totalTheoreticalCost,
        totalActualCost,
        totalVarianceCost,
        totalMissPortions: Math.round(totalMissPortions * 10) / 10,
        totalActiveIngredients: items.filter(i => i.statusType !== 'INACTIVE').length,
        perfectCount,
        warningCount,
        criticalCount
      },
      items: filteredItems
    });
  } catch (error) {
    console.error('Error yield analytics:', error);
    res.status(500).json({ error: 'Gagal menganalisis efisiensi & yield bahan' });
  }
});

// GET Riwayat Mutasi & Distribusi Stok
router.get('/stock-movements', authenticateToken, requirePermission(['reports.view', 'analytics.view', 'inventory.adjust']), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const { ingredientId, type, date, startDate, endDate, limit = 200 } = req.query;
    const where: any = {
      OR: [
        { tenantId },
        { ingredient: { tenantId } }
      ]
    };
    if (ingredientId && ingredientId !== 'ALL') where.ingredientId = Number(ingredientId);
    if (type && type !== 'ALL') where.type = type as string;

    if (startDate && endDate) {
      const dStart = new Date(startDate as string);
      dStart.setHours(0, 0, 0, 0);
      const dEnd = new Date(endDate as string);
      dEnd.setHours(23, 59, 59, 999);
      where.createdAt = { gte: dStart, lte: dEnd };
    } else if (date) {
      const dStart = new Date(date as string);
      dStart.setHours(0, 0, 0, 0);
      const dEnd = new Date(date as string);
      dEnd.setHours(23, 59, 59, 999);
      where.createdAt = { gte: dStart, lte: dEnd };
    }

    const movements = await prisma.ingredientLog.findMany({
      where,
      include: {
        ingredient: { select: { id: true, name: true, unit: true, buyPrice: true, category: true, stock: true } },
        user: { select: { id: true, name: true } }
      },
      orderBy: { createdAt: 'desc' },
      take: Number(limit)
    });

    res.json(movements);
  } catch (error) {
    console.error('Error fetching stock movements:', error);
    res.status(500).json({ error: 'Gagal mengambil riwayat mutasi stok' });
  }
});

// GET /api/ingredients/analytics/daily-usage
router.get('/analytics/daily-usage', authenticateToken, requirePermission(['reports.view', 'analytics.view', 'inventory.adjust']), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const { startDate, endDate, category, type } = req.query;

    let dateFilter: any = {};
    if (startDate && endDate) {
      const s = new Date(startDate as string);
      const e = new Date(endDate as string);
      if (!isNaN(s.getTime()) && !isNaN(e.getTime())) {
        dateFilter = {
          gte: s,
          lte: e
        };
      }
    } else {
      const now = new Date();
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
      const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
      dateFilter = {
        gte: startOfDay,
        lte: endOfDay
      };
    }

    let typeWhere: any = { in: ['Produksi', 'Rusak', 'Penyesuaian'] };
    if (type && type !== 'ALL') {
      typeWhere = type as string;
    }

    const logs = await prisma.ingredientLog.findMany({
      where: {
        OR: [
          { tenantId },
          { ingredient: { tenantId } }
        ],
        createdAt: dateFilter,
        type: typeWhere,
        change: { lt: 0 }
      },
      include: {
        ingredient: {
          include: { supplier: true }
        },
        user: {
          select: { id: true, name: true, role: true }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    const orders = await prisma.order.findMany({
      where: {
        tenantId,
        createdAt: dateFilter,
        status: 'Paid'
      },
      select: { total: true }
    });
    const totalRevenue = orders.reduce((sum, o) => sum + (o.total || 0), 0);

    const usageMap: Record<number, {
      ingredientId: number;
      name: string;
      category: string;
      subCategory: string | null;
      unit: string;
      buyPrice: number;
      currentStock: number;
      minStock: number;
      supplierName: string;
      totalQtyUsed: number;
      productionQty: number;
      lossQty: number;
      adjustmentQty: number;
      totalCost: number;
      lossCost: number;
      eventCount: number;
    }> = {};

    logs.forEach(log => {
      const ing = log.ingredient;
      if (!ing) return;

      const ingCategory = (ing as any).category || 'FOOD';
      if (category && category !== 'ALL' && ingCategory !== category) {
        return;
      }

      const qty = Math.abs(log.change);
      const cost = qty * (ing.buyPrice || 0);

      if (!usageMap[ing.id]) {
        usageMap[ing.id] = {
          ingredientId: ing.id,
          name: ing.name,
          category: ingCategory,
          subCategory: (ing as any).subCategory || null,
          unit: ing.unit,
          buyPrice: ing.buyPrice,
          currentStock: ing.stock,
          minStock: ing.minStock,
          supplierName: ing.supplier?.name || 'Tanpa Supplier',
          totalQtyUsed: 0,
          productionQty: 0,
          lossQty: 0,
          adjustmentQty: 0,
          totalCost: 0,
          lossCost: 0,
          eventCount: 0
        };
      }

      usageMap[ing.id].totalQtyUsed += qty;
      usageMap[ing.id].totalCost += cost;
      usageMap[ing.id].eventCount += 1;

      if (log.type === 'Produksi') {
        usageMap[ing.id].productionQty += qty;
      } else if (log.type === 'Rusak') {
        usageMap[ing.id].lossQty += qty;
        usageMap[ing.id].lossCost += cost;
      } else {
        usageMap[ing.id].adjustmentQty += qty;
      }
    });

    const items = Object.values(usageMap).sort((a, b) => b.totalCost - a.totalCost);

    const totalCostUsage = items.reduce((sum, item) => sum + item.totalCost, 0);
    const totalLossCost = items.reduce((sum, item) => sum + item.lossCost, 0);
    const totalProductionCost = totalCostUsage - totalLossCost;
    const foodCostRatio = totalRevenue > 0 ? Math.round((totalCostUsage / totalRevenue) * 1000) / 10 : 0;

    const foodCost = items.filter(i => i.category === 'FOOD').reduce((sum, i) => sum + i.totalCost, 0);
    const drinkCost = items.filter(i => i.category === 'DRINK').reduce((sum, i) => sum + i.totalCost, 0);
    const packagingCost = items.filter(i => i.category === 'PACKAGING').reduce((sum, i) => sum + i.totalCost, 0);

    const summary = {
      totalCostUsage,
      totalProductionCost,
      totalLossCost,
      totalRevenue,
      foodCostRatio,
      totalActiveIngredientsUsed: items.length,
      foodCost,
      drinkCost,
      packagingCost,
      topIngredients: items.slice(0, 5)
    };

    res.json({
      summary,
      items,
      logs: logs.slice(0, 100)
    });
  } catch (error) {
    console.error('Error fetching daily usage analytics:', error);
    res.status(500).json({ error: 'Gagal mengambil analisis penggunaan bahan baku harian' });
  }
});

// DELETE ingredient (hanya jika tidak ada resep aktif) — Admin only
router.delete('/:id', authenticateToken, requireRole('Admin', 'Owner', 'OWNER', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const { id } = req.params;

    const ing = await prisma.ingredient.findFirst({
      where: { id: Number(id), tenantId }
    });
    if (!ing) {
      return res.status(404).json({ error: 'Bahan baku tidak ditemukan atau Anda tidak memiliki akses' });
    }

    const recipeCount = await prisma.recipeItem.count({ where: { ingredientId: Number(id) } });
    if (recipeCount > 0) {
      return res.status(400).json({ error: 'Bahan baku ini masih digunakan dalam resep menu. Hapus resep terkait terlebih dahulu.' });
    }
    await prisma.ingredient.delete({ where: { id: Number(id) } });
    res.json({ message: 'Bahan baku berhasil dihapus' });
  } catch (error) {
    res.status(500).json({ error: 'Gagal menghapus bahan baku' });
  }
});

// POST restock / adjust stok bahan baku — Admin only (Dapur harus pakai loss/waste, bukan adjust bebas)
router.post('/:id/adjust', authenticateToken, requireRole('Admin', 'Owner', 'OWNER', 'ADMIN'), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const { id } = req.params;
    const { change, type, description, newBuyPrice, costingMethod = 'WAC' } = req.body;
    // type: 'Restock' | 'Penyesuaian' | 'Rusak'
    const amount = Number(change);
    if (isNaN(amount) || amount === 0) {
      return res.status(400).json({ error: 'Jumlah perubahan stok tidak valid' });
    }

    const updated = await prisma.$transaction(async (tx) => {
      const current = await tx.ingredient.findFirst({
        where: { id: Number(id), tenantId }
      });
      if (!current) throw new Error('Bahan baku tidak ditemukan atau Anda tidak memiliki akses');

      let nextBuyPrice = current.buyPrice;
      if (type === 'Restock' && newBuyPrice !== undefined && newBuyPrice !== null && costingMethod !== 'KEEP') {
        const incomingPrice = Number(newBuyPrice);
        if (!isNaN(incomingPrice) && incomingPrice > 0) {
          if (costingMethod === 'LATEST') {
            nextBuyPrice = Number(incomingPrice.toFixed(2));
          } else {
            // Default WAC (Weighted Average Costing)
            const currentStock = Math.max(0, current.stock);
            const totalStock = currentStock + amount;
            if (totalStock > 0) {
              const rawWac = ((currentStock * current.buyPrice) + (amount * incomingPrice)) / totalStock;
              nextBuyPrice = Number(rawWac.toFixed(2));
            } else {
              nextBuyPrice = Number(incomingPrice.toFixed(2));
            }
          }
        }
      }

      const ingredient = await tx.ingredient.update({
        where: { id: Number(id) },
        data: { 
          stock: { increment: amount },
          buyPrice: nextBuyPrice
        }
      });

      let priceNote = '';
      if (nextBuyPrice !== current.buyPrice) {
        const diff = nextBuyPrice - current.buyPrice;
        const pct = current.buyPrice > 0 ? Math.abs(Number(((diff / current.buyPrice) * 100).toFixed(1))) : 100;
        priceNote = diff > 0 
          ? ` [🔺 HPP Naik +${pct}%: Rp ${current.buyPrice.toLocaleString('id-ID')} ➔ Rp ${nextBuyPrice.toLocaleString('id-ID')}/${current.unit}]`
          : ` [🔻 HPP Turun -${pct}%: Rp ${current.buyPrice.toLocaleString('id-ID')} ➔ Rp ${nextBuyPrice.toLocaleString('id-ID')}/${current.unit}]`;
      }

      await tx.ingredientLog.create({
        data: {
          tenantId,
          ingredientId: Number(id),
          change: amount,
          type: type || 'Penyesuaian',
          description: (description || 'Penyesuaian stok') + priceNote,
          userId: (req as any).user?.id || null
        }
      });
      return ingredient;
    });

    // Auto-sync real-time sold out menu status across Kasir & QR Dine-In
    await syncMenuSoldOutStatus(prisma, tenantId);

    res.json(updated);
  } catch (error: any) {
    console.error(error);
    res.status(500).json({ error: error.message || 'Gagal menyesuaikan stok bahan baku' });
  }
});

// GET ingredient stock logs
router.get('/:id/logs', authenticateToken, requirePermission(['reports.view', 'analytics.view', 'inventory.adjust']), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    const { id } = req.params;

    const ing = await prisma.ingredient.findFirst({
      where: { id: Number(id), tenantId }
    });
    if (!ing) {
      return res.status(404).json({ error: 'Bahan baku tidak ditemukan atau Anda tidak memiliki akses' });
    }

    const logs = await prisma.ingredientLog.findMany({
      where: {
        ingredientId: Number(id),
        OR: [
          { tenantId },
          { ingredient: { tenantId } }
        ]
      },
      orderBy: { createdAt: 'desc' },
      take: 50
    });
    res.json(logs);
  } catch (error) {
    res.status(500).json({ error: 'Gagal mengambil riwayat stok' });
  }
});

/**
 * GET /api/ingredients/starter-pack-preview
 * Pratinjau daftar bahan baku starter pack berdasarkan vertikal (CAFE, BAKERY, LAUNDRY)
 */
router.get('/starter-pack-preview', async (req: Request, res: Response) => {
  try {
    const vertical = ((req.query.vertical as string) || 'CAFE').toUpperCase() as 'CAFE' | 'BAKERY' | 'LAUNDRY';
    const pack = STARTER_PACKS_BY_VERTICAL[vertical] || STARTER_PACKS_BY_VERTICAL.CAFE;
    return res.json({
      success: true,
      vertical: pack.id,
      name: pack.name,
      tagline: pack.tagline,
      icon: pack.icon,
      badgeColor: pack.badgeColor,
      items: pack.items
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Gagal memuat pratinjau starter pack' });
  }
});

/**
 * POST /api/ingredients/apply-starter-pack
 * Terapkan starter pack bahan baku ke database tenant (stok awal = 0)
 * Double-key security & anti-duplikasi
 */
router.post('/apply-starter-pack', authenticateToken, requireRole(...INGREDIENT_ADMIN_ROLES), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak ditemukan' });
    }

    const { vertical = 'CAFE', selectedItemNames } = req.body;
    const vKey = (String(vertical).toUpperCase()) as 'CAFE' | 'BAKERY' | 'LAUNDRY';
    const pack = STARTER_PACKS_BY_VERTICAL[vKey];

    if (!pack) {
      return res.status(400).json({ error: 'Vertikal tidak valid. Pilihan: CAFE, BAKERY, LAUNDRY' });
    }

    // Ambil bahan baku yang sudah ada di tenant agar tidak duplikat
    const existing = await prisma.ingredient.findMany({
      where: { tenantId, deletedAt: null },
      select: { name: true }
    });
    const existingNames = new Set(existing.map(e => e.name.trim().toLowerCase()));

    // Filter item yang akan dimasukkan
    let targetItems = pack.items;
    if (Array.isArray(selectedItemNames) && selectedItemNames.length > 0) {
      const selectedSet = new Set(selectedItemNames.map((s: string) => s.trim().toLowerCase()));
      targetItems = targetItems.filter(item => selectedSet.has(item.name.trim().toLowerCase()));
    }

    // Hanya masukkan item yang belum pernah ada
    const itemsToInsert = targetItems
      .filter(item => !existingNames.has(item.name.trim().toLowerCase()))
      .map(item => ({
        tenantId,
        name: item.name,
        category: item.category,
        subCategory: item.subCategory,
        unit: item.unit,
        stock: 0, // ALWAYS 0
        warehouseStock: 0, // ALWAYS 0
        minStock: item.minStock || 0,
        buyPrice: 0, // ALWAYS 0
        purchaseUnit: item.purchaseUnit,
        conversionRatio: item.conversionRatio || 1
      }));

    if (itemsToInsert.length === 0) {
      return res.json({
        success: true,
        message: 'Seluruh bahan baku dari paket ini sudah ada di inventori Anda.',
        insertedCount: 0,
        skippedCount: targetItems.length
      });
    }

    await prisma.ingredient.createMany({
      data: itemsToInsert
    });

    // Ambil daftar bahan baku aktif terbaru untuk sinkronisasi
    const allIngredients = await prisma.ingredient.findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { createdAt: 'desc' }
    });

    // Real-time emit ke tenant
    emitToTenant(tenantId, 'ingredient:bulk_created', {
      count: itemsToInsert.length,
      vertical: vKey
    });

    return res.json({
      success: true,
      message: `Berhasil menambahkan ${itemsToInsert.length} bahan baku baru (Stok 0) ke inventori Anda!`,
      insertedCount: itemsToInsert.length,
      skippedCount: targetItems.length - itemsToInsert.length,
      ingredients: allIngredients
    });
  } catch (error: any) {
    console.error('[Apply Starter Pack Error]', error);
    return res.status(500).json({ error: error.message || 'Gagal menerapkan starter pack bahan baku' });
  }
});

export default router;
