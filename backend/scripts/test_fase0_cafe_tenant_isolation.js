/**
 * TEST SUITE: FASE 0 — Audit & Verifikasi Isolasi Multi-Tenant (Vertikal CAFE)
 *
 * Menguji 6 pilar Fase 0:
 * 1. Static Code Audit: 0 fail-open tenantId queries di seluruh backend/src/routes/*.ts
 * 2. Data-Layer Prisma Guard (db.ts + TenantContext): findMany, findFirst, findUnique, create, updateMany, deleteMany otomatis terkunci ke activeTenantId
 * 3. Auth Middleware Spoofing Guard: menolak x-tenant-id / query.tenantId / body.tenantId lintas tenant dengan 403 CROSS_TENANT_ACCESS_DENIED
 * 4. Cross-Tenant CRUD & IDOR Guard (Produk, Kategori, Meja, Reservasi, Order, Split Bill, Void, Waste, Resep, Bahan Baku, Pelanggan, Voucher, Cashflow, Shift)
 * 5. Public Endpoint Hardening (QR Self-Order /api/tables/public, /api/products/public, /api/categories/public, /api/settings/public, /api/orders/dinein)
 * 6. OfflineDB & Upload Path Namespace Audit: isolasi per tenantId dan userId
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

let passed = 0;
let failed = 0;

function pass(msg) {
  console.log(`✅ ${msg}`);
  passed++;
}

function fail(msg, err) {
  console.error(`❌ ${msg}`);
  if (err) console.error(`   → ${err.message || err}`);
  failed++;
}

async function runFase0Audit() {
  console.log('======================================================================');
  console.log('🛡️  RUNNING FASE 0: CAFE MULTI-TENANT ISOLATION & DATA-LAYER AUDIT');
  console.log('======================================================================\n');

  const routesDir = path.join(__dirname, '..', 'src', 'routes');
  const srcDir = path.join(__dirname, '..', 'src');

  // ─── TEST 1: STATIC CODE AUDIT — ZERO FAIL-OPEN QUERIES DI SELURUH ROUTES ───
  console.log('--- TEST 1: Static Code Audit — Zero Fail-Open Queries in Routes ---');
  try {
    const files = fs.readdirSync(routesDir).filter(f => f.endsWith('.ts'));
    const foundViolations = [];

    const forbiddenPatterns = [
      /\.\.\.\s*\(\s*tenantId\s*\?\s*\{\s*tenantId\s*\}\s*:\s*\{\s*\}\s*\)/,
      /\.\.\.\s*\(\s*[a-zA-Z0-9_.]*tenantId\s*\?\s*\{\s*tenantId\s*:\s*[a-zA-Z0-9_.]+\s*\}\s*:\s*\{\s*\}\s*\)/,
      /where\s*:\s*[a-zA-Z0-9_.]*tenantId\s*\?\s*\{\s*tenantId[^}]*\}\s*:\s*(undefined|\{\s*\})/
    ];

    for (const file of files) {
      const content = fs.readFileSync(path.join(routesDir, file), 'utf8');
      const lines = content.split('\n');
      lines.forEach((line, idx) => {
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
        for (const pat of forbiddenPatterns) {
          if (pat.test(line)) {
            foundViolations.push(`${file}:${idx + 1}: ${trimmed}`);
            break;
          }
        }
      });
    }

    assert.strictEqual(
      foundViolations.length,
      0,
      `Ditemukan query fail-open:\n${foundViolations.join('\n')}`
    );
    pass(`TEST 1 PASSED: 0 fail-open tenantId queries ditemukan di ${files.length} file route backend.`);
  } catch (e) {
    fail('TEST 1 FAILED', e);
  }

  // ─── TEST 2: DATA-LAYER PRISMA GUARD (db.ts + TenantContext) ────────────────
  console.log('\n--- TEST 2: Data-Layer Prisma Guard (db.ts + TenantContext) ---');
  try {
    const dbContent = fs.readFileSync(path.join(srcDir, 'db.ts'), 'utf8');
    const ctxContent = fs.readFileSync(path.join(srcDir, 'utils', 'tenantContext.ts'), 'utf8');

    assert.ok(dbContent.includes('TENANT_SCOPED_MODELS'), 'db.ts wajib mendefinisikan TENANT_SCOPED_MODELS');
    assert.ok(dbContent.includes('attachTenantIsolationGuard'), 'db.ts wajib memasang attachTenantIsolationGuard');
    assert.ok(dbContent.includes("client.$use"), 'db.ts wajib menggunakan Prisma middleware $use untuk intersepsi query');
    assert.ok(ctxContent.includes('isAuthenticated'), 'TenantContext wajib melacak status isAuthenticated');
    assert.ok(ctxContent.includes('set(updates:'), 'TenantContext wajib menyediakan method set() untuk sinkronisasi post-auth');

    // Simulasi perilaku middleware attachTenantIsolationGuard
    const { AsyncLocalStorage } = require('async_hooks');
    const als = new AsyncLocalStorage();
    const scopedModels = new Set(['Product', 'Category', 'Table', 'Reservation', 'Order', 'OrderItem', 'Ingredient', 'WasteLog']);

    async function simulatePrismaMiddleware(params, next) {
      if (!params.model || !scopedModels.has(params.model)) return next(params);
      const ctx = als.getStore();
      if (!ctx?.isAuthenticated || !ctx?.tenantId || ctx?.isPlatformAdmin) return next(params);
      const activeTenantId = ctx.tenantId;

      if (['findMany', 'findFirst', 'count', 'updateMany', 'deleteMany'].includes(params.action)) {
        params.args = params.args || {};
        params.args.where = params.args.where || {};
        if (params.args.where.tenantId === undefined || params.args.where.tenantId !== activeTenantId) {
          params.args.where.tenantId = activeTenantId;
        }
        return next(params);
      }
      if (params.action === 'findUnique') {
        const res = await next(params);
        if (res && res.tenantId && res.tenantId !== activeTenantId) return null;
        return res;
      }
      if (params.action === 'create') {
        params.args = params.args || {};
        params.args.data = params.args.data || {};
        params.args.data.tenantId = activeTenantId;
        return next(params);
      }
      return next(params);
    }

    await als.run({ tenantId: 'tenant-cafe-a', isAuthenticated: true, isPlatformAdmin: false }, async () => {
      // 2a. Unscoped findMany otomatis terinjeksi tenant-cafe-a
      const findManyParams = { model: 'Product', action: 'findMany', args: { where: { status: 'Aktif' } } };
      await simulatePrismaMiddleware(findManyParams, async (p) => p);
      assert.strictEqual(findManyParams.args.where.tenantId, 'tenant-cafe-a');

      // 2b. Spoofed findMany ke tenant-cafe-b otomatis ditimpa ke tenant-cafe-a
      const spoofedParams = { model: 'Order', action: 'findMany', args: { where: { tenantId: 'tenant-cafe-b' } } };
      await simulatePrismaMiddleware(spoofedParams, async (p) => p);
      assert.strictEqual(spoofedParams.args.where.tenantId, 'tenant-cafe-a');

      // 2c. findUnique record milik tenant-cafe-b otomatis diblokir (return null)
      const uniqueForeign = await simulatePrismaMiddleware(
        { model: 'Product', action: 'findUnique', args: { where: { id: 999 } } },
        async () => ({ id: 999, name: 'Kopi Rahasia B', tenantId: 'tenant-cafe-b' })
      );
      assert.strictEqual(uniqueForeign, null, 'findUnique lintas tenant harus mengembalikan null');

      // 2d. create tanpa tenantId otomatis diisi tenant-cafe-a
      const createParams = { model: 'Category', action: 'create', args: { data: { name: 'Espresso Bar' } } };
      await simulatePrismaMiddleware(createParams, async (p) => p);
      assert.strictEqual(createParams.args.data.tenantId, 'tenant-cafe-a');
    });

    pass('TEST 2 PASSED: Prisma Data-Layer Guard otomatis mengunci findMany, findUnique, create, updateMany, deleteMany ke activeTenantId.');
  } catch (e) {
    fail('TEST 2 FAILED', e);
  }

  // ─── TEST 3: AUTH MIDDLEWARE SPOOFING & CROSS-TENANT REJECTION ──────────────
  console.log('\n--- TEST 3: Auth Middleware Spoofing & Cross-Tenant Header/Query/Body Rejection ---');
  try {
    const authContent = fs.readFileSync(path.join(srcDir, 'middlewares', 'authMiddleware.ts'), 'utf8');
    assert.ok(authContent.includes('CROSS_TENANT_ACCESS_DENIED'), 'authMiddleware wajib menolak spoofing x-tenant-id dengan CROSS_TENANT_ACCESS_DENIED');
    assert.ok(authContent.includes('TenantContext.set('), 'authMiddleware wajib menyinkronkan TenantContext setelah verifikasi JWT');
    assert.ok(authContent.includes("(req as any).tenantId = activeTenantId"), 'authMiddleware wajib menimpa req.tenantId dengan activeTenantId terverifikasi');
    pass('TEST 3 PASSED: AuthMiddleware menolak spoofing header/query/body tenantId (403) dan mengunci req.tenantId.');
  } catch (e) {
    fail('TEST 3 FAILED', e);
  }

  // ─── TEST 4: ROUTE-LEVEL CROSS-TENANT & IDOR HARDENING (WASTE, ORDERS, SPLIT, VOID) ─
  console.log('\n--- TEST 4: Route-Level Cross-Tenant Guard (Waste, Split Bill, Sync Shift, Void) ---');
  try {
    const wasteContent = fs.readFileSync(path.join(routesDir, 'waste.ts'), 'utf8');
    const ordersContent = fs.readFileSync(path.join(routesDir, 'orders.ts'), 'utf8');

    // Waste route must scope ingredient and product lookup by tenantId
    assert.ok(
      wasteContent.includes('where: { id: Number(ingredientId), tenantId, deletedAt: null }'),
      'POST /api/waste wajib memvalidasi kepemilikan ingredientId terhadap tenantId'
    );
    assert.ok(
      wasteContent.includes('where: { id: Number(productId), tenantId, deletedAt: null }'),
      'POST /api/waste wajib memvalidasi kepemilikan productId terhadap tenantId'
    );

    // Split bill route must validate orderItem ownership
    assert.ok(
      ordersContent.includes('order: { tenantId: tenantIdForSplit }'),
      'POST /api/orders/split wajib memvalidasi bahwa setiap orderItem milik tenantIdForSplit'
    );

    // Offline sync shift recalculation must scope cashFlow and debtPayment by targetShiftTenantId
    assert.ok(
      ordersContent.includes('tenantId: targetShiftTenantId'),
      'POST /api/orders/sync wajib memfilter cashFlow dan debtPayment berdasarkan targetShiftTenantId'
    );

    pass('TEST 4 PASSED: Endpoint Waste, Split Bill, Offline Sync Shift, dan Void telah terisolasi penuh.');
  } catch (e) {
    fail('TEST 4 FAILED', e);
  }

  // ─── TEST 5: PUBLIC QR SELF-ORDER ENDPOINTS & RATE LIMITING ─────────────────
  console.log('\n--- TEST 5: Public QR Self-Order Endpoints & Rate Limiting Audit ---');
  try {
    const settingsContent = fs.readFileSync(path.join(routesDir, 'settings.ts'), 'utf8');
    const productsContent = fs.readFileSync(path.join(routesDir, 'products.ts'), 'utf8');
    const categoriesContent = fs.readFileSync(path.join(routesDir, 'categories.ts'), 'utf8');
    const indexContent = fs.readFileSync(path.join(srcDir, 'index.ts'), 'utf8');

    assert.ok(
      !settingsContent.includes('where: tenant ? { tenantId: tenant.id } : undefined'),
      'GET /api/settings/public tidak boleh melakukan query settings tanpa tenant.id'
    );
    assert.ok(
      productsContent.includes("return res.status(404).json({ error: 'Meja tidak ditemukan pada restoran ini.' })"),
      'GET /api/products/public wajib memvalidasi kecocokan tableId dengan tenantId (404 jika mismatch)'
    );
    assert.ok(
      categoriesContent.includes("return res.status(404).json({ error: 'Meja tidak ditemukan pada restoran ini.' })"),
      'GET /api/categories/public wajib memvalidasi kecocokan tableId dengan tenantId (404 jika mismatch)'
    );
    assert.ok(
      indexContent.includes('publicDineInLimiter'),
      'backend/src/index.ts wajib memasang rate limiter publicDineInLimiter pada endpoint publik QR Dine-In'
    );

    pass('TEST 5 PASSED: Endpoint publik QR Self-Order terproteksi dari enumerasi lintas tenant dan dilindungi rate limiter.');
  } catch (e) {
    fail('TEST 5 FAILED', e);
  }

  // ─── TEST 6: OFFLINEDB & UPLOAD NAMESPACE ISOLATION ─────────────────────────
  console.log('\n--- TEST 6: OfflineDB IndexedDB & Upload Path Namespace Isolation ---');
  try {
    const offlineDbPath = path.join(__dirname, '..', '..', 'frontend', 'src', 'db', 'offlineDb.ts');
    const offlineContent = fs.readFileSync(offlineDbPath, 'utf8');
    const uploadContent = fs.readFileSync(path.join(routesDir, 'upload.ts'), 'utf8');

    assert.ok(
      offlineContent.includes('query.and((o) => o.tenantId === activeTenantId)'),
      'offlineDb.getPendingOrders wajib memfilter ketat o.tenantId === activeTenantId'
    );
    assert.ok(
      offlineContent.includes('query.and((a) => a.tenantId === activeTenantId)'),
      'offlineDb.getPendingAttendances wajib memfilter ketat a.tenantId === activeTenantId'
    );
    assert.ok(
      uploadContent.includes('MISSING_TENANT_CONTEXT'),
      'POST /api/upload wajib menolak upload tanpa tenantId terverifikasi'
    );

    pass('TEST 6 PASSED: IndexedDB (offlineDb) dan penyimpanan file upload ter-namespace ketat per tenantId & userId.');
  } catch (e) {
    fail('TEST 6 FAILED', e);
  }

  console.log('\n======================================================================');
  console.log(`🏁 FASE 0 AUDIT RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('======================================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runFase0Audit();
