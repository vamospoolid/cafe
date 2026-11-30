/**
 * FASE 3 AUTOMATED VERIFICATION SUITE — SELF-SERVE ONBOARDING & OPERASIONAL MANDIRI CAFE
 * Menguji 7 pilar Fase 3 secara end-to-end:
 * 1. Registrasi Tenant Mandiri: Cek Slug -> Request & Verify OTP -> Register Tenant (Zona Waktu, Mata Uang, Pajak, Kategori & Meja)
 * 2. Provisioning Otomatis & Idempoten: Apply Starter Template 2x berturut-turut & Setup Wizard tanpa duplikasi data
 * 3. Role & Izin Backend (RBAC) + Undang Staf via Link/OTP: Owner, Manajer, Kasir, Barista/Dapur dicek ketat di server
 * 4. Billing & Langganan: Trial habis -> Read-Only Mode (402 pada mutasi, GET & Export tetap buka) -> Perpanjang mandiri (/renew)
 * 5. Impor/Ekspor Data Mandiri: Impor/Ekspor CSV Menu & Bahan Baku + Full JSON Snapshot Export
 * 6. Bantuan Dalam Aplikasi: Endpoint Checklist Onboarding (/onboarding-status) informatif beserta progres & tooltip
 * 7. Operasi Offline Idempoten & Penanganan Konflik: Sync offlineId ganda tidak double-submit + deteksi konflik harga & stok
 */

require('dotenv').config();
require('ts-node').register({ transpileOnly: true });

const express = require('express');
const http = require('http');
const prisma = require('../src/db').default;

// Load index first to avoid circular dependency on emitToTenant
require('../src/index');

const authRouter = require('../src/routes/auth').default;
const settingsRouter = require('../src/routes/settings').default;
const tenantResetRouter = require('../src/routes/tenantReset').default;
const usersRouter = require('../src/routes/users').default;
const productsRouter = require('../src/routes/products').default;
const categoriesRouter = require('../src/routes/categories').default;
const ingredientsRouter = require('../src/routes/ingredients').default;
const tenantsRouter = require('../src/routes/tenants').default;
const paymentsRouter = require('../src/routes/payments').default;
const ordersRouter = require('../src/routes/orders').default;

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/auth', authRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/tenant-reset', tenantResetRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/categories', categoriesRouter);
  app.use('/api/ingredients', ingredientsRouter);
  app.use('/api/tenants', tenantsRouter);
  app.use('/api/payments', paymentsRouter);
  app.use('/api/orders', ordersRouter);
  return http.createServer(app);
}

async function apiRequest(baseUrl, method, path, token, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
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
  console.log('==================================================================');
  console.log('🚀 MEMULAI VERIFIKASI OTOMATIS FASE 3: SELF-SERVE & MANDIRI CAFE');
  console.log('==================================================================\n');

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

  let createdTenantId = null;
  const uniqueSuffix = Date.now().toString().slice(-6);
  const testSlug = `kopimandiri${uniqueSuffix}`;
  const testPhone = `081299${uniqueSuffix}`;

  try {
    // ─── 1. REGISTRASI TENANT MANDIRI + OTP ─────────────────────────────────
    console.log('📌 [1/7] Menguji Registrasi Mandiri: Cek Slug -> OTP -> Buat Tenant Kafe...');

    const slugRes = await apiRequest(baseUrl, 'GET', `/api/auth/check-slug?slug=${testSlug}`);
    assert(
      slugRes.status === 200 && slugRes.data.available === true,
      'GET /api/auth/check-slug mengonfirmasi ketersediaan subdomain unik',
      JSON.stringify(slugRes.data)
    );

    const reqOtpRes = await apiRequest(baseUrl, 'POST', '/api/auth/request-otp', null, {
      target: testPhone,
      channel: 'WHATSAPP'
    });
    assert(
      reqOtpRes.status === 200 && reqOtpRes.data.success === true && reqOtpRes.data.otpPreview,
      'POST /api/auth/request-otp menghasilkan kode OTP 6 digit untuk verifikasi mandiri',
      JSON.stringify(reqOtpRes.data)
    );

    const verifyOtpRes = await apiRequest(baseUrl, 'POST', '/api/auth/verify-otp', null, {
      target: testPhone,
      otp: reqOtpRes.data.otpPreview
    });
    assert(
      verifyOtpRes.status === 200 && verifyOtpRes.data.verified === true && verifyOtpRes.data.verificationToken,
      'POST /api/auth/verify-otp memvalidasi OTP dan menerbitkan verificationToken',
      JSON.stringify(verifyOtpRes.data)
    );

    const regRes = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: `Kopi Mandiri ${uniqueSuffix}`,
      slug: testSlug,
      ownerName: 'Budi Owner Mandiri',
      ownerUsername: `owner_${testSlug}`,
      ownerPassword: 'PasswordKuat123!',
      ownerPin: '112233',
      businessType: 'CAFE',
      phone: testPhone,
      email: `owner@${testSlug}.id`,
      address: 'Jl. Boulevard No. 88',
      city: 'Makassar',
      timezone: 'Asia/Makassar',
      currency: 'IDR',
      taxPercentage: 11,
      servicePercentage: 5,
      includeTax: false,
      verificationToken: verifyOtpRes.data.verificationToken
    });

    assert(
      regRes.status === 201 && regRes.data.token && regRes.data.user?.tenantId,
      'POST /api/auth/register-tenant berhasil membuat tenant CAFE mandiri + token sesi Owner',
      JSON.stringify(regRes.data)
    );

    const ownerToken = regRes.data.token;
    createdTenantId = regRes.data.user.tenantId;

    const settingsRes = await apiRequest(baseUrl, 'GET', '/api/settings', ownerToken);
    assert(
      settingsRes.status === 200 &&
        settingsRes.data.timezone === 'Asia/Makassar' &&
        settingsRes.data.currency === 'IDR' &&
        Number(settingsRes.data.taxPercentage) === 11 &&
        Number(settingsRes.data.servicePercentage) === 5,
      'Settings tenant otomatis menyimpan timezone (Asia/Makassar), currency (IDR), tax (11%), dan serviceCharge (5%)',
      JSON.stringify(settingsRes.data)
    );

    // ─── 2. PROVISIONING IDEMPOTEN & SETUP WIZARD + ONBOARDING CHECKLIST ────
    console.log('\n📌 [2/7] Menguji Provisioning Idempoten (Apply Template 2x & Setup Wizard) + Checklist Onboarding...');

    const tplRun1 = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/apply-template', ownerToken, {
      templateId: 'COFFEE_SHOP',
      wipeExistingFirst: false
    });
    assert(
      tplRun1.status === 200 && tplRun1.data.success === true && tplRun1.data.stats.productsCount > 0,
      `Apply Starter Template COFFEE_SHOP ke-1 berhasil menambahkan ${tplRun1.data?.stats?.productsCount} menu & ${tplRun1.data?.stats?.ingredientsCount} bahan baku`,
      JSON.stringify(tplRun1.data)
    );

    const tplRun2 = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/apply-template', ownerToken, {
      templateId: 'COFFEE_SHOP',
      wipeExistingFirst: false
    });
    assert(
      tplRun2.status === 200 &&
        tplRun2.data.stats.productsCount === 0 &&
        tplRun2.data.stats.ingredientsCount === 0 &&
        tplRun2.data.stats.categoriesCount === 0,
      'Apply Starter Template COFFEE_SHOP ke-2 bersifat IDEMPOTEN (0 duplikasi produk/bahan/kategori)',
      JSON.stringify(tplRun2.data)
    );

    const wizardRes = await apiRequest(baseUrl, 'POST', '/api/settings/setup-wizard', ownerToken, {
      profile: {
        dailyRevenueTarget: 3500000,
        receiptHeader: 'KOPI MANDIRI SPECIALTY\nJl. Boulevard 88 Makassar'
      },
      categories: [{ name: 'Signature Coffee', stationTarget: 'BAR' }],
      ingredients: [{ name: 'Sirup Butterscotch', category: 'RAW_MATERIAL', unit: 'ml', stock: 1000, minStock: 100, buyPrice: 120 }],
      products: [{ name: 'Butterscotch Sea Salt Latte', categoryName: 'Signature Coffee', sellPrice: 28000, buyPrice: 9500, stock: 50 }],
      tables: [{ tableNo: 'VIP-01', name: 'Ruang VIP 1', capacity: 8 }],
      cloneDefaultModifiers: true,
      cloneDefaultSop: true
    });
    assert(
      wizardRes.status === 200 &&
        wizardRes.data.summary.createdProducts === 1 &&
        wizardRes.data.summary.createdTables === 1 &&
        wizardRes.data.summary.clonedModifiers > 0,
      'POST /api/settings/setup-wizard menyiapkan profil, menu, bahan, meja, modifier & SOP dalam 1 langkah',
      JSON.stringify(wizardRes.data)
    );

    const onboardingRes = await apiRequest(baseUrl, 'GET', '/api/settings/onboarding-status', ownerToken);
    assert(
      onboardingRes.status === 200 &&
        onboardingRes.data.isReadyForLive === true &&
        Array.isArray(onboardingRes.data.checklist) &&
        onboardingRes.data.checklist.length === 6,
      `GET /api/settings/onboarding-status mengembalikan checklist kesiapan kafe (${onboardingRes.data.progressPercent}% selesai)`,
      JSON.stringify(onboardingRes.data)
    );

    // ─── 3. UNDANG STAF VIA LINK/OTP & ENFORCEMENT RBAC DI BACKEND ──────────
    console.log('\n📌 [3/7] Menguji Undangan Staf via Link/OTP & Penegakan Role (Owner, Kasir, Barista) di Backend...');

    // Undang Kasir via Link Token
    const inviteCashierRes = await apiRequest(baseUrl, 'POST', '/api/users/invite', ownerToken, {
      name: 'Siti Kasir',
      phone: '081233344455',
      role: 'CASHIER'
    });
    assert(
      inviteCashierRes.status === 201 && inviteCashierRes.data.inviteToken && inviteCashierRes.data.inviteCode,
      'POST /api/users/invite menghasilkan inviteToken & 6-digit OTP untuk Kasir',
      JSON.stringify(inviteCashierRes.data)
    );

    const acceptCashierRes = await apiRequest(baseUrl, 'POST', '/api/users/accept-invite', null, {
      inviteToken: inviteCashierRes.data.inviteToken,
      username: `kasir_${testSlug}`,
      password: 'KasirPassword123',
      pin: '223344'
    });
    assert(
      acceptCashierRes.status === 201 && acceptCashierRes.data.user?.role === 'CASHIER',
      'POST /api/users/accept-invite mengaktifkan akun Kasir dari link undangan',
      JSON.stringify(acceptCashierRes.data)
    );

    // Undang Barista via OTP
    const inviteBaristaRes = await apiRequest(baseUrl, 'POST', '/api/users/invite', ownerToken, {
      name: 'Rian Barista',
      phone: '081266677788',
      role: 'BARISTA'
    });
    const acceptBaristaRes = await apiRequest(baseUrl, 'POST', '/api/users/accept-invite', null, {
      inviteCode: inviteBaristaRes.data.inviteCode,
      tenantId: createdTenantId,
      username: `barista_${testSlug}`,
      password: 'BaristaPassword123',
      pin: '556677'
    });
    assert(
      acceptBaristaRes.status === 201 && acceptBaristaRes.data.user?.role === 'BARISTA',
      'POST /api/users/accept-invite mengaktifkan akun Barista menggunakan kode OTP 6 digit',
      JSON.stringify(acceptBaristaRes.data)
    );

    // Login sebagai Kasir & Barista
    const cashierLogin = await apiRequest(baseUrl, 'POST', '/api/auth/login', null, {
      username: `kasir_${testSlug}`,
      password: 'KasirPassword123',
      tenantSlug: testSlug
    });
    const baristaLogin = await apiRequest(baseUrl, 'POST', '/api/auth/login', null, {
      username: `barista_${testSlug}`,
      password: 'BaristaPassword123',
      tenantSlug: testSlug
    });
    const cashierToken = cashierLogin.data.token;
    const baristaToken = baristaLogin.data.token;

    // Verifikasi Kasir & Barista ditolak (403) saat mencoba mengubah menu/kategori/bahan baku di backend
    const cashierCreateMenu = await apiRequest(baseUrl, 'POST', '/api/products', cashierToken, {
      name: 'Menu Ilegal Kasir',
      sellPrice: 10000
    });
    const baristaCreateCategory = await apiRequest(baseUrl, 'POST', '/api/categories', baristaToken, {
      name: 'Kategori Ilegal Barista'
    });
    const cashierCreateIng = await apiRequest(baseUrl, 'POST', '/api/ingredients', cashierToken, {
      name: 'Bahan Ilegal Kasir',
      unit: 'gram'
    });
    assert(
      cashierCreateMenu.status === 403 && baristaCreateCategory.status === 403 && cashierCreateIng.status === 403,
      'RBAC Backend menolak Kasir & Barista memodifikasi Produk (403), Kategori (403), dan Bahan Baku (403)',
      `menu=${cashierCreateMenu.status}, cat=${baristaCreateCategory.status}, ing=${cashierCreateIng.status}`
    );

    // Verifikasi Barista bisa melihat stok bahan baku tetapi harga beli (buyPrice) disembunyikan
    const baristaIngList = await apiRequest(baseUrl, 'GET', '/api/ingredients', baristaToken);
    assert(
      baristaIngList.status === 200 &&
        Array.isArray(baristaIngList.data) &&
        baristaIngList.data.length > 0 &&
        baristaIngList.data[0].buyPrice === undefined,
      'Barista dapat membaca stok bahan baku tetapi field rahasia HPP (buyPrice) disensor oleh server',
      JSON.stringify(baristaIngList.data?.[0])
    );

    // ─── 4. BILLING / LANGGANAN: EXPIRED READ-ONLY & RENEW ──────────────────
    console.log('\n📌 [4/7] Menguji Siklus Langganan: Trial Habis -> Mode Read-Only -> Perpanjangan Mandiri...');

    // Simulasikan masa trial habis pada tenant
    await prisma.tenant.update({
      where: { id: createdTenantId },
      data: {
        status: 'TRIAL',
        trialEndsAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) // Expired 2 hari lalu
      }
    });

    const subStatusExpired = await apiRequest(baseUrl, 'GET', '/api/tenants/my-subscription', ownerToken);
    assert(
      subStatusExpired.status === 200 && subStatusExpired.data.subscription?.isReadOnly === true,
      'GET /api/tenants/my-subscription mendeteksi trial berakhir dan mengaktifkan flag isReadOnly: true',
      JSON.stringify(subStatusExpired.data?.subscription)
    );

    // Pastikan saat Read-Only: GET data tetap bisa diakses (tidak kehilangan data), tapi POST/PUT/DELETE ditolak 402
    const readProductsDuringExpired = await apiRequest(baseUrl, 'GET', '/api/products', ownerToken);
    const writeProductDuringExpired = await apiRequest(baseUrl, 'POST', '/api/products/import-csv', ownerToken, {
      rows: [{ name: 'Menu Saat Expired', category: 'Minuman', sellPrice: 20000 }]
    });
    assert(
      readProductsDuringExpired.status === 200 &&
        writeProductDuringExpired.status === 402 &&
        writeProductDuringExpired.data.code === 'SUBSCRIPTION_EXPIRED_READ_ONLY',
      'Saat langganan habis: Akses baca (GET) tetap diizinkan (200), sedangkan mutasi data ditolak 402 SUBSCRIPTION_EXPIRED_READ_ONLY',
      `GET=${readProductsDuringExpired.status}, POST=${writeProductDuringExpired.status} (${writeProductDuringExpired.data?.code})`
    );

    // Pastikan aktivasi gratis tanpa pembayaran ditolak keras (402 PAYMENT_REQUIRED_USE_CHECKOUT)
    const unpaidRenewRes = await apiRequest(baseUrl, 'POST', '/api/tenants/my-subscription/renew', ownerToken, {
      planCode: 'STARTER',
      billingCycle: 'MONTHLY',
      paymentReference: 'FAKE-UNPAID-REF'
    });
    assert(
      unpaidRenewRes.status === 402 && unpaidRenewRes.data.code === 'PAYMENT_REQUIRED_USE_CHECKOUT',
      'POST /api/tenants/my-subscription/renew menolak aktivasi gratis tanpa invoice PAID (402 PAYMENT_REQUIRED_USE_CHECKOUT)',
      JSON.stringify(unpaidRenewRes.data)
    );

    // Buat invoice pembayaran nyata via /api/payments/saas/create-invoice & simulasikan settlement PAID
    const createInvRes = await apiRequest(baseUrl, 'POST', '/api/payments/saas/create-invoice', ownerToken, {
      planCode: 'STARTER',
      billingCycle: 'MONTHLY'
    });
    const createdInvoice = createInvRes.data?.invoice;
    assert(
      createInvRes.status === 200 && Boolean(createdInvoice?.id && createdInvoice?.invoiceNumber),
      'POST /api/payments/saas/create-invoice berhasil membuat tagihan langganan saat Mode Read-Only',
      JSON.stringify(createInvRes.data)
    );

    await prisma.invoice.update({
      where: { id: createdInvoice.id },
      data: { status: 'PAID', paidAt: new Date() }
    });

    // Perpanjang langganan dengan invoice yang sudah terverifikasi PAID
    const renewRes = await apiRequest(baseUrl, 'POST', '/api/tenants/my-subscription/renew', ownerToken, {
      planCode: 'STARTER',
      billingCycle: 'MONTHLY',
      paymentReference: createdInvoice.invoiceNumber
    });
    assert(
      renewRes.status === 200 && renewRes.data.success === true && renewRes.data.tenantStatus === 'ACTIVE',
      'POST /api/tenants/my-subscription/renew mengaktifkan kembali langganan setelah invoice PAID terverifikasi',
      JSON.stringify(renewRes.data)
    );

    // Pastikan invoice PAID yang sama tidak bisa direplay ulang
    const replayRenewRes = await apiRequest(baseUrl, 'POST', '/api/tenants/my-subscription/renew', ownerToken, {
      planCode: 'STARTER',
      billingCycle: 'MONTHLY',
      paymentReference: createdInvoice.invoiceNumber
    });
    assert(
      replayRenewRes.status === 409 && replayRenewRes.data.code === 'INVOICE_ALREADY_REDEEMED',
      'POST /api/tenants/my-subscription/renew menolak replay invoice PAID yang sudah dipakai (409)',
      JSON.stringify(replayRenewRes.data)
    );

    // ─── 5. IMPOR / EKSPOR MANDIRI CSV & JSON SNAPSHOT ──────────────────────
    console.log('\n📌 [5/7] Menguji Impor/Ekspor Mandiri CSV (Menu & Bahan Baku) serta Full JSON Snapshot...');

    const csvProducts = [
      'name,category,stationTarget,barcode,buyPrice,sellPrice,stock,minStock,status',
      'Matcha Latte Ceremonial,Minuman,BAR,8997770001,12000,32000,45,5,Aktif',
      'Croissant Almond Butter,Makanan,KITCHEN,8997770002,10000,26000,20,3,Aktif'
    ].join('\n');

    const importProdRes = await apiRequest(baseUrl, 'POST', '/api/products/import-csv', ownerToken, {
      csvText: csvProducts
    });
    assert(
      importProdRes.status === 200 && importProdRes.data.createdCount === 2,
      'POST /api/products/import-csv berhasil mengimpor 2 menu baru beserta kategori & stationTarget dari CSV',
      JSON.stringify(importProdRes.data)
    );

    const exportProdRes = await apiRequest(baseUrl, 'GET', '/api/products/export-csv?format=json', ownerToken);
    assert(
      exportProdRes.status === 200 &&
        exportProdRes.data.csv.includes('Matcha Latte Ceremonial') &&
        exportProdRes.data.csv.includes('Croissant Almond Butter'),
      'GET /api/products/export-csv mengekspor katalog menu tenant dalam format CSV dengan akurat'
    );

    const csvIngredients = [
      'name,category,unit,stock,minStock,buyPrice',
      'Bubuk Matcha Uji,RAW_MATERIAL,gram,500,50,450',
      'Almond Slice Panggang,RAW_MATERIAL,gram,800,100,180'
    ].join('\n');

    const importIngRes = await apiRequest(baseUrl, 'POST', '/api/ingredients/import-csv', ownerToken, {
      csvText: csvIngredients
    });
    assert(
      importIngRes.status === 200 && importIngRes.data.createdCount === 2,
      'POST /api/ingredients/import-csv berhasil mengimpor 2 bahan baku baru dari CSV',
      JSON.stringify(importIngRes.data)
    );

    const exportIngRes = await apiRequest(baseUrl, 'GET', '/api/ingredients/export-csv?format=json', ownerToken);
    assert(
      exportIngRes.status === 200 && exportIngRes.data.csv.includes('Bubuk Matcha Uji'),
      'GET /api/ingredients/export-csv mengekspor daftar bahan baku tenant dalam format CSV'
    );

    const fullExportRes = await apiRequest(baseUrl, 'GET', '/api/tenant-reset/export', ownerToken);
    assert(
      fullExportRes.status === 200 &&
        fullExportRes.data.metadata?.sourceTenantId === createdTenantId &&
        Array.isArray(fullExportRes.data.data?.products) &&
        fullExportRes.data.data.products.length >= 2,
      'GET /api/tenant-reset/export mengekspor snapshot JSON lengkap khusus milik tenant aktif',
      `sourceTenantId=${fullExportRes.data?.metadata?.sourceTenantId}`
    );

    // ─── 6. OPERASI OFFLINE IDEMPOTEN & PENANGANAN KONFLIK SINKRONISASI ─────
    console.log('\n📌 [6/7] Menguji Sinkronisasi Transaksi Offline Idempoten & Deteksi Konflik Harga/Stok...');

    const matchaProduct = exportProdRes.data.rows.find((p) => p.name === 'Matcha Latte Ceremonial');
    const offlineId = `OFFLINE-${createdTenantId}-${Date.now()}`;

    // Kirim transaksi offline dengan harga lama (Rp 30.000 vs harga server Rp 32.000) dan qty melebihi stok (qty 50 vs stok 45)
    const offlineOrderPayload = {
      orders: [
        {
          offlineId,
          customerName: 'Tamu Offline Sync',
          items: [
            {
              productId: matchaProduct.id,
              qty: 50,
              price: 30000,
              notes: 'Less Ice'
            }
          ],
          subtotal: 1500000,
          tax: 165000,
          serviceCharge: 75000,
          total: 1740000,
          discount: 0,
          paymentMethod: 'Tunai',
          isPaid: true,
          createdAt: new Date().toISOString(),
          paidAt: new Date().toISOString()
        }
      ]
    };

    const syncRes1 = await apiRequest(baseUrl, 'POST', '/api/orders/sync', cashierToken, offlineOrderPayload);
    const conflictTypes = (syncRes1.data.conflicts || []).map((c) => c.type);
    assert(
      syncRes1.status === 200 &&
        syncRes1.data.orders.length === 1 &&
        conflictTypes.includes('PRICE_CHANGED_DURING_OFFLINE') &&
        conflictTypes.includes('STOCK_DEFICIT_BUFFER_APPLIED'),
      'POST /api/orders/sync menerima transaksi kasir offline dan mendeteksi konflik PRICE_CHANGED_DURING_OFFLINE & STOCK_DEFICIT_BUFFER_APPLIED',
      JSON.stringify(syncRes1.data.conflicts)
    );

    // Kirim ulang offlineId yang sama persis (uji idempotensi anti double-submit)
    const syncRes2 = await apiRequest(baseUrl, 'POST', '/api/orders/sync', cashierToken, offlineOrderPayload);
    assert(
      syncRes2.status === 200 &&
        syncRes2.data.skippedDuplicateCount === 1 &&
        syncRes2.data.orders[0].id === syncRes1.data.orders[0].id,
      'POST /api/orders/sync bersifat IDEMPOTEN: pengiriman ulang offlineId yang sama tidak membuat order ganda (skippedDuplicateCount = 1)',
      JSON.stringify({ skippedDuplicateCount: syncRes2.data.skippedDuplicateCount })
    );

    // ─── 7. HAK TENANT MENGHAPUS DATA & MENONAKTIFKAN AKUN MANDIRI ──────────
    console.log('\n📌 [7/7] Menguji Hak Tenant Menghapus Seluruh Data & Menonaktifkan Akun Mandiri...');

    const deleteAccRes = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/delete-account', ownerToken, {
      confirmation: 'HAPUS-AKUN-PERMANEN',
      password: 'PasswordKuat123!'
    });
    assert(
      deleteAccRes.status === 200 && deleteAccRes.data.success === true,
      'POST /api/tenant-reset/delete-account menghapus data operasional tenant & menonaktifkan akun secara mandiri',
      JSON.stringify(deleteAccRes.data)
    );

    const postDeleteAccess = await apiRequest(baseUrl, 'GET', '/api/products', ownerToken);
    assert(
      postDeleteAccess.status === 403 && postDeleteAccess.data.code === 'TENANT_INACTIVE',
      'Akses ke tenant yang telah dihapus/dinonaktifkan langsung ditolak dengan 403 TENANT_INACTIVE',
      JSON.stringify(postDeleteAccess.data)
    );

  } finally {
    // Cleanup test tenant completely from DB
    if (createdTenantId) {
      try {
        await prisma.auditLog.deleteMany({ where: { tenantId: createdTenantId } }).catch(() => {});
        await prisma.paymentTransaction.deleteMany({ where: { tenantId: createdTenantId } }).catch(() => {});
        await prisma.invoice.deleteMany({ where: { tenantId: createdTenantId } }).catch(() => {});
        await prisma.subscription.deleteMany({ where: { tenantId: createdTenantId } }).catch(() => {});
        await prisma.tenantPaymentConfig.deleteMany({ where: { tenantId: createdTenantId } }).catch(() => {});
        await prisma.settings.deleteMany({ where: { tenantId: createdTenantId } }).catch(() => {});
        await prisma.tenantMembership.deleteMany({ where: { tenantId: createdTenantId } }).catch(() => {});
        await prisma.user.deleteMany({ where: { tenantId: createdTenantId } }).catch(() => {});
        await prisma.outlet.deleteMany({ where: { tenantId: createdTenantId } }).catch(() => {});
        await prisma.tenant.delete({ where: { id: createdTenantId } }).catch(() => {});
      } catch (cleanupErr) {
        console.warn('Cleanup warning:', cleanupErr.message);
      }
    }
    server.close();
  }

  console.log('\n==================================================================');
  console.log(`📊 HASIL VERIFIKASI FASE 3: ${passed} PASSED, ${failed} FAILED`);
  console.log('==================================================================');
  if (failed > 0) process.exit(1);
  process.exit(0);
}

runTests().catch((err) => {
  console.error('Fatal Test Error:', err);
  process.exit(1);
});
