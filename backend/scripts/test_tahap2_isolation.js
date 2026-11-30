/**
 * TAHAP 2 MULTI-TENANT ISOLATION SUITE (P0)
 * Memverifikasi isolasi berlapis di 5 layer:
 * 1. Prisma Data-Layer Guard (seluruh 67 model ber-tenantId, update/delete/upsert, filter-object bypass, select tanpa tenantId, nested tenant connect)
 * 2. PostgreSQL Real FORCE RLS (seluruh 67 tabel, withTenantRLS fail-closed, raw SQL isolation)
 * 3. tenantResolver.ts (jwt.verify, prioritas customDomain/subdomain di atas header)
 * 4. Endpoint Publik QR / Catalog / Dine-In / Invoice / Charge-DineIn / PublicBranding / Health Deep
 * 5. Unifikasi & Fail-Closed IndexedDB Frontend
 */

require('dotenv').config();
require('ts-node').register({ transpileOnly: true });

const fs = require('fs');
const path = require('path');
const express = require('express');
const http = require('http');
const prisma = require('../src/db').default;
const { ALL_TENANT_MODELS } = require('../src/db');
const { TenantContext } = require('../src/utils/tenantContext');
const { withTenantRLS } = require('../src/utils/prismaTenant');
const { resolveTenantFromRequest } = require('../src/middlewares/tenantResolver');
const { signTableQrToken } = require('../src/utils/publicTokens');

// Load index first to avoid circular dependency on emitToTenant
require('../src/index');

const authRouter = require('../src/routes/auth').default;
const tablesRouter = require('../src/routes/tables').default;
const productsRouter = require('../src/routes/products').default;
const ordersRouter = require('../src/routes/orders').default;
const publicInvoiceRouter = require('../src/routes/publicInvoice').default;
const paymentsRouter = require('../src/routes/payments').default;
const publicBrandingRouter = require('../src/routes/publicBranding').default;
const healthRouter = require('../src/routes/health').default;

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/auth', authRouter);
  app.use('/api/tables', tablesRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/public/invoice', publicInvoiceRouter);
  app.use('/api/payments', paymentsRouter);
  app.use('/api/public-branding', publicBrandingRouter);
  app.use('/api/health', healthRouter);
  return http.createServer(app);
}

async function apiRequest(baseUrl, method, urlPath, token, body, extraHeaders = {}) {
  const headers = { 'Content-Type': 'application/json', ...extraHeaders };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await res.json().catch(() => ({}))
    : await res.text();
  return { status: res.status, data };
}

async function runTests() {
  console.log('======================================================================');
  console.log('🛡️  TAHAP 2 MULTI-TENANT ISOLATION SUITE (PRISMA + RLS + PUBLIC + IDB)');
  console.log('======================================================================\n');

  const server = createTestServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  let passed = 0;
  let failed = 0;
  const assert = (condition, label, detail = '') => {
    if (condition) {
      console.log(`  ✅ PASS: ${label}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${label} ${detail ? `— ${detail}` : ''}`);
      failed++;
    }
  };

  const createdTenantIds = [];
  const suffix = Date.now().toString().slice(-6);
  const slugA = `iso2a${suffix}`;
  const slugB = `iso2b${suffix}`;

  const getOtpToken = async (target) => {
    const reqOtp = await apiRequest(baseUrl, 'POST', '/api/auth/request-otp', null, { target, channel: 'WHATSAPP' });
    const verOtp = await apiRequest(baseUrl, 'POST', '/api/auth/verify-otp', null, { target, otp: reqOtp.data?.otpPreview });
    return verOtp.data?.verificationToken;
  };

  try {
    // Setup Tenant A & Tenant B
    const otpA = await getOtpToken(`081511${suffix}`);
    const regA = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: `Kopi Isolasi A ${suffix}`,
      slug: slugA,
      ownerName: 'Owner Iso A',
      ownerUsername: `owner_${slugA}`,
      ownerPassword: 'IsoPassword123!',
      businessType: 'CAFE',
      phone: `081511${suffix}`,
      verificationToken: otpA
    });
    const tenantAId = regA.data.user.tenantId;
    const ownerAToken = regA.data.token;
    const ownerAId = regA.data.user.id;
    createdTenantIds.push(tenantAId);

    const otpB = await getOtpToken(`081522${suffix}`);
    const regB = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: `Kopi Isolasi B ${suffix}`,
      slug: slugB,
      ownerName: 'Owner Iso B',
      ownerUsername: `owner_${slugB}`,
      ownerPassword: 'IsoPassword123!',
      businessType: 'CAFE',
      phone: `081522${suffix}`,
      verificationToken: otpB
    });
    const tenantBId = regB.data.user.tenantId;
    const ownerBToken = regB.data.token;
    createdTenantIds.push(tenantBId);

    // Seed rahasia di Settings Tenant A (untuk uji zero-leak di /tables/public)
    await prisma.settings.updateMany({
      where: { tenantId: tenantAId },
      data: {
        wifiPassword: 'SUPER_SECRET_WIFI_PASS_999',
        bankName: 'BCA',
        accountNumber: '1234567890-SECRET',
        accountName: 'PT Rahasia Kopi A',
        storeLatitude: -6.12345,
        storeLongitude: 106.54321,
        ingredientTrackingEnabled: true
      }
    });

    // Seed kategori, bahan baku, produk, resep, pelanggan, dan meja untuk Tenant A & B
    const catA = await prisma.category.findFirst({ where: { tenantId: tenantAId } });
    const catB = await prisma.category.findFirst({ where: { tenantId: tenantBId } });
    const tableA = await prisma.table.findFirst({ where: { tenantId: tenantAId, deletedAt: null } });
    const tableB = await prisma.table.findFirst({ where: { tenantId: tenantBId, deletedAt: null } });
    const tableACleaning = await prisma.table.create({
      data: { tenantId: tenantAId, tableNo: 'CLN-99', name: 'Meja Cleaning', capacity: 2, status: 'CLEANING' }
    });

    const ingA = await prisma.ingredient.create({
      data: { tenantId: tenantAId, name: 'Biji Kopi Rahasia A', unit: 'gr', stock: 500, buyPrice: 350 }
    });
    const prodA = await prisma.product.create({
      data: {
        tenantId: tenantAId,
        categoryId: catA.id,
        name: 'Espresso Rahasia A',
        buyPrice: 7777,
        sellPrice: 25000,
        sellPriceMitra: 20000,
        sellPriceGrosir: 18000,
        stock: 50,
        status: 'Aktif'
      }
    });
    const prodAInactive = await prisma.product.create({
      data: {
        tenantId: tenantAId,
        categoryId: catA.id,
        name: 'Menu Nonaktif A',
        buyPrice: 5000,
        sellPrice: 20000,
        stock: 10,
        status: 'Nonaktif'
      }
    });
    await prisma.recipeItem.create({
      data: { tenantId: tenantAId, productId: prodA.id, ingredientId: ingA.id, qtyPerServing: 20 }
    });

    const prodB = await prisma.product.create({
      data: {
        tenantId: tenantBId,
        categoryId: catB.id,
        name: 'Latte Tenant B',
        buyPrice: 8888,
        sellPrice: 30000,
        stock: 40,
        status: 'Aktif'
      }
    });
    const custB = await prisma.customer.create({
      data: { tenantId: tenantBId, name: 'Pelanggan Tenant B', phone: '089900011122' }
    });
    const planStarter = await prisma.plan.findFirst({ where: { code: 'STARTER' } });
    const invB = await prisma.invoice.create({
      data: {
        invoiceNumber: `INV-B-${suffix}`,
        tenantId: tenantBId,
        planId: planStarter?.id || null,
        amount: 99000,
        totalAmount: 99000,
        status: 'UNPAID',
        dueDate: new Date(Date.now() + 86400000)
      }
    });

    // ─── 1. PRISMA DATA-LAYER GUARD (67 MODELS & ALL BYPASS VECTORS) ──────────
    console.log('📌 [1/5] Menguji Prisma Data-Layer Multi-Tenant Guard (67 model & bypass vectors)...');

    assert(
      ALL_TENANT_MODELS.size === 67,
      `ALL_TENANT_MODELS mencakup seluruh 67 model ber-tenantId (aktual: ${ALL_TENANT_MODELS.size})`
    );

    await TenantContext.run(
      { tenantId: tenantAId, tenantSlug: slugA, userId: ownerAId, role: 'OWNER', isPlatformAdmin: false, isAuthenticated: true },
      async () => {
        // 1a. Filter-object bypass: { in: [...] }, { not: ... }, null
        const bypassIn = await prisma.product.findMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
        const bypassNot = await prisma.product.findMany({ where: { tenantId: { not: tenantAId } } });
        const bypassNull = await prisma.product.findMany({ where: { tenantId: null } });
        assert(
          !bypassIn.some((p) => p.tenantId === tenantBId) &&
          !bypassNot.some((p) => p.tenantId === tenantBId) &&
          !bypassNull.some((p) => p.tenantId === tenantBId),
          'Bypass filter-object where.tenantId ({ in }, { not }, null) diblokir total di db.ts'
        );

        // 1b. select tanpa tenantId pada findUnique & findUniqueOrThrow
        const findUniqueSelectBypass = await prisma.product.findUnique({
          where: { id: prodB.id },
          select: { id: true, name: true }
        });
        assert(
          findUniqueSelectBypass === null,
          'findUnique dengan select tanpa tenantId mengembalikan null untuk record milik Tenant B'
        );

        let threwFindUniqueOrThrow = false;
        try {
          await prisma.product.findUniqueOrThrow({ where: { id: prodB.id }, select: { id: true } });
        } catch (e) {
          threwFindUniqueOrThrow = e?.code === 'P2025';
        }
        assert(
          threwFindUniqueOrThrow,
          'findUniqueOrThrow menolak record milik Tenant B dengan error P2025'
        );

        // 1c. Single-record update, delete, upsert lintas tenant
        let blockedUpdate = false;
        try {
          await prisma.product.update({ where: { id: prodB.id }, data: { sellPrice: 1 } });
        } catch (e) {
          blockedUpdate = e?.code === 'P2025';
        }

        let blockedDelete = false;
        try {
          await prisma.product.delete({ where: { id: prodB.id } });
        } catch (e) {
          blockedDelete = e?.code === 'P2025';
        }

        let blockedUpsert = false;
        try {
          await prisma.product.upsert({
            where: { id: prodB.id },
            update: { sellPrice: 2 },
            create: { name: 'Hack', categoryId: catA.id, sellPrice: 2, buyPrice: 1, stock: 1, status: 'Aktif' }
          });
        } catch (e) {
          blockedUpsert = e?.code === 'P2025';
        }
        assert(
          blockedUpdate && blockedDelete && blockedUpsert,
          'Single-record update, delete, dan upsert terhadap ID milik Tenant B semuanya diblokir (P2025)',
          `upd=${blockedUpdate}, del=${blockedDelete}, ups=${blockedUpsert}`
        );

        // 1d. Nested data.tenant.connect ke Tenant B
        let blockedNestedTenant = false;
        try {
          await prisma.category.create({
            data: { name: 'Injected Cat', tenant: { connect: { id: tenantBId } } }
          });
        } catch (e) {
          blockedNestedTenant = e?.code === 'CROSS_TENANT_ACCESS_DENIED';
        }
        assert(
          blockedNestedTenant,
          'Nested relasi data.tenant.connect ke Tenant B diblokir (CROSS_TENANT_ACCESS_DENIED)'
        );

        // 1e. Model SaaS yang sebelumnya terlewat (Invoice, Outlet)
        const leakedInvoices = await prisma.invoice.findMany({ where: { id: invB.id } });
        const leakedOutlets = await prisma.outlet.findMany({ where: { tenantId: tenantBId } });
        assert(
          leakedInvoices.length === 0 && leakedOutlets.every((o) => o.tenantId === tenantAId),
          'Model SaaS baru di guard (Invoice, Outlet) terisolasi 100% dari Tenant B',
          `inv=${leakedInvoices.length}, outletsB=${leakedOutlets.filter((o) => o.tenantId === tenantBId).length}`
        );
      }
    );

    // Pastikan prodB benar-benar utuh di DB
    const prodBAfter = await prisma.product.findUnique({ where: { id: prodB.id } });
    assert(
      prodBAfter && prodBAfter.sellPrice === 30000,
      'Data produk Tenant B tetap utuh (sellPrice = 30000) setelah seluruh percobaan mutasi lintas tenant'
    );

    // ─── 2. POSTGRESQL REAL FORCE RLS & withTenantRLS ────────────────────────
    console.log('\n📌 [2/5] Menguji PostgreSQL Real FORCE RLS (67 tabel) & Runtime withTenantRLS...');

    const missingRls = await prisma.$queryRaw`
      SELECT c.table_name
      FROM information_schema.columns c
      JOIN pg_class cls ON cls.relname = c.table_name
      JOIN pg_namespace n ON n.oid = cls.relnamespace AND n.nspname = 'public'
      WHERE c.table_schema = 'public'
        AND c.column_name = 'tenantId'
        AND (cls.relrowsecurity = false OR cls.relforcerowsecurity = false)
    `;
    assert(
      Array.isArray(missingRls) && missingRls.length === 0,
      'Seluruh 67 tabel ber-tenantId di PostgreSQL memiliki ENABLE + FORCE ROW LEVEL SECURITY aktif',
      JSON.stringify(missingRls)
    );

    // Fail-closed withTenantRLS ketika tenantId kosong (tidak lagi fallback PLATFORM_SUPERADMIN!)
    let threwMissingRlsCtx = false;
    try {
      await withTenantRLS(null, async (tx) => tx.$queryRaw`SELECT 1`);
    } catch (e) {
      threwMissingRlsCtx = e?.code === 'RLS_TENANT_CONTEXT_REQUIRED';
    }
    let threwSuperRlsForbidden = false;
    try {
      await withTenantRLS('PLATFORM_SUPERADMIN', async (tx) => tx.$queryRaw`SELECT 1`);
    } catch (e) {
      threwSuperRlsForbidden = e?.code === 'RLS_SUPERADMIN_FORBIDDEN';
    }
    assert(
      threwMissingRlsCtx && threwSuperRlsForbidden,
      'withTenantRLS fail-closed: menolak tenantId kosong dan menolak string PLATFORM_SUPERADMIN dari non-SuperAdmin'
    );

    // Raw SQL SELECT langsung di dalam withTenantRLS(tenantAId) — PostgreSQL engine sendiri harus menyaring Tenant B!
    const rawRlsRows = await withTenantRLS(tenantAId, async (tx) => {
      return tx.$queryRaw`SELECT id, "tenantId" FROM "Product"`;
    });
    assert(
      Array.isArray(rawRlsRows) &&
        rawRlsRows.length > 0 &&
        rawRlsRows.every((r) => r.tenantId === tenantAId) &&
        !rawRlsRows.some((r) => r.id === prodB.id),
      'PostgreSQL RLS nyata: Raw SQL SELECT "Product" tanpa WHERE dalam withTenantRLS(tenantA) hanya mengembalikan baris Tenant A',
      `rows=${rawRlsRows.length}`
    );

    // Raw SQL INSERT ke Tenant B dari dalam withTenantRLS(tenantAId) harus ditolak oleh PostgreSQL RLS WITH CHECK!
    let rlsBlockedCrossInsert = false;
    try {
      await withTenantRLS(tenantAId, async (tx) => {
        await tx.$executeRaw`INSERT INTO "Category" ("name", "tenantId") VALUES ('Evil RLS Cat', ${tenantBId})`;
      });
    } catch (e) {
      rlsBlockedCrossInsert = String(e?.message || '').toLowerCase().includes('row-level security');
    }
    assert(
      rlsBlockedCrossInsert,
      'PostgreSQL RLS WITH CHECK memblokir Raw SQL INSERT lintas tenant pada level engine DB'
    );

    // ─── 3. TENANT RESOLVER PRIORITAS DOMAIN/SUBDOMAIN ───────────────────────
    console.log('\n📌 [3/5] Menguji Prioritas Subdomain & Anti-Spoofing di tenantResolver.ts...');

    const resolvedFromSubdomain = await resolveTenantFromRequest({
      headers: {
        host: `${slugA}.codenusa.id`,
        'x-tenant-slug': slugB,
        'x-tenant-id': tenantBId
      }
    });
    assert(
      resolvedFromSubdomain && resolvedFromSubdomain.id === tenantAId,
      'resolveTenantFromRequest memprioritaskan subdomain Host di atas header x-tenant-slug / x-tenant-id spoofed',
      JSON.stringify(resolvedFromSubdomain)
    );

    // ─── 4. ENDPOINT PUBLIK QR, CATALOG, DINE-IN, INVOICE, PAYMENT, BRANDING, HEALTH ──
    console.log('\n📌 [4/5] Menguji Isolasi & Zero-Leak Endpoint Publik (QR, Produk, Dine-In, Invoice, Health)...');

    const qrTokenA = signTableQrToken(tenantAId, tableA.id);

    // 4a. GET /api/tables/public/:id
    const pubTableRes = await apiRequest(baseUrl, 'GET', `/api/tables/public/${tableA.id}?t=${encodeURIComponent(qrTokenA)}`);
    const leakedSettingsObj = pubTableRes.data?.tenant?.settings?.[0] || pubTableRes.data?.tenant?.settings || {};
    assert(
      pubTableRes.status === 200 &&
        Boolean(pubTableRes.data?.qrToken) &&
        leakedSettingsObj.wifiPassword === undefined &&
        leakedSettingsObj.accountNumber === undefined &&
        leakedSettingsObj.bankName === undefined &&
        leakedSettingsObj.storeLatitude === undefined &&
        leakedSettingsObj.profitSharingOwnerPercent === undefined,
      'GET /api/tables/public/:id hanya mengembalikan field publik aman (NOL wifiPassword/rekening/GPS/profitSharing)',
      JSON.stringify(leakedSettingsObj)
    );

    const badTokenTableRes = await apiRequest(baseUrl, 'GET', `/api/tables/public/${tableA.id}?t=t1.fake.sig`);
    const mismatchTokenTableRes = await apiRequest(baseUrl, 'GET', `/api/tables/public/${tableB.id}?t=${encodeURIComponent(qrTokenA)}`);
    assert(
      badTokenTableRes.status === 401 && mismatchTokenTableRes.status === 403,
      'GET /api/tables/public/:id menolak token QR palsu (401) dan mismatch tableId (403)',
      `bad=${badTokenTableRes.status}, mismatch=${mismatchTokenTableRes.status}`
    );

    // 4b. GET /api/products/public
    const pubProdRes = await apiRequest(baseUrl, 'GET', `/api/products/public?t=${encodeURIComponent(qrTokenA)}`);
    const firstProd = Array.isArray(pubProdRes.data) ? pubProdRes.data.find((p) => p.id === prodA.id) : null;
    assert(
      pubProdRes.status === 200 &&
        Boolean(firstProd) &&
        firstProd.buyPrice === undefined &&
        firstProd.sellPriceMitra === undefined &&
        firstProd.sellPriceGrosir === undefined &&
        firstProd.recipes === undefined &&
        firstProd.ingredientShortage === undefined &&
        firstProd.isAvailable === true &&
        firstProd.availablePortions === 25,
      'GET /api/products/public menyensor buyPrice/sellPriceMitra/sellPriceGrosir/recipes/ingredientShortage sambil tetap menghitung BOM availablePortions',
      JSON.stringify(firstProd)
    );

    const crossTableProdRes = await apiRequest(baseUrl, 'GET', `/api/products/public?tenant=${slugA}&tableId=${tableB.id}`);
    assert(
      crossTableProdRes.status === 404,
      'GET /api/products/public menolak tableId milik Tenant B pada konteks Tenant A (404)'
    );

    // 4c. POST /api/tables/public/call-waiter
    const callWaiterNoTenant = await apiRequest(baseUrl, 'POST', '/api/tables/public/call-waiter', null, { tableId: tableA.id });
    const callWaiterCross = await apiRequest(baseUrl, 'POST', '/api/tables/public/call-waiter', null, { tableId: tableB.id, tenantId: tenantAId });
    assert(
      callWaiterNoTenant.status === 400 && callWaiterCross.status === 404,
      'POST /api/tables/public/call-waiter menolak request tanpa tenant (400) dan mismatch tableId lintas tenant (404)',
      `noTenant=${callWaiterNoTenant.status}, cross=${callWaiterCross.status}`
    );

    // 4d. POST /api/orders/dinein
    const dineInCrossCustomer = await apiRequest(baseUrl, 'POST', '/api/orders/dinein', null, {
      tableId: tableA.id,
      tableToken: qrTokenA,
      customerName: 'Tamu Spoof',
      customerId: custB.id,
      items: [{ productId: prodA.id, qty: 1 }]
    });
    assert(
      dineInCrossCustomer.status === 404 && dineInCrossCustomer.data.code === 'CUSTOMER_NOT_FOUND',
      'POST /api/orders/dinein menolak customerId milik Tenant B (404 CUSTOMER_NOT_FOUND)',
      JSON.stringify(dineInCrossCustomer.data)
    );

    const dineInCleaning = await apiRequest(baseUrl, 'POST', '/api/orders/dinein', null, {
      tableId: tableACleaning.id,
      tenantId: tenantAId,
      customerName: 'Tamu Cleaning',
      items: [{ productId: prodA.id, qty: 1 }]
    });
    assert(
      dineInCleaning.status === 400 && dineInCleaning.data.code === 'TABLE_CLEANING',
      'POST /api/orders/dinein menolak pemesanan pada meja berstatus CLEANING (400)',
      JSON.stringify(dineInCleaning.data)
    );

    const dineInInactiveProd = await apiRequest(baseUrl, 'POST', '/api/orders/dinein', null, {
      tableId: tableA.id,
      tableToken: qrTokenA,
      customerName: 'Tamu Nonaktif',
      items: [{ productId: prodAInactive.id, qty: 1 }]
    });
    assert(
      dineInInactiveProd.status === 400,
      'POST /api/orders/dinein menolak produk berstatus Nonaktif (400)',
      JSON.stringify(dineInInactiveProd.data)
    );

    const dineInValid = await apiRequest(baseUrl, 'POST', '/api/orders/dinein', null, {
      tableId: tableA.id,
      tableToken: qrTokenA,
      customerName: 'Tamu Sah',
      items: [{ productId: prodA.id, qty: 2 }]
    });
    const pubOrder = dineInValid.data?.order;
    assert(
      dineInValid.status === 201 &&
        Boolean(pubOrder?.orderNumber && pubOrder?.receiptToken) &&
        pubOrder.tenantId === undefined &&
        pubOrder.userId === undefined &&
        pubOrder.items?.[0]?.buyPrice === undefined,
      'POST /api/orders/dinein sukses (201) dengan response bersih (NOL buyPrice/tenantId/userId) & menerbitkan receiptToken',
      JSON.stringify(pubOrder)
    );

    // 4e. GET /api/public/invoice/order/:orderNumber
    const invNoTenant = await apiRequest(baseUrl, 'GET', `/api/public/invoice/order/${encodeURIComponent(pubOrder.orderNumber)}`);
    const invWrongTenant = await apiRequest(baseUrl, 'GET', `/api/public/invoice/order/${encodeURIComponent(pubOrder.orderNumber)}?tenant=${slugB}`);
    const invValidToken = await apiRequest(baseUrl, 'GET', `/api/public/invoice/order/${encodeURIComponent(pubOrder.orderNumber)}?t=${encodeURIComponent(pubOrder.receiptToken)}`);
    assert(
      invNoTenant.status === 400 && invWrongTenant.status === 404 && invValidToken.status === 200 && invValidToken.data?.data?.orderNumber === pubOrder.orderNumber,
      'GET /api/public/invoice/order/:no mewajibkan tenant/receiptToken (400 tanpa tenant, 404 tenant lain, 200 token valid)',
      `noT=${invNoTenant.status}, wrongT=${invWrongTenant.status}, ok=${invValidToken.status}`
    );

    // 4f. POST /api/payments/public/charge-dinein
    const chargeWrongTenant = await apiRequest(baseUrl, 'POST', '/api/payments/public/charge-dinein', null, {
      orderId: pubOrder.id,
      tenantSlug: slugB
    });
    await prisma.order.update({ where: { id: pubOrder.id }, data: { status: 'Paid' } });
    const chargeAlreadyPaid = await apiRequest(baseUrl, 'POST', '/api/payments/public/charge-dinein', null, {
      orderId: pubOrder.id,
      tableToken: qrTokenA
    });
    assert(
      chargeWrongTenant.status === 404 && chargeAlreadyPaid.status === 400 && chargeAlreadyPaid.data.code === 'ORDER_NOT_PAYABLE',
      'POST /api/payments/public/charge-dinein menolak lintas tenant (404) dan menolak order berstatus Paid (400 ORDER_NOT_PAYABLE)',
      `cross=${chargeWrongTenant.status}, paid=${chargeAlreadyPaid.status}/${chargeAlreadyPaid.data?.code}`
    );

    // 4g. Public Branding tanpa fallback tenant-default-muki & Health Deep terkunci
    const brandingCafeRes = await apiRequest(baseUrl, 'GET', '/api/public-branding', null, null, { host: 'unknown-cafe-host.example.com' });
    assert(
      brandingCafeRes.status === 200 && brandingCafeRes.data.tenantSlug === 'platform',
      'GET /api/public-branding tidak lagi jatuh ke hardcoded tenant-default-muki (kembali ke branding platform generik)',
      JSON.stringify(brandingCafeRes.data)
    );

    const deepUnauth = await apiRequest(baseUrl, 'GET', '/api/health/deep');
    const deepOwner = await apiRequest(baseUrl, 'GET', '/api/health/deep', ownerAToken);
    const pingOk = await apiRequest(baseUrl, 'GET', '/api/health/ping');
    assert(
      deepUnauth.status === 401 && deepOwner.status === 403 && pingOk.status === 200,
      'GET /api/health/deep terkunci ke Platform Admin (401/403), sementara /api/health/ping tetap 200 untuk load balancer'
    );

    // 4h. Tenant SUSPENDED ditolak pada /orders/dinein
    await prisma.tenant.update({ where: { id: tenantAId }, data: { status: 'SUSPENDED' } });
    const dineInSuspended = await apiRequest(baseUrl, 'POST', '/api/orders/dinein', null, {
      tableId: tableA.id,
      tableToken: qrTokenA,
      customerName: 'Tamu Suspended',
      items: [{ productId: prodA.id, qty: 1 }]
    });
    assert(
      dineInSuspended.status === 403 && dineInSuspended.data.code === 'TENANT_UNAVAILABLE',
      'POST /api/orders/dinein memblokir tenant berstatus SUSPENDED (403 TENANT_UNAVAILABLE)',
      JSON.stringify(dineInSuspended.data)
    );

    // ─── 5. UNIFIKASI & ISOLASI INDEXEDDB FRONTEND ───────────────────────────
    console.log('\n📌 [5/5] Memverifikasi Unifikasi & Fail-Closed IndexedDB Frontend...');

    const feSrc = path.join(__dirname, '..', '..', 'frontend', 'src');
    const offlineDbCode = fs.readFileSync(path.join(feSrc, 'db', 'offlineDb.ts'), 'utf8');
    const posCtxCode = fs.readFileSync(path.join(feSrc, 'context', 'POSContext.tsx'), 'utf8');
    const checkoutCode = fs.readFileSync(path.join(feSrc, 'components', 'CheckoutModal.tsx'), 'utf8');
    const openShiftCode = fs.readFileSync(path.join(feSrc, 'components', 'OpenShiftModal.tsx'), 'utf8');
    const syncEngineCode = fs.readFileSync(path.join(feSrc, 'services', 'syncEngine.ts'), 'utf8');
    const mainCode = fs.readFileSync(path.join(feSrc, 'main.tsx'), 'utf8');

    assert(
      !offlineDbCode.includes('!activeTenantId ||'),
      'frontend/src/db/offlineDb.ts tidak lagi memiliki guard fail-open (!activeTenantId || ...)'
    );
    assert(
      offlineDbCode.includes('this.localOrders.clear()') && offlineDbCode.includes("deleteDatabase('poscafe_offline_db')"),
      'offlineDb.clearAllCache() membersihkan tabel v2 local* dan menghapus database legacy poscafe_offline_db'
    );
    assert(
      !posCtxCode.includes("utils/offlineDb") && !checkoutCode.includes("utils/offlineDb") && !openShiftCode.includes("utils/offlineDb"),
      'POSContext, CheckoutModal, dan OpenShiftModal sudah 100% lepas dari legacy utils/offlineDb.ts'
    );
    assert(
      syncEngineCode.includes('/orders/sync') && !syncEngineCode.includes('/orders/sync-offline'),
      'syncEngine.ts menggunakan endpoint POST /api/orders/sync yang benar'
    );
    assert(
      mainCode.includes('offlineDb.clearAllCache()'),
      'main.tsx membersihkan cache offline IndexedDB sebelum redirect 401'
    );

  } finally {
    for (const tid of createdTenantIds) {
      try {
        const orders = await prisma.order.findMany({ where: { tenantId: tid }, select: { id: true } });
        const oids = orders.map((o) => o.id);
        if (oids.length > 0) {
          await prisma.orderItem.deleteMany({ where: { orderId: { in: oids } } }).catch(() => {});
          await prisma.paymentTransaction.deleteMany({ where: { orderId: { in: oids } } }).catch(() => {});
        }
        await prisma.order.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.ingredientLog.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.recipeItem.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.product.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.ingredient.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.category.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.customer.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.table.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.invoice.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.auditLog.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.subscription.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.settings.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.tenantMembership.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.user.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.outlet.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.tenant.delete({ where: { id: tid } }).catch(() => {});
      } catch (e) {
        console.warn('Cleanup warning:', e.message);
      }
    }
    server.close();
  }

  console.log('\n======================================================================');
  console.log(`📊 HASIL TAHAP 2 ISOLATION SUITE: ${passed} PASSED, ${failed} FAILED`);
  console.log('======================================================================');
  if (failed > 0) process.exit(1);
  process.exit(0);
}

runTests().catch((err) => {
  console.error('Fatal Test Error:', err);
  process.exit(1);
});
