import prisma from '../db';
import { Router, Request, Response } from 'express';
import { authenticateToken, requirePermission } from '../middlewares/authMiddleware';
import { requireQuota } from '../middlewares/quotaMiddleware';
import { AuditLogger } from '../services/AuditLogger';
import { ImageCacheService } from '../services/ImageCacheService';
import { cacheService } from '../services/CacheService';
import { verifyTableQrToken } from '../utils/publicTokens';
import { escapeCsvCell, parseCsvToObjects, MAX_CSV_IMPORT_ROWS } from '../utils/csvSafe';
import { QuotaService } from '../services/QuotaService';

const router = Router();

// POST /api/products/cache-images - Trigger background caching of AI images to local server disk
router.post('/cache-images', authenticateToken, requirePermission('products.manage'), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).user?.tenantId;
    // Trigger in background
    ImageCacheService.cacheProductImages(tenantId);
    return res.json({ message: 'Proses penyimpanan gambar AI ke server lokal sedang berjalan di background.' });
  } catch (err: any) {
    return res.status(500).json({ error: 'Gagal menjalankan pemprosesan gambar' });
  }
});

// POST /api/products/generate-missing-barcodes - Auto-generate barcodes for products without barcode
router.post('/generate-missing-barcodes', authenticateToken, requirePermission('products.manage'), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia.', code: 'MISSING_TENANT_CONTEXT' });
    }

    const { productIds, forceRegenerate } = req.body || {};

    const whereCondition: any = {
      tenantId,
      deletedAt: null
    };

    if (!forceRegenerate) {
      whereCondition.OR = [
        { barcode: null },
        { barcode: '' }
      ];
    }

    if (Array.isArray(productIds) && productIds.length > 0) {
      whereCondition.id = { in: productIds.map(Number) };
    }

    const missingProducts = await prisma.product.findMany({
      where: whereCondition,
      select: { id: true, name: true }
    });

    if (missingProducts.length === 0) {
      return res.json({ message: 'Semua produk sudah memiliki barcode.', updatedCount: 0, products: [] });
    }

    // Generate unique 12-digit barcode for each product: "200" + 9 random digits
    const updatedProducts: any[] = [];
    for (const prod of missingProducts) {
      let uniqueBarcode = '';
      let exists = true;
      let attempts = 0;
      while (exists && attempts < 10) {
        attempts++;
        const randomDigits = Math.floor(100000000 + Math.random() * 900000000).toString();
        uniqueBarcode = `200${randomDigits}`;
        const duplicate = await prisma.product.findFirst({
          where: { tenantId, barcode: uniqueBarcode }
        });
        if (!duplicate) exists = false;
      }

      const updated = await prisma.product.update({
        where: { id: prod.id },
        data: { barcode: uniqueBarcode },
        include: { category: true, subCategory: true }
      });
      updatedProducts.push(updated);
    }

    // Invalidate tenant cache
    await cacheService.bumpTenantCatalogVersion(tenantId);

    return res.json({
      message: `Berhasil membuat barcode otomatis untuk ${updatedProducts.length} produk.`,
      updatedCount: updatedProducts.length,
      products: updatedProducts
    });
  } catch (error: any) {
    console.error('Error generating barcodes:', error);
    return res.status(500).json({ error: error.message || 'Gagal generate barcode' });
  }
});

// Get all products (Public - for Dine-In customers — strict whitelist tanpa HPP/buyPrice/resep/stok bahan baku)
router.get('/public', async (req: Request, res: Response) => {
  try {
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
    const tableId = (req.query.tableId as string) || (verifiedToken ? String(verifiedToken.tableId) : '');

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

    // Jika tableId disertakan, WAJIB verifikasi kecocokan tableId <-> tenantId (anti enumerasi lintas tenant)
    if (tableId) {
      const numTableId = Number(tableId);
      if (isNaN(numTableId) || numTableId <= 0) {
        return res.status(400).json({ error: 'ID meja tidak valid.' });
      }
      if (verifiedToken && verifiedToken.tableId !== numTableId) {
        return res.status(403).json({ error: 'Token QR tidak cocok dengan meja yang diminta.', code: 'TABLE_TOKEN_MISMATCH' });
      }
      const table = await prisma.table.findFirst({
        where: { id: numTableId, tenantId, deletedAt: null },
        select: { id: true, tenantId: true }
      });
      if (!table) {
        return res.status(404).json({ error: 'Meja tidak ditemukan pada restoran ini.' });
      }
    }

    // Pastikan tenant aktif
    const tenantInfo = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, status: true }
    });
    if (!tenantInfo || tenantInfo.status === 'SUSPENDED' || tenantInfo.status === 'INACTIVE') {
      return res.status(403).json({ error: 'Katalog publik restoran ini sedang tidak aktif.', code: 'TENANT_UNAVAILABLE' });
    }

    const whereCondition: any = {
      status: 'Aktif',
      deletedAt: null,
      tenantId
    };

    // Cek apakah tenant menggunakan ingredient tracking (Advanced Mode)
    const settings = await prisma.settings.findFirst({ where: { tenantId }, select: { ingredientTrackingEnabled: true } });
    const ingredientTrackingEnabled = settings?.ingredientTrackingEnabled ?? false;

    // Fast Cache Check — BYPASS cache jika ingredient tracking aktif agar stok real-time
    if (!ingredientTrackingEnabled) {
      const catalogVer = await cacheService.getTenantCatalogVersion(tenantId);
      const cacheKey = `cache:catalog:${tenantId}:v${catalogVer}:public:v2`;
      const cachedProducts = await cacheService.get<any[]>(cacheKey);
      if (cachedProducts) {
        return res.json(cachedProducts);
      }
    }

    // Ambil hanya kolom aman publik (dan resep secara internal untuk menghitung isAvailable/availablePortions tanpa diekspos)
    const products = await prisma.product.findMany({
      where: whereCondition,
      select: {
        id: true,
        name: true,
        sellPrice: true,
        imageUrl: true,
        categoryId: true,
        subCategoryId: true,
        stock: true,
        status: true,
        category: {
          select: {
            id: true,
            name: true,
            icon: true,
            sortOrder: true,
            stationTarget: true
          }
        },
        subCategory: {
          select: {
            id: true,
            name: true
          }
        },
        ...(ingredientTrackingEnabled ? {
          recipes: {
            select: {
              qtyPerServing: true,
              ingredient: {
                select: { stock: true }
              }
            }
          }
        } : {})
      },
      orderBy: { id: 'desc' }
    });

    // BOM (Bill of Materials) Availability Calculation (internal — TIDAK membocorkan resep atau stok bahan)
    const publicProducts = (products as any[]).map((product: any) => {
      let availablePortions = Math.max(0, Number(product.stock) || 0);

      if (ingredientTrackingEnabled && Array.isArray(product.recipes) && product.recipes.length > 0) {
        let minPortions = Infinity;
        for (const recipeItem of product.recipes) {
          const ingStock = Number(recipeItem?.ingredient?.stock ?? 0);
          const qtyPerServing = Number(recipeItem?.qtyPerServing ?? 0);
          if (qtyPerServing <= 0) continue;
          const possiblePortions = Math.floor(ingStock / qtyPerServing);
          if (possiblePortions < minPortions) {
            minPortions = possiblePortions;
          }
        }
        availablePortions = minPortions === Infinity ? availablePortions : Math.max(0, minPortions);
      }

      const isAvailable = availablePortions > 0;
      return {
        id: product.id,
        name: product.name,
        sellPrice: product.sellPrice,
        price: product.sellPrice,
        imageUrl: product.imageUrl || null,
        categoryId: product.categoryId,
        subCategoryId: product.subCategoryId,
        category: product.category || null,
        subCategory: product.subCategory || null,
        status: product.status,
        isSoldOut: !isAvailable,
        isAvailable,
        availablePortions
      };
    });

    if (!ingredientTrackingEnabled) {
      const catalogVer = await cacheService.getTenantCatalogVersion(tenantId);
      const cacheKey = `cache:catalog:${tenantId}:v${catalogVer}:public:v2`;
      await cacheService.set(cacheKey, publicProducts, 1800);
    }

    res.json(publicProducts);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch products' });
  }
});


// Get all products (Scoped to active tenant)
router.get('/', authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = user?.tenantId;
    const isPlatformAdmin = Boolean(user?.isPlatformAdmin);
    const isAll = req.query.all === 'true' && isPlatformAdmin;
    if (!tenantId && !isAll) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }
    const whereCondition: any = {
      deletedAt: null
    };
    if (!isAll) {
      whereCondition.tenantId = tenantId;
    }

    const products = await prisma.product.findMany({
      where: whereCondition,
      include: {
        category: true,
        subCategory: true,
        productUoms: { orderBy: { conversionRatio: 'asc' } },
        priceTiers: { orderBy: { minQty: 'asc' } },
        recipes: {
          include: {
            ingredient: {
              select: { id: true, name: true, unit: true, buyPrice: true, stock: true }
            }
          }
        }
      },
      orderBy: { id: 'desc' }
    });

    // BOM (Bill of Materials) Availability Calculation untuk POS / Kasir
    const enrichedProducts = (products as any[]).map((product: any) => {
      const hasRecipes = Array.isArray(product.recipes) && product.recipes.length > 0;
      if (!hasRecipes) {
        return {
          ...product,
          hasRecipe: false,
          availablePortions: Number(product.stock || 0),
          ingredientShortage: null,
          isAvailable: Number(product.stock || 0) > 0
        };
      }

      // Hitung kapasitas porsi dari stok bahan baku
      let minPortions = Infinity;
      let bottleneckIngredient: string | null = null;

      for (const recipeItem of product.recipes) {
        const ing = recipeItem.ingredient;
        const requiredQty = Number(recipeItem.qtyPerServing || 0);
        if (!ing || requiredQty <= 0) continue;

        const ingStock = Number(ing.stock || 0);
        const possiblePortions = Math.floor(ingStock / requiredQty);

        if (possiblePortions < minPortions) {
          minPortions = possiblePortions;
          bottleneckIngredient = possiblePortions <= 0
            ? `${ing.name} (stok: ${ingStock} ${ing.unit || 'gram'})`
            : `${ing.name} (sisa ${ingStock} ${ing.unit || 'gram'}, cukup ${possiblePortions} porsi)`;
        }
      }

      const availablePortions = minPortions === Infinity ? Number(product.stock || 0) : Math.max(0, minPortions);

      return {
        ...product,
        hasRecipe: true,
        availablePortions,
        ingredientShortage: availablePortions <= 0 ? bottleneckIngredient : null,
        isAvailable: availablePortions > 0
      };
    });

    res.json(enrichedProducts);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch products' });
  }
});

// GET /api/products/export-csv — Ekspor mandiri katalog menu/produk tenant dalam format CSV
router.get('/export-csv', authenticateToken, requirePermission(['products.manage', 'reports.export', 'products.view']), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }

    const products = await prisma.product.findMany({
      where: { tenantId, deletedAt: null },
      include: { category: true, subCategory: true },
      orderBy: { name: 'asc' }
    });

    const headers = ['name', 'category', 'stationTarget', 'barcode', 'buyPrice', 'sellPrice', 'stock', 'minStock', 'status'];
    const lines = [headers.join(',')];
    for (const p of products) {
      lines.push([
        escapeCsvCell(p.name),
        escapeCsvCell(p.category?.name || 'Umum'),
        escapeCsvCell(p.category?.stationTarget || p.category?.printerTarget || 'KITCHEN'),
        escapeCsvCell(p.barcode || ''),
        escapeCsvCell(p.buyPrice),
        escapeCsvCell(p.sellPrice),
        escapeCsvCell(p.stock),
        escapeCsvCell(p.minStock),
        escapeCsvCell(p.status)
      ].join(','));
    }

    const csvContent = lines.join('\n');
    if (req.query.format === 'json') {
      return res.json({ success: true, count: products.length, csv: csvContent, rows: products });
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="menu_products_${tenantId}.csv"`);
    return res.send(csvContent);
  } catch (error: any) {
    console.error('[Products Export CSV Error]', error);
    return res.status(500).json({ error: error.message || 'Gagal mengekspor CSV menu produk' });
  }
});

// POST /api/products/import-csv — Impor mandiri menu/produk dari CSV (RFC-4180, maks 500 baris, terproteksi kuota produk)
router.post('/import-csv', authenticateToken, requirePermission('products.manage'), requireQuota('product'), async (req: Request, res: Response) => {
  try {
    const authUser = (req as any).user;
    const tenantId = authUser?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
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

    // Validasi kuota produk agar bulk CSV import tidak dapat melampaui batas paket
    if (!authUser?.isPlatformAdmin) {
      const usage = await QuotaService.getInstance().getUsageAndLimits(tenantId);
      const maxProducts = usage.quotas.products.max;
      const existingProducts = await prisma.product.findMany({
        where: { tenantId, deletedAt: null },
        select: { name: true, barcode: true }
      });
      const existingNames = new Set(existingProducts.map(p => p.name.toLowerCase()));
      const existingBarcodes = new Set(existingProducts.map(p => p.barcode).filter(Boolean));
      const newProductCount = parsedRows.filter((r: any) => {
        const nm = String(r.name || r.nama || r['nama menu'] || r['nama produk'] || '').trim();
        if (!nm) return false;
        const bc = r.barcode && String(r.barcode).trim() !== '' ? String(r.barcode).trim() : null;
        return !existingNames.has(nm.toLowerCase()) && !(bc && existingBarcodes.has(bc));
      }).length;
      if (maxProducts > 0 && usage.quotas.products.used + newProductCount > maxProducts) {
        return res.status(403).json({
          error: `Impor ini menambahkan ${newProductCount} produk baru yang melebihi kuota maksimal paket Anda (${maxProducts} produk, terpakai ${usage.quotas.products.used}).`,
          code: 'QUOTA_EXCEEDED'
        });
      }
    }

    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    await prisma.$transaction(async (tx) => {
      const categoryCache = new Map<string, number>();

      for (const r of parsedRows) {
        const rawName = r.name || r.nama || r['nama menu'] || r['nama produk'];
        if (!rawName || !String(rawName).trim()) {
          skippedCount++;
          continue;
        }
        const cleanName = String(rawName).trim();
        const catName = String(r.category || r.kategori || 'Menu Utama').trim();
        const rawStation = String(r.stationtarget || r.stationTarget || r.printertarget || r.printerTarget || (catName.toLowerCase().includes('minum') || catName.toLowerCase().includes('kopi') ? 'BAR' : 'KITCHEN')).trim().toUpperCase();
        const stationTarget = rawStation === 'BAR' ? 'BAR' : rawStation === 'NONE' ? 'NONE' : 'KITCHEN';

        let categoryId = categoryCache.get(catName.toLowerCase());
        if (!categoryId) {
          let existingCat = await tx.category.findFirst({
            where: { tenantId, name: catName, parentId: null, deletedAt: null }
          });
          if (!existingCat) {
            existingCat = await tx.category.create({
              data: {
                tenantId,
                name: catName,
                printerTarget: stationTarget,
                stationTarget
              }
            });
          }
          categoryId = existingCat.id;
          categoryCache.set(catName.toLowerCase(), categoryId);
        }

        const barcode = r.barcode && String(r.barcode).trim() !== '' ? String(r.barcode).trim() : null;
        const buyPrice = Math.max(0, Number(r.buyprice ?? r.buyPrice ?? r['harga modal'] ?? r['harga beli'] ?? 0) || 0);
        const sellPrice = Math.max(0, Number(r.sellprice ?? r.sellPrice ?? r.price ?? r.harga ?? r['harga jual'] ?? 0) || 0);
        const stock = Math.max(0, Number(r.stock ?? r.stok ?? 0) || 0);
        const minStock = Math.max(0, Number(r.minstock ?? r.minStock ?? 1) || 1);
        const status = String(r.status || 'Aktif').trim() || 'Aktif';

        const existingProd = await tx.product.findFirst({
          where: {
            tenantId,
            deletedAt: null,
            OR: [
              { name: cleanName },
              ...(barcode ? [{ barcode }] : [])
            ]
          }
        });

        if (existingProd) {
          if (updateExisting) {
            await tx.product.update({
              where: { id: existingProd.id },
              data: {
                name: cleanName,
                categoryId,
                barcode: barcode || existingProd.barcode,
                buyPrice,
                sellPrice,
                sellPriceRetail: sellPrice,
                stock,
                minStock,
                status
              }
            });
            updatedCount++;
          } else {
            skippedCount++;
          }
        } else {
          await tx.product.create({
            data: {
              tenantId,
              name: cleanName,
              categoryId,
              barcode,
              buyPrice,
              sellPrice,
              sellPriceRetail: sellPrice,
              stock,
              minStock,
              status
            }
          });
          createdCount++;
        }
      }
    });

    await cacheService.bumpTenantCatalogVersion(tenantId);

    return res.status(200).json({
      success: true,
      message: `Impor menu berhasil: ${createdCount} ditambahkan, ${updatedCount} diperbarui, ${skippedCount} dilewati.`,
      createdCount,
      updatedCount,
      skippedCount
    });
  } catch (error: any) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    console.error('[Products Import CSV Error]', error);
    return res.status(500).json({ error: error.message || 'Gagal mengimpor CSV menu produk' });
  }
});

// Create new product
router.post('/', authenticateToken, requirePermission('products.manage'), requireQuota('product'), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const tenantId = user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }
    const {
      barcode, name, categoryId, subCategoryId, buyPrice, sellPrice,
      sellPriceRetail, sellPriceMitra, sellPriceGrosir, minQtyGrosir,
      stock, minStock, imageUrl, status,
      // Bengkel spare part fields
      brand, vehicleType, storageLocation
    } = req.body;

    // Harmonize recipe & UOM payloads
    const rawRecipeItems = req.body.recipeItems !== undefined ? req.body.recipeItems : req.body.recipes;
    const rawUoms = req.body.productUoms !== undefined ? req.body.productUoms : req.body.uoms;

    // Normalize empty barcode to null (prevent unique constraint violation when multiple products have no barcode)
    const normalizedBarcode = barcode && String(barcode).trim() !== '' ? String(barcode).trim() : null;

    // Validasi keberadaan kategori milik tenant
    const validCategory = await prisma.category.findFirst({
      where: { id: Number(categoryId), tenantId, deletedAt: null }
    });
    if (!validCategory) {
      return res.status(400).json({ error: 'Kategori tidak valid atau tidak ditemukan pada tenant ini.' });
    }

    let validSubCategoryId: number | null = null;
    if (subCategoryId) {
      const validSubCategory = await prisma.category.findFirst({
        where: { id: Number(subCategoryId), tenantId, deletedAt: null }
      });
      if (!validSubCategory) {
        return res.status(400).json({ error: 'Sub-kategori tidak valid atau tidak ditemukan pada tenant ini.' });
      }
      validSubCategoryId = validSubCategory.id;
    }

    // Validasi nilai numerik tidak boleh negatif atau NaN
    const numericFieldChecks: Array<[string, any]> = [
      ['sellPrice', sellPrice],
      ['buyPrice', buyPrice],
      ['sellPriceRetail', sellPriceRetail],
      ['sellPriceMitra', sellPriceMitra],
      ['sellPriceGrosir', sellPriceGrosir],
      ['minQtyGrosir', minQtyGrosir],
      ['stock', stock],
      ['minStock', minStock]
    ];
    for (const [fieldName, rawVal] of numericFieldChecks) {
      if (rawVal !== undefined && rawVal !== null && rawVal !== '') {
        const parsed = Number(rawVal);
        if (!Number.isFinite(parsed) || parsed < 0) {
          return res.status(400).json({ error: `Nilai ${fieldName} tidak valid (harus berupa angka >= 0).`, code: 'INVALID_NUMERIC_VALUE' });
        }
      }
    }

    // Validasi kepemilikan setiap ingredientId & qtyPerServing > 0 pada tenant sebelum create
    if (rawRecipeItems && Array.isArray(rawRecipeItems) && rawRecipeItems.length > 0) {
      for (const r of rawRecipeItems) {
        const qps = Number(r?.qtyPerServing);
        if (!Number.isFinite(qps) || qps <= 0) {
          return res.status(400).json({ error: 'Takaran resep (qtyPerServing) harus lebih besar dari 0.', code: 'INVALID_RECIPE_QTY' });
        }
      }
      const ingredientIds = rawRecipeItems.map((r: any) => Number(r.ingredientId));
      const validIngredients = await prisma.ingredient.findMany({
        where: { id: { in: ingredientIds }, tenantId, deletedAt: null },
        select: { id: true }
      });
      const validIngredientIds = new Set(validIngredients.map(i => i.id));
      const invalidIngredient = ingredientIds.find(id => !validIngredientIds.has(id));
      if (invalidIngredient) {
        return res.status(400).json({ error: `Bahan baku ID ${invalidIngredient} tidak ditemukan pada tenant ini.`, code: 'INVALID_INGREDIENT_OWNERSHIP' });
      }
    }

    const effectiveSellPrice = Number(sellPrice ?? sellPriceRetail ?? 0);
    const effectiveRetail = sellPriceRetail !== undefined && sellPriceRetail !== null && sellPriceRetail !== ''
      ? Number(sellPriceRetail)
      : effectiveSellPrice;

    const product = await prisma.product.create({
      data: {
        tenantId,
        barcode: normalizedBarcode,
        name,
        categoryId: validCategory.id,
        subCategoryId: validSubCategoryId,
        buyPrice: Number(buyPrice) || 0,
        sellPrice: effectiveSellPrice,
        sellPriceRetail: effectiveRetail,
        sellPriceMitra: sellPriceMitra !== undefined && sellPriceMitra !== null && sellPriceMitra !== '' ? Number(sellPriceMitra) : null,
        sellPriceGrosir: sellPriceGrosir !== undefined && sellPriceGrosir !== null && sellPriceGrosir !== '' ? Number(sellPriceGrosir) : null,
        minQtyGrosir: minQtyGrosir !== undefined && minQtyGrosir !== null && minQtyGrosir !== '' ? Number(minQtyGrosir) : null,
        stock: Number(stock) || 0,
        minStock: Number(minStock) || 1,
        imageUrl,
        status: status || 'Aktif',
        // Bengkel spare part fields
        brand: brand || null,
        vehicleType: vehicleType || null,
        storageLocation: storageLocation || null,
        recipes: rawRecipeItems && Array.isArray(rawRecipeItems) && rawRecipeItems.length > 0 ? {
          create: rawRecipeItems.map((r: any) => ({
            tenantId,
            ingredientId: Number(r.ingredientId),
            qtyPerServing: Number(r.qtyPerServing)
          }))
        } : undefined,
        productUoms: rawUoms && Array.isArray(rawUoms) && rawUoms.length > 0 ? {
          create: rawUoms.map((u: any) => ({
            tenantId,
            unitName: String(u.unitName).trim().toUpperCase(),
            conversionRatio: Math.max(1, Number(u.conversionRatio)),
            barcode: u.barcode && String(u.barcode).trim() !== '' ? String(u.barcode).trim() : null,
            priceSell: Math.max(0, Number(u.priceSell)),
            isDefaultSale: Boolean(u.isDefaultSale)
          }))
        } : undefined
      },
      include: {
        category: true,
        subCategory: true,
        productUoms: { orderBy: { conversionRatio: 'asc' } },
        priceTiers: { orderBy: { minQty: 'asc' } },
        recipes: {
          include: {
            ingredient: {
              select: { id: true, name: true, unit: true, buyPrice: true, stock: true }
            }
          }
        }
      }
    });

    await AuditLogger.log({
      action: 'PRODUCT_CREATE',
      resource: 'PRODUCT',
      resourceId: String(product.id),
      description: `Menambahkan produk baru "${product.name}" (Rp ${product.sellPrice.toLocaleString('id-ID')}).`,
      newValue: { name: product.name, barcode: product.barcode, sellPrice: product.sellPrice, stock: product.stock },
      severity: 'INFO'
    }, req);

    // Invalidate tenant catalog cache
    await cacheService.bumpTenantCatalogVersion(tenantId);

    res.status(201).json(product);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to create product' });
  }
});

// Update product (Scoped to active tenant)
router.put('/:id', authenticateToken, requirePermission('products.manage'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const productId = Number(id);
    const user = (req as any).user;
    const tenantId = user?.tenantId;
    const isPlatformAdmin = Boolean(user?.isPlatformAdmin);
    if (!tenantId && !isPlatformAdmin) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }
    const {
      barcode, name, categoryId, subCategoryId, buyPrice, sellPrice,
      sellPriceRetail, sellPriceMitra, sellPriceGrosir, minQtyGrosir,
      stock, minStock, imageUrl, status,
      // Bengkel spare part fields
      brand, vehicleType, storageLocation
    } = req.body;

    // Harmonize recipe & UOM payloads (accept both recipeItems and recipes from client)
    const rawRecipeItems = req.body.recipeItems !== undefined ? req.body.recipeItems : req.body.recipes;
    const rawUoms = req.body.productUoms !== undefined ? req.body.productUoms : req.body.uoms;

    // Normalize empty barcode to null (prevent unique constraint violation when multiple products have no barcode)
    const normalizedBarcode = barcode && String(barcode).trim() !== '' ? String(barcode).trim() : null;

    const oldProduct = await prisma.product.findFirst({
      where: {
        id: productId,
        ...(isPlatformAdmin ? {} : { tenantId })
      }
    });

    if (!oldProduct) {
      return res.status(404).json({ error: 'Produk tidak ditemukan atau Anda tidak memiliki akses.' });
    }

    const targetTenantId = oldProduct.tenantId || tenantId;

    if (categoryId !== undefined) {
      const validCategory = await prisma.category.findFirst({
        where: { id: Number(categoryId), tenantId: targetTenantId, deletedAt: null }
      });
      if (!validCategory) {
        return res.status(400).json({ error: 'Kategori tidak valid atau tidak ditemukan pada tenant ini.' });
      }
    }

    if (subCategoryId !== undefined && subCategoryId !== null) {
      const validSubCategory = await prisma.category.findFirst({
        where: { id: Number(subCategoryId), tenantId: targetTenantId, deletedAt: null }
      });
      if (!validSubCategory) {
        return res.status(400).json({ error: 'Sub-kategori tidak valid atau tidak ditemukan pada tenant ini.' });
      }
    }

    // Validasi nilai numerik tidak boleh negatif atau NaN
    const numericUpdateChecks: Array<[string, any]> = [
      ['sellPrice', sellPrice],
      ['buyPrice', buyPrice],
      ['sellPriceRetail', sellPriceRetail],
      ['sellPriceMitra', sellPriceMitra],
      ['sellPriceGrosir', sellPriceGrosir],
      ['minQtyGrosir', minQtyGrosir],
      ['stock', stock],
      ['minStock', minStock]
    ];
    for (const [fieldName, rawVal] of numericUpdateChecks) {
      if (rawVal !== undefined && rawVal !== null && rawVal !== '') {
        const parsed = Number(rawVal);
        if (!Number.isFinite(parsed) || parsed < 0) {
          return res.status(400).json({ error: `Nilai ${fieldName} tidak valid (harus berupa angka >= 0).`, code: 'INVALID_NUMERIC_VALUE' });
        }
      }
    }

    // Validasi setiap ingredientId & qtyPerServing > 0 sebelum update resep
    if (rawRecipeItems !== undefined && Array.isArray(rawRecipeItems) && rawRecipeItems.length > 0) {
      for (const r of rawRecipeItems) {
        const qps = Number(r?.qtyPerServing);
        if (!Number.isFinite(qps) || qps <= 0) {
          return res.status(400).json({ error: 'Takaran resep (qtyPerServing) harus lebih besar dari 0.', code: 'INVALID_RECIPE_QTY' });
        }
      }
      const ingredientIds = rawRecipeItems.map((r: any) => Number(r.ingredientId));
      const validIngredients = await prisma.ingredient.findMany({
        where: { id: { in: ingredientIds }, tenantId: targetTenantId, deletedAt: null },
        select: { id: true }
      });
      const validIngredientIds = new Set(validIngredients.map(i => i.id));
      const invalidIngredient = ingredientIds.find(id => !validIngredientIds.has(id));
      if (invalidIngredient) {
        return res.status(400).json({ error: `Bahan baku ID ${invalidIngredient} tidak ditemukan pada tenant ini.`, code: 'INVALID_INGREDIENT_OWNERSHIP' });
      }
    }

    const effectiveSellPrice = sellPrice !== undefined ? Number(sellPrice) : (sellPriceRetail !== undefined ? Number(sellPriceRetail) : undefined);
    const effectiveRetail = sellPriceRetail !== undefined ? (sellPriceRetail ? Number(sellPriceRetail) : null) : (sellPrice !== undefined ? Number(sellPrice) : undefined);

    const product = await prisma.$transaction(async (tx) => {
      const p = await tx.product.update({
        where: { id: productId },
        data: {
          barcode: normalizedBarcode,
          name,
          categoryId: categoryId ? Number(categoryId) : undefined,
          subCategoryId: subCategoryId !== undefined ? (subCategoryId ? Number(subCategoryId) : null) : undefined,
          buyPrice: buyPrice !== undefined ? Number(buyPrice) : undefined,
          sellPrice: effectiveSellPrice,
          sellPriceRetail: effectiveRetail,
          sellPriceMitra: sellPriceMitra !== undefined ? (sellPriceMitra ? Number(sellPriceMitra) : null) : undefined,
          sellPriceGrosir: sellPriceGrosir !== undefined ? (sellPriceGrosir ? Number(sellPriceGrosir) : null) : undefined,
          minQtyGrosir: minQtyGrosir !== undefined ? (minQtyGrosir ? Number(minQtyGrosir) : null) : undefined,
          stock: stock !== undefined ? Number(stock) : undefined,
          minStock: minStock !== undefined ? Number(minStock) : undefined,
          imageUrl,
          status,
          // Bengkel spare part fields
          brand: brand !== undefined ? (brand || null) : undefined,
          vehicleType: vehicleType !== undefined ? (vehicleType || null) : undefined,
          storageLocation: storageLocation !== undefined ? (storageLocation || null) : undefined,
        }
      });

      // Update recipe items if provided
      if (rawRecipeItems !== undefined && Array.isArray(rawRecipeItems)) {
        await tx.recipeItem.deleteMany({ where: { productId } });
        if (rawRecipeItems.length > 0) {
          await tx.recipeItem.createMany({
            data: rawRecipeItems.map((r: any) => ({
              tenantId: targetTenantId,
              productId,
              ingredientId: Number(r.ingredientId),
              qtyPerServing: Number(r.qtyPerServing)
            }))
          });
        }
      }

      // Update product UOMs if provided
      if (rawUoms !== undefined && Array.isArray(rawUoms)) {
        await tx.productUOM.deleteMany({ where: { productId, tenantId: targetTenantId } });
        if (rawUoms.length > 0) {
          await tx.productUOM.createMany({
            data: rawUoms.map((u: any) => ({
              tenantId: targetTenantId,
              productId,
              unitName: String(u.unitName).trim().toUpperCase(),
              conversionRatio: Math.max(1, Number(u.conversionRatio)),
              barcode: u.barcode && String(u.barcode).trim() !== '' ? String(u.barcode).trim() : null,
              priceSell: Math.max(0, Number(u.priceSell)),
              isDefaultSale: Boolean(u.isDefaultSale)
            }))
          });
        }
      }

      return await tx.product.findUnique({
        where: { id: productId },
        include: {
          category: true,
          subCategory: true,
          productUoms: { orderBy: { conversionRatio: 'asc' } },
          priceTiers: { orderBy: { minQty: 'asc' } },
          recipes: {
            include: {
              ingredient: {
                select: { id: true, name: true, unit: true, buyPrice: true, stock: true }
              }
            }
          }
        }
      });
    });

    const isPriceChanged = oldProduct && sellPrice !== undefined && Number(oldProduct.sellPrice) !== Number(sellPrice);

    await AuditLogger.log({
      action: isPriceChanged ? 'PRICE_CHANGE' : 'PRODUCT_UPDATE',
      resource: 'PRODUCT',
      resourceId: String(id),
      description: isPriceChanged
        ? `Perubahan harga produk "${product?.name}": Rp ${oldProduct?.sellPrice?.toLocaleString('id-ID')} -> Rp ${Number(sellPrice).toLocaleString('id-ID')}`
        : `Update data produk "${product?.name}".`,
      oldValue: oldProduct ? { name: oldProduct.name, sellPrice: oldProduct.sellPrice, stock: oldProduct.stock, status: oldProduct.status } : null,
      newValue: product ? { name: product.name, sellPrice: product.sellPrice, stock: product.stock, status: product.status } : null,
      severity: isPriceChanged ? 'WARNING' : 'INFO'
    }, req);

    // Invalidate tenant catalog cache
    if (targetTenantId) {
      await cacheService.bumpTenantCatalogVersion(targetTenantId);
    }

    res.json(product);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to update product' });
  }
});

// Soft delete product (Move to Recycle Bin for 30 days)
router.delete('/:id', authenticateToken, requirePermission('products.manage'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const productId = Number(id);
    const user = (req as any).user;
    const tenantId = user?.tenantId;
    const isPlatformAdmin = Boolean(user?.isPlatformAdmin);
    if (!tenantId && !isPlatformAdmin) {
      return res.status(400).json({ error: 'Tenant context tidak tersedia. Silakan login ulang.', code: 'MISSING_TENANT_CONTEXT' });
    }

    const oldProduct = await prisma.product.findFirst({
      where: {
        id: productId,
        deletedAt: null,
        ...(isPlatformAdmin ? {} : { tenantId })
      }
    });

    if (!oldProduct) {
      return res.status(404).json({ error: 'Produk tidak ditemukan atau Anda tidak memiliki akses.' });
    }

    // Soft delete: set deletedAt timestamp so it can be restored within 30 days
    await prisma.product.update({
      where: { id: productId },
      data: { deletedAt: new Date() }
    });

    await AuditLogger.log({
      action: 'PRODUCT_SOFT_DELETE',
      resource: 'PRODUCT',
      resourceId: String(id),
      description: `Produk "${oldProduct.name}" dipindahkan ke Keranjang Sampah (Recycle Bin 30 hari).`,
      oldValue: { name: oldProduct.name, sellPrice: oldProduct.sellPrice, stock: oldProduct.stock },
      severity: 'WARNING'
    }, req);

    // Invalidate tenant catalog cache
    const targetTenantId = oldProduct.tenantId || tenantId;
    if (targetTenantId) {
      await cacheService.bumpTenantCatalogVersion(targetTenantId);
    }

    res.json({
      success: true,
      message: `Produk "${oldProduct.name}" dipindahkan ke Keranjang Sampah. Anda dapat memulihkannya dalam 30 hari.`
    });
  } catch (error: any) {
    console.error('Failed to soft delete product:', error);
    res.status(500).json({ error: error?.message || 'Gagal menghapus produk' });
  }
});

// ─── Retail / Toko Grosir: Multi-Satuan (ProductUOM) ─────────────────────────

// GET /api/products/:id/uoms - List all UOMs for a product
router.get('/:id/uoms', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).user?.tenantId;
    const productId = Number(req.params.id);
    if (!tenantId) return res.status(400).json({ error: 'Tenant context wajib disertakan.' });

    const product = await prisma.product.findFirst({
      where: { id: productId, tenantId, deletedAt: null }
    });
    if (!product) return res.status(404).json({ error: 'Produk tidak ditemukan.' });

    const uoms = await prisma.productUOM.findMany({
      where: { productId, tenantId },
      orderBy: { conversionRatio: 'asc' }
    });
    res.json(uoms);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Gagal mengambil data satuan.' });
  }
});

// POST /api/products/:id/uoms - Create or update UOM
router.post('/:id/uoms', authenticateToken, requirePermission('products.manage'), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).user?.tenantId;
    const productId = Number(req.params.id);
    const { unitName, conversionRatio, barcode, priceSell, isDefaultSale } = req.body;

    if (!tenantId) return res.status(400).json({ error: 'Tenant context wajib disertakan.' });
    if (!unitName || !conversionRatio || priceSell === undefined) {
      return res.status(400).json({ error: 'Nama satuan, rasio konversi, dan harga jual wajib diisi.' });
    }

    const product = await prisma.product.findFirst({
      where: { id: productId, tenantId, deletedAt: null }
    });
    if (!product) return res.status(404).json({ error: 'Produk tidak ditemukan.' });

    const cleanUnitName = String(unitName).trim().toUpperCase();
    const cleanRatio = Math.max(1, Number(conversionRatio));
    const cleanPrice = Math.max(0, Number(priceSell));
    const cleanBarcode = barcode && String(barcode).trim() !== '' ? String(barcode).trim() : null;

    const uom = await prisma.productUOM.upsert({
      where: {
        tenantId_productId_unitName: {
          tenantId,
          productId,
          unitName: cleanUnitName
        }
      },
      update: {
        conversionRatio: cleanRatio,
        barcode: cleanBarcode,
        priceSell: cleanPrice,
        isDefaultSale: Boolean(isDefaultSale)
      },
      create: {
        tenantId,
        productId,
        unitName: cleanUnitName,
        conversionRatio: cleanRatio,
        barcode: cleanBarcode,
        priceSell: cleanPrice,
        isDefaultSale: Boolean(isDefaultSale)
      }
    });

    await cacheService.bumpTenantCatalogVersion(tenantId);
    res.json(uom);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Gagal menyimpan satuan multi-UOM.' });
  }
});

// DELETE /api/products/:id/uoms/:uomId - Delete UOM
router.delete('/:id/uoms/:uomId', authenticateToken, requirePermission('products.manage'), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).user?.tenantId;
    const productId = Number(req.params.id);
    const uomId = String(req.params.uomId);

    if (!tenantId) return res.status(400).json({ error: 'Tenant context wajib disertakan.' });

    const existing = await prisma.productUOM.findFirst({
      where: { id: uomId, productId, tenantId }
    });
    if (!existing) return res.status(404).json({ error: 'Satuan tidak ditemukan.' });

    await prisma.productUOM.delete({ where: { id: uomId } });
    await cacheService.bumpTenantCatalogVersion(tenantId);

    res.json({ success: true, message: `Satuan ${existing.unitName} berhasil dihapus.` });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Gagal menghapus satuan.' });
  }
});

// ─── Retail / Toko Grosir: Harga Bertingkat (ProductPriceTier) ────────────────

// GET /api/products/:id/price-tiers - List tiers
router.get('/:id/price-tiers', authenticateToken, async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).user?.tenantId;
    const productId = Number(req.params.id);
    if (!tenantId) return res.status(400).json({ error: 'Tenant context wajib disertakan.' });

    const product = await prisma.product.findFirst({
      where: { id: productId, tenantId, deletedAt: null }
    });
    if (!product) return res.status(404).json({ error: 'Produk tidak ditemukan.' });

    const tiers = await prisma.productPriceTier.findMany({
      where: { productId, tenantId },
      orderBy: { minQty: 'asc' }
    });
    res.json(tiers);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Gagal mengambil data tier harga.' });
  }
});

// POST /api/products/:id/price-tiers - Create or update price tier
router.post('/:id/price-tiers', authenticateToken, requirePermission('products.manage'), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).user?.tenantId;
    const productId = Number(req.params.id);
    const { minQty, tierName, unitPrice, customerCategory } = req.body;

    if (!tenantId) return res.status(400).json({ error: 'Tenant context wajib disertakan.' });
    if (!minQty || !tierName || unitPrice === undefined) {
      return res.status(400).json({ error: 'Min Qty, nama tier, dan harga satuan wajib diisi.' });
    }

    const product = await prisma.product.findFirst({
      where: { id: productId, tenantId, deletedAt: null }
    });
    if (!product) return res.status(404).json({ error: 'Produk tidak ditemukan.' });

    const tier = await prisma.productPriceTier.create({
      data: {
        tenantId,
        productId,
        minQty: Math.max(1, Number(minQty)),
        tierName: String(tierName).trim(),
        unitPrice: Math.max(0, Number(unitPrice)),
        customerCategory: customerCategory ? String(customerCategory).trim().toUpperCase() : null
      }
    });

    await cacheService.bumpTenantCatalogVersion(tenantId);
    res.json(tier);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Gagal menyimpan tier harga.' });
  }
});

// DELETE /api/products/:id/price-tiers/:tierId - Delete tier
router.delete('/:id/price-tiers/:tierId', authenticateToken, requirePermission('products.manage'), async (req: Request, res: Response) => {
  try {
    const tenantId = (req as any).user?.tenantId;
    const productId = Number(req.params.id);
    const tierId = String(req.params.tierId);

    if (!tenantId) return res.status(400).json({ error: 'Tenant context wajib disertakan.' });

    const existing = await prisma.productPriceTier.findFirst({
      where: { id: tierId, productId, tenantId }
    });
    if (!existing) return res.status(404).json({ error: 'Tier harga tidak ditemukan.' });

    await prisma.productPriceTier.delete({ where: { id: tierId } });
    await cacheService.bumpTenantCatalogVersion(tenantId);

    res.json({ success: true, message: `Tier harga "${existing.tierName}" berhasil dihapus.` });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Gagal menghapus tier harga.' });
  }
});

export default router;
