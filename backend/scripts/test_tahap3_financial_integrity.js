/**
 * TAHAP 3 FINANCIAL INTEGRITY, RBAC, CONCURRENCY & RECONCILIATION SUITE (P0/P1)
 * Memverifikasi seluruh hardening Tahap 3 secara end-to-end:
 * 1. Server-Authoritative Pricing, Validasi Qty, Stok Atomik, & Voucher
 * 2. Concurrent Void Anti-TOCTOU (Zero Double-Restock), Reversal Voucher & Debt, KDS Guard
 * 3. RBAC Enforcement Menyeluruh & Validasi Input Operasional + Masking Settings
 * 4. Reservasi Anti-TOCTOU Check-In / Cancel Refund, Immutability DP, Table Status, & Zero DP Double-Counting
 * 5. Isolasi Shift Auto-Cutoff (AUTO_CLOSED_UNVERIFIED), Segregasi Petty Cash, & Approval Restock CashFlow
 * 6. Hardening Absensi (GPS Wajib, Tutup Bypass PIN userId/username, forceClockOut Supervisor, sync-offline)
 * 7. Backup Restore Signature HMAC-SHA256, Proteksi Template Vertical, & Owner-Only Guards
 */

require('dotenv').config();
require('ts-node').register({ transpileOnly: true });

const express = require('express');
const http = require('http');
const prisma = require('../src/db').default;
const { resolveTableStatus } = require('../src/utils/tableStatus');

// Load index first to initialize emitToTenant
require('../src/index');

const authRouter = require('../src/routes/auth').default;
const usersRouter = require('../src/routes/users').default;
const settingsRouter = require('../src/routes/settings').default;
const categoriesRouter = require('../src/routes/categories').default;
const productsRouter = require('../src/routes/products').default;
const ingredientsRouter = require('../src/routes/ingredients').default;
const recipesRouter = require('../src/routes/recipes').default;
const wasteRouter = require('../src/routes/waste').default;
const tablesRouter = require('../src/routes/tables').default;
const vouchersRouter = require('../src/routes/vouchers').default;
const ordersRouter = require('../src/routes/orders').default;
const kdsRouter = require('../src/routes/kds').default;
const reservationsRouter = require('../src/routes/reservations').default;
const shiftsRouter = require('../src/routes/shifts').default;
const cashflowRouter = require('../src/routes/cashflow').default;
const attendanceRouter = require('../src/routes/attendance').default;
const analyticsRouter = require('../src/routes/analytics').default;
const databaseRouter = require('../src/routes/database').default;
const tenantResetRouter = require('../src/routes/tenantReset').default;

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/auth', authRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/categories', categoriesRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/ingredients', ingredientsRouter);
  app.use('/api/recipes', recipesRouter);
  app.use('/api/waste', wasteRouter);
  app.use('/api/tables', tablesRouter);
  app.use('/api/vouchers', vouchersRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/kds', kdsRouter);
  app.use('/api/reservations', reservationsRouter);
  app.use('/api/shifts', shiftsRouter);
  app.use('/api/cashflow', cashflowRouter);
  app.use('/api/attendance', attendanceRouter);
  app.use('/api/analytics', analyticsRouter);
  app.use('/api/database', databaseRouter);
  app.use('/api/tenant-reset', tenantResetRouter);
  return http.createServer(app);
}

async function apiRequest(baseUrl, method, urlPath, token, body, extraHeaders = {}) {
  const headers = { 'Content-Type': 'application/json', ...extraHeaders };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await res.json().catch(() => ({}))
    : await res.text();
  return { status: res.status, data };
}

async function cleanupTenant(tenantId) {
  if (!tenantId) return;
  try {
    const orders = await prisma.order.findMany({ where: { tenantId }, select: { id: true } });
    const orderIds = orders.map(o => o.id);
    if (orderIds.length > 0) {
      await prisma.orderItem.deleteMany({ where: { orderId: { in: orderIds } } }).catch(() => {});
      await prisma.paymentTransaction.deleteMany({ where: { orderId: { in: orderIds } } }).catch(() => {});
    }
    await prisma.order.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.debtPayment.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.debt.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.reservation.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.cashFlow.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.shift.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.attendance.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.wasteLog.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.ingredientLog.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.recipeItem.deleteMany({ where: { OR: [{ tenantId }, { product: { tenantId } }] } }).catch(() => {});
    await prisma.voucher.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.product.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.category.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.ingredient.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.table.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.customer.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.auditLog.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.invoice.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.subscription.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenantPaymentConfig.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.settings.deleteMany({ where: { tenantId } }).catch(() => {});
    const memberships = await prisma.tenantMembership.findMany({ where: { tenantId }, select: { userId: true } });
    const userIds = memberships.map(m => m.userId);
    await prisma.tenantMembership.deleteMany({ where: { tenantId } }).catch(() => {});
    if (userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
    }
    await prisma.outlet.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {});
  } catch (err) {
    console.warn(`Cleanup warning for ${tenantId}:`, err.message);
  }
}

async function runTests() {
  console.log('======================================================================');
  console.log('💰 TAHAP 3 FINANCIAL INTEGRITY, CONCURRENCY & RBAC SUITE (P0/P1)');
  console.log('======================================================================\n');

  const server = createTestServer();
  await new Promise(resolve => server.listen(0, resolve));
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
  const slugA = `t3a${suffix}`;
  const slugB = `t3b${suffix}`;
  const ownerPwd = 'OwnerPass123!';

  const getOtpToken = async (target) => {
    const reqOtp = await apiRequest(baseUrl, 'POST', '/api/auth/request-otp', null, { target, channel: 'WHATSAPP' });
    const verOtp = await apiRequest(baseUrl, 'POST', '/api/auth/verify-otp', null, { target, otp: reqOtp.data?.otpPreview });
    return verOtp.data?.verificationToken;
  };

  try {
    // ─── SETUP TENANT A & TENANT B ────────────────────────────────────────
    const verA = await getOtpToken(`081351${suffix}`);
    const regA = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: `Kafe Tahap3 A ${suffix}`,
      slug: slugA,
      ownerPassword: ownerPwd,
      businessType: 'CAFE',
      verificationToken: verA
    });
    const tenantA = regA.data?.user?.tenantId;
    const ownerTokenA = regA.data?.token;
    const ownerUserA = regA.data?.user;
    createdTenantIds.push(tenantA);

    const verB = await getOtpToken(`081352${suffix}`);
    const regB = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: `Kafe Tahap3 B ${suffix}`,
      slug: slugB,
      ownerPassword: ownerPwd,
      businessType: 'CAFE',
      verificationToken: verB
    });
    const tenantB = regB.data?.user?.tenantId;
    const ownerUserB = regB.data?.user;
    createdTenantIds.push(tenantB);

    assert(Boolean(tenantA && ownerTokenA && tenantB), 'Setup 2 tenant CAFE terisolasi berhasil');

    // Configure Settings Tenant A
    await apiRequest(baseUrl, 'PUT', '/api/settings', ownerTokenA, {
      storeName: `Kafe Tahap3 A`,
      taxRate: 10,
      serviceCharge: 5,
      includeTax: false,
      allowSaleWhenOutOfStock: false,
      ingredientTrackingEnabled: true,
      enableAttendance: true,
      enableGpsValidation: true,
      enableCameraPhoto: false,
      storeLatitude: -6.2,
      storeLongitude: 106.816666,
      gpsRadiusMeters: 200,
      wifiPassword: 'RAHASIA-WIFI-OWNER',
      accountNumber: '1234567890-BCA',
      enableKDS: true,
      timezone: 'Asia/Jakarta'
    });

    // Create Cashier & Barista in Tenant A
    const cashierUsername = `kasir3_${suffix}`;
    const baristaUsername = `barista3_${suffix}`;
    const createCashier = await apiRequest(baseUrl, 'POST', '/api/users', ownerTokenA, {
      name: 'Kasir Tahap 3',
      username: cashierUsername,
      password: 'StaffPass123!',
      pin: '445566',
      role: 'CASHIER'
    });
    const createBarista = await apiRequest(baseUrl, 'POST', '/api/users', ownerTokenA, {
      name: 'Barista Tahap 3',
      username: baristaUsername,
      password: 'StaffPass123!',
      pin: '778899',
      role: 'BARISTA'
    });
    const cashierId = createCashier.data?.id;

    const loginCashier = await apiRequest(baseUrl, 'POST', '/api/auth/login', null, {
      username: cashierUsername,
      password: 'StaffPass123!',
      tenantSlug: slugA
    });
    const cashierTokenA = loginCashier.data?.token;

    const loginBarista = await apiRequest(baseUrl, 'POST', '/api/auth/login', null, {
      username: baristaUsername,
      password: 'StaffPass123!',
      tenantSlug: slugA
    });
    const baristaTokenA = loginBarista.data?.token;

    assert(Boolean(cashierTokenA && baristaTokenA), 'Login staf Kasir & Barista berhasil');

    // Create Category, Ingredient, Products, Tables, Voucher
    const catBar = await apiRequest(baseUrl, 'POST', '/api/categories', ownerTokenA, {
      name: 'Coffee Bar',
      printerTarget: 'BAR',
      stationTarget: 'BAR'
    });
    const ingKopi = await apiRequest(baseUrl, 'POST', '/api/ingredients', ownerTokenA, {
      name: 'Biji Kopi Arabica',
      unit: 'gram',
      stock: 100,
      minStock: 10,
      buyPrice: 200,
      category: 'DRINK'
    });
    const prodLatte = await apiRequest(baseUrl, 'POST', '/api/products', ownerTokenA, {
      name: 'Caffe Latte',
      categoryId: catBar.data.id,
      sellPrice: 30000,
      buyPrice: 4000,
      stock: 50,
      recipes: [{ ingredientId: ingKopi.data.id, qtyPerServing: 20 }]
    });
    const prodSnack = await apiRequest(baseUrl, 'POST', '/api/products', ownerTokenA, {
      name: 'Butter Croissant',
      categoryId: catBar.data.id,
      sellPrice: 25000,
      buyPrice: 10000,
      stock: 5
    });
    const table1 = await apiRequest(baseUrl, 'POST', '/api/tables', ownerTokenA, {
      tableNo: `T1-${suffix}`,
      name: 'Meja 1',
      capacity: 4
    });
    const table2 = await apiRequest(baseUrl, 'POST', '/api/tables', ownerTokenA, {
      tableNo: `T2-${suffix}`,
      name: 'Meja 2',
      capacity: 4
    });
    const voucherRes = await apiRequest(baseUrl, 'POST', '/api/vouchers', ownerTokenA, {
      code: `HEMAT5K${suffix}`,
      description: 'Diskon 5000',
      type: 'FIXED',
      amount: 5000,
      minSpend: 20000,
      maxUsage: 2
    });
    const voucherId = voucherRes.data?.id;
    assert(voucherRes.status === 201 && Boolean(voucherId), 'Owner berhasil membuat voucher FIXED Rp 5.000', `status=${voucherRes.status}, data=${JSON.stringify(voucherRes.data)}`);

    // Clock-In Owner (GPS valid) & Buka Shift awal untuk uji POS Group 1 & 2
    const ownerClockIn = await apiRequest(baseUrl, 'POST', '/api/attendance/clock', ownerTokenA, {
      type: 'IN',
      latitude: -6.2,
      longitude: 106.816666
    });
    assert(ownerClockIn.status === 200, 'Owner Clock-In dengan koordinat GPS valid berhasil');
    const shiftInit = await apiRequest(baseUrl, 'POST', '/api/shifts/open', ownerTokenA, { saldoAwal: 0 });
    assert(shiftInit.status === 201, 'Owner membuka shift awal untuk transaksi uji POS');

    // ─── 1. PRICING SERVER-AUTHORITATIVE, QTY, STOK ATOMIK & VOUCHER ──────
    console.log('\n1️⃣  Menguji Server-Authoritative Pricing, Validasi Qty, Stok Atomik & Voucher...');

    const negQtyRes = await apiRequest(baseUrl, 'POST', '/api/orders', cashierTokenA, {
      customerName: 'Fraud Qty Negatif',
      items: [{ productId: prodSnack.data.id, qty: -2, price: 25000 }],
      paymentMethod: 'Tunai',
      isPaid: true
    });
    assert(negQtyRes.status === 400, 'Order dengan qty negatif (-2) ditolak (400)', `status=${negQtyRes.status}`);

    const zeroQtyRes = await apiRequest(baseUrl, 'POST', '/api/orders', cashierTokenA, {
      customerName: 'Fraud Qty Nol',
      items: [{ productId: prodSnack.data.id, qty: 0, price: 25000 }],
      paymentMethod: 'Tunai',
      isPaid: true
    });
    assert(zeroQtyRes.status === 400, 'Order dengan qty = 0 ditolak (400)', `status=${zeroQtyRes.status}`);

    const tamperPriceRes = await apiRequest(baseUrl, 'POST', '/api/orders', cashierTokenA, {
      customerName: 'Fraud Tamper Harga',
      items: [{ productId: prodSnack.data.id, qty: 1, price: 1 }],
      subtotal: 1,
      tax: 0,
      serviceCharge: 0,
      total: 1,
      dpApplied: 999999,
      paymentMethod: 'Tunai',
      isPaid: true
    });
    const tamperOrd = tamperPriceRes.data?.order;
    // DB price 25000 + tax 10% (2500) + service 5% (1250) = 28750, dpApplied = 0
    assert(
      tamperPriceRes.status === 201 &&
        tamperOrd?.subtotal === 25000 &&
        tamperOrd?.total === 28750 &&
        tamperOrd?.dpApplied === 0,
      'Harga client (Rp 1), total palsu, & dpApplied palsu diabaikan server (total otoritatif = Rp 28.750, dpApplied = 0)',
      `status=${tamperPriceRes.status}, sub=${tamperOrd?.subtotal}, total=${tamperOrd?.total}, dp=${tamperOrd?.dpApplied}`
    );

    const cashierDiscountRes = await apiRequest(baseUrl, 'POST', '/api/orders', cashierTokenA, {
      customerName: 'Kasir Coba Diskon Manual',
      items: [{ productId: prodSnack.data.id, qty: 1 }],
      discount: 5000,
      paymentMethod: 'Tunai',
      isPaid: true
    });
    assert(
      cashierDiscountRes.status === 403,
      'Kasir ditolak (403) saat memberi diskon manual tanpa izin pos.discount',
      `status=${cashierDiscountRes.status}`
    );

    // Stok Croissant sekarang 4 (5 - 1). Coba beli 10 -> harus ditolak 400 (allowSaleWhenOutOfStock=false)
    const oversellRes = await apiRequest(baseUrl, 'POST', '/api/orders', cashierTokenA, {
      customerName: 'Oversell Test',
      items: [{ productId: prodSnack.data.id, qty: 10 }],
      paymentMethod: 'Tunai',
      isPaid: true
    });
    const snackAfterOversell = await prisma.product.findUnique({ where: { id: prodSnack.data.id } });
    assert(
      oversellRes.status === 400 && snackAfterOversell?.stock === 4,
      'Conditional atomic stock menolak oversell (qty 10 > stok 4) dan stok tetap 4',
      `status=${oversellRes.status}, stock=${snackAfterOversell?.stock}`
    );

    // ─── 2. CONCURRENT VOID ANTI-TOCTOU, VOUCHER/DEBT REVERSAL, & KDS ─────
    console.log('\n2️⃣  Menguji Concurrent Void Anti-TOCTOU, Reversal Voucher/Debt, & KDS Guard...');

    // Order Latte qty 2 (pakai 40g Biji Kopi -> 100 -> 60) + Voucher HEMAT5K (usedCount 0 -> 1)
    const latteOrdRes = await apiRequest(baseUrl, 'POST', '/api/orders', ownerTokenA, {
      customerName: 'Pelanggan Void Test',
      items: [{ productId: prodLatte.data.id, qty: 2 }],
      voucherId,
      paymentMethod: 'Tunai',
      isPaid: true
    });
    const latteOrdId = latteOrdRes.data?.order?.id;
    const ingAfterSale = await prisma.ingredient.findUnique({ where: { id: ingKopi.data.id } });
    const vAfterSale = await prisma.voucher.findUnique({ where: { id: voucherId } });
    assert(
      latteOrdRes.status === 201 && ingAfterSale?.stock === 60 && vAfterSale?.usedCount === 1,
      'Order dengan resep & voucher memotong 40g bahan (100 -> 60) dan menaikkan voucher usedCount (0 -> 1)',
      `stock=${ingAfterSale?.stock}, usedCount=${vAfterSale?.usedCount}`
    );

    // KDS block Cancelled on Paid order
    const kdsCancelPaid = await apiRequest(baseUrl, 'PATCH', `/api/kds/${latteOrdId}/status`, baristaTokenA, {
      kdsStatus: 'Cancelled'
    });
    assert(
      kdsCancelPaid.status === 400 && kdsCancelPaid.data?.code === 'CANNOT_CANCEL_PAID_ORDER_KDS',
      'KDS menolak perubahan status ke Cancelled untuk pesanan berstatus Paid',
      `status=${kdsCancelPaid.status}, code=${kdsCancelPaid.data?.code}`
    );

    // Concurrent double-void race!
    const [void1, void2] = await Promise.all([
      apiRequest(baseUrl, 'PATCH', `/api/orders/${latteOrdId}/void`, ownerTokenA, { reason: 'Race Void 1' }),
      apiRequest(baseUrl, 'PATCH', `/api/orders/${latteOrdId}/void`, ownerTokenA, { reason: 'Race Void 2' })
    ]);
    const voidStatuses = [void1.status, void2.status].sort();
    const ingAfterVoid = await prisma.ingredient.findUnique({ where: { id: ingKopi.data.id } });
    const vAfterVoid = await prisma.voucher.findUnique({ where: { id: voucherId } });
    assert(
      voidStatuses[0] === 200 && voidStatuses[1] >= 400 && ingAfterVoid?.stock === 100 && vAfterVoid?.usedCount === 0,
      'Concurrent Void (2x paralel) hanya sukses 1x: stok kembali tepat ke 100g (0 double-restock) & voucher usedCount kembali 0',
      `statuses=${voidStatuses.join(',')}, stock=${ingAfterVoid?.stock}, usedCount=${vAfterVoid?.usedCount}`
    );

    // KDS block mutation on Void order
    const kdsOnVoid = await apiRequest(baseUrl, 'PATCH', `/api/kds/${latteOrdId}/status`, baristaTokenA, {
      kdsStatus: 'Cooking'
    });
    assert(
      kdsOnVoid.status === 400 && kdsOnVoid.data?.code === 'ORDER_IS_VOID',
      'KDS menolak perubahan status pada order yang sudah Void',
      `status=${kdsOnVoid.status}`
    );

    // Void Piutang order cancels linked Debt
    const memberCust = await prisma.customer.create({
      data: { tenantId: tenantA, name: 'Member Piutang Void', phone: `08199${suffix}` }
    });
    const debtOrdRes = await apiRequest(baseUrl, 'POST', '/api/orders', ownerTokenA, {
      customerName: memberCust.name,
      customerId: memberCust.id,
      items: [{ productId: prodSnack.data.id, qty: 1 }],
      paymentMethod: 'Piutang',
      isPaid: true
    });
    const debtOrdId = debtOrdRes.data?.order?.id;
    await apiRequest(baseUrl, 'PATCH', `/api/orders/${debtOrdId}/void`, ownerTokenA, { reason: 'Batal piutang' });
    const debtAfterVoid = await prisma.debt.findFirst({ where: { orderId: debtOrdId, tenantId: tenantA } });
    assert(
      debtAfterVoid && debtAfterVoid.status === 'Dibatalkan' && debtAfterVoid.remaining === 0,
      'Void pesanan Piutang otomatis membatalkan catatan Debt (status=Dibatalkan, remaining=0)',
      `status=${debtAfterVoid?.status}, remaining=${debtAfterVoid?.remaining}`
    );

    // ─── 3. RBAC ENFORCEMENT & INPUT VALIDATION OPERASIONAL ───────────────
    console.log('\n3️⃣  Menguji RBAC Enforcement & Validasi Input Operasional...');

    const [
      rCashierVoid,
      rCashierVoucher,
      rCashierDelTable,
      rCashierForceDetach,
      rCashierDbBackup,
      rCashierLossAnalytics,
      rCashierAttSummary,
      rCashierAutoCutoff,
      rBaristaRecipePut,
      rNegRecipeQty,
      rNegProdPrice,
      rCashierSettings,
      rOwnerSettings
    ] = await Promise.all([
      apiRequest(baseUrl, 'PATCH', `/api/orders/${tamperOrd.id}/void`, cashierTokenA, {}),
      apiRequest(baseUrl, 'POST', '/api/vouchers', cashierTokenA, { code: 'HACKV', name: 'Hack', type: 'PERCENT', amount: 50 }),
      apiRequest(baseUrl, 'DELETE', `/api/tables/${table2.data.id}`, cashierTokenA),
      apiRequest(baseUrl, 'POST', `/api/tables/${table1.data.id}/clear`, cashierTokenA, { forceDetach: true }),
      apiRequest(baseUrl, 'GET', '/api/database/backup', cashierTokenA),
      apiRequest(baseUrl, 'GET', '/api/ingredients/loss-analytics', cashierTokenA),
      apiRequest(baseUrl, 'GET', '/api/attendance/summary-individual', cashierTokenA),
      apiRequest(baseUrl, 'POST', '/api/shifts/auto-cutoff', cashierTokenA),
      apiRequest(baseUrl, 'PUT', `/api/recipes/product/${prodLatte.data.id}`, baristaTokenA, { items: [] }),
      apiRequest(baseUrl, 'PUT', `/api/recipes/product/${prodLatte.data.id}`, ownerTokenA, { items: [{ ingredientId: ingKopi.data.id, qtyPerServing: -5 }] }),
      apiRequest(baseUrl, 'POST', '/api/products', ownerTokenA, { name: 'Produk Negatif', categoryId: catBar.data.id, sellPrice: -1000, stock: 5 }),
      apiRequest(baseUrl, 'GET', '/api/settings', cashierTokenA),
      apiRequest(baseUrl, 'GET', '/api/settings', ownerTokenA)
    ]);

    assert(rCashierVoid.status === 403, 'Kasir ditolak (403) pada PATCH /orders/:id/void');
    assert(rCashierVoucher.status === 403, 'Kasir ditolak (403) pada POST /vouchers');
    assert(rCashierDelTable.status === 403, 'Kasir ditolak (403) pada DELETE /tables/:id');
    assert(rCashierForceDetach.status === 403, 'Kasir ditolak (403) pada POST /tables/:id/clear forceDetach=true');
    assert(rCashierDbBackup.status === 403, 'Kasir ditolak (403) pada GET /database/backup');
    assert(rCashierLossAnalytics.status === 403, 'Kasir ditolak (403) pada GET /ingredients/loss-analytics');
    assert(rCashierAttSummary.status === 403, 'Kasir ditolak (403) pada GET /attendance/summary-individual');
    assert(rCashierAutoCutoff.status === 403, 'Kasir ditolak (403) pada POST /shifts/auto-cutoff');
    assert(rBaristaRecipePut.status === 403, 'Barista ditolak (403) pada PUT /recipes/product/:id');
    assert(rNegRecipeQty.status === 400, 'PUT /recipes menolak qtyPerServing negatif (-5) dengan 400');
    assert(rNegProdPrice.status === 400, 'POST /products menolak sellPrice negatif (-1000) dengan 400');
    assert(
      rCashierSettings.status === 200 &&
        rCashierSettings.data?.wifiPassword === undefined &&
        rCashierSettings.data?.accountNumber === undefined &&
        rOwnerSettings.data?.wifiPassword === 'RAHASIA-WIFI-OWNER',
      'GET /settings menyembunyikan wifiPassword & accountNumber bagi Kasir namun tetap tampil bagi Owner'
    );

    // DELETE /ingredients/loss/:id menolak hapus log tipe Produksi
    const prodIngLog = await prisma.ingredientLog.findFirst({ where: { tenantId: tenantA, type: 'Produksi' } });
    if (prodIngLog) {
      const delProdLog = await apiRequest(baseUrl, 'DELETE', `/api/ingredients/loss/${prodIngLog.id}`, ownerTokenA);
      assert(
        delProdLog.status === 400 && delProdLog.data?.code === 'INVALID_LOSS_LOG_TYPE',
        'DELETE /ingredients/loss/:id menolak menghapus log Produksi (400 INVALID_LOSS_LOG_TYPE)',
        `status=${delProdLog.status}`
      );
    }

    // ─── 4. RESERVASI ANTI-TOCTOU, IMMUTABILITY, TABLE STATUS & DP RECON ──
    console.log('\n4️⃣  Menguji Reservasi Anti-TOCTOU, Immutability DP, Table Status, & Zero DP Double-Counting...');

    // Verify tableStatus.ts no longer gets stuck in RESERVED after window passed
    const releasedStatus = resolveTableStatus({ rawStatus: 'RESERVED', hasActiveOrder: false, hasUpcomingReservation: false });
    assert(
      releasedStatus === 'AVAILABLE',
      "tableStatus.resolveTableStatus melepaskan meja 'RESERVED' kembali ke 'AVAILABLE' saat jendela waktu lewat"
    );

    // Tutup shift awal & bersihkan order uji Group 1-3 agar rekonsiliasi DP Group 4 bersih 100%
    const sumInit = await apiRequest(baseUrl, 'GET', '/api/shifts/current-summary', ownerTokenA);
    await apiRequest(baseUrl, 'POST', '/api/shifts/close', ownerTokenA, { saldoFisikLaci: sumInit.data?.expectedCash || 0 });
    await prisma.cashFlow.deleteMany({ where: { tenantId: tenantA } });
    await prisma.orderItem.deleteMany({ where: { order: { tenantId: tenantA } } });
    await prisma.debt.deleteMany({ where: { tenantId: tenantA } });
    await prisma.order.deleteMany({ where: { tenantId: tenantA } });
    await prisma.shift.deleteMany({ where: { tenantId: tenantA } });

    // Reset tax/service to 0 for clean accounting arithmetic on DP reconciliation
    await apiRequest(baseUrl, 'PUT', '/api/settings', ownerTokenA, { taxRate: 0, serviceCharge: 0 });

    // Buka Shift baru modal 100.000 untuk rekonsiliasi DP bersih
    const openShiftA = await apiRequest(baseUrl, 'POST', '/api/shifts/open', ownerTokenA, { saldoAwal: 100000 });
    assert(openShiftA.status === 201, 'Owner buka shift modal Rp 100.000 berhasil');

    const todayStr = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
    // Reservation 1: DP 50.000 Tunai
    const resv1 = await apiRequest(baseUrl, 'POST', '/api/reservations', ownerTokenA, {
      customerName: 'Tamu DP Recon',
      phone: '08111111111',
      date: todayStr,
      time: '19:00',
      tableId: table1.data.id,
      guests: 2,
      dpAmount: 50000,
      paymentMethod: 'Tunai'
    });
    const resv1Id = resv1.data?.id;

    // Immutability & delete protection
    const tamperDpRes = await apiRequest(baseUrl, 'PUT', `/api/reservations/${resv1Id}`, ownerTokenA, { dpAmount: 999999 });
    const tamperStatusRes = await apiRequest(baseUrl, 'PUT', `/api/reservations/${resv1Id}`, ownerTokenA, { status: 'Lunas' });
    const delWithDpRes = await apiRequest(baseUrl, 'DELETE', `/api/reservations/${resv1Id}`, ownerTokenA);
    const cashierCancelRes = await apiRequest(baseUrl, 'POST', `/api/reservations/${resv1Id}/cancel`, cashierTokenA, { refundAction: 'REFUND' });

    assert(tamperDpRes.status === 400 && tamperDpRes.data?.code === 'DP_AMOUNT_IMMUTABLE', 'PUT /reservations/:id menolak perubahan dpAmount (400 DP_AMOUNT_IMMUTABLE)');
    assert(tamperStatusRes.status === 400 && tamperStatusRes.data?.code === 'RESERVATION_STATUS_IMMUTABLE', 'PUT /reservations/:id menolak perubahan status langsung (400)');
    assert(delWithDpRes.status === 400 && delWithDpRes.data?.code === 'CANNOT_DELETE_RESERVATION_WITH_DP', 'DELETE /reservations/:id menolak hard-delete reservasi ber-DP (400)');
    assert(cashierCancelRes.status === 403, 'Kasir ditolak (403) pada POST /reservations/:id/cancel');

    // Concurrent Check-In race (2x paralel -> hanya 1 sukses)
    const [ci1, ci2] = await Promise.all([
      apiRequest(baseUrl, 'POST', `/api/reservations/${resv1Id}/check-in`, ownerTokenA),
      apiRequest(baseUrl, 'POST', `/api/reservations/${resv1Id}/check-in`, ownerTokenA)
    ]);
    const ciStatuses = [ci1.status, ci2.status].sort();
    const resv1Orders = await prisma.order.findMany({ where: { tenantId: tenantA, reservationId: resv1Id } });
    assert(
      ciStatuses[0] === 201 && ciStatuses[1] === 409 && resv1Orders.length === 1,
      'Concurrent Check-In (2x paralel) hanya sukses 1x (201 & 409) dan membuat tepat 1 Order (0 double DP credit)',
      `statuses=${ciStatuses.join(',')}, orderCount=${resv1Orders.length}`
    );

    // Block cancel after Checked-In
    const cancelCheckedIn = await apiRequest(baseUrl, 'POST', `/api/reservations/${resv1Id}/cancel`, ownerTokenA, { refundAction: 'REFUND' });
    assert(
      cancelCheckedIn.status === 400 && cancelCheckedIn.data?.code === 'CANNOT_CANCEL_CHECKED_IN_RESERVATION',
      'Cancel ditolak (400) untuk reservasi yang sudah Checked-In'
    );

    // Reservation 2: DP 40.000 Tunai -> Concurrent Cancel Refund race (2x paralel -> hanya 1 refund CashFlow!)
    const resv2 = await apiRequest(baseUrl, 'POST', '/api/reservations', ownerTokenA, {
      customerName: 'Tamu Race Refund',
      phone: '08122222222',
      date: todayStr,
      time: '20:00',
      tableId: table2.data.id,
      guests: 2,
      dpAmount: 40000,
      paymentMethod: 'Tunai'
    });
    const resv2Id = resv2.data?.id;
    const [can1, can2] = await Promise.all([
      apiRequest(baseUrl, 'POST', `/api/reservations/${resv2Id}/cancel`, ownerTokenA, { refundAction: 'REFUND' }),
      apiRequest(baseUrl, 'POST', `/api/reservations/${resv2Id}/cancel`, ownerTokenA, { refundAction: 'REFUND' })
    ]);
    const canStatuses = [can1.status, can2.status].sort();
    const refundLogs = await prisma.cashFlow.findMany({
      where: { tenantId: tenantA, description: { contains: `Refund DP Reservasi #${resv2Id}` } }
    });
    assert(
      canStatuses[0] === 200 && (canStatuses[1] === 400 || canStatuses[1] === 409) && refundLogs.length === 1,
      'Concurrent Cancel Refund (2x paralel) hanya sukses 1x & mencatat tepat 1 entri refund CashFlow (0 double refund)',
      `statuses=${canStatuses.join(',')}, refundLogs=${refundLogs.length}`
    );

    // Order Rp 150.000 di Table 1 (mewarisi dpApplied = 50.000) -> Lunasi Tunai (sisa 100.000)
    const dpOrderCreate = await apiRequest(baseUrl, 'POST', '/api/orders', ownerTokenA, {
      customerName: 'Tamu DP Recon',
      tableId: table1.data.id,
      items: [{ productId: prodLatte.data.id, qty: 5 }], // 5 * 30000 = 150.000
      isPaid: false
    });
    const dpOrdId = dpOrderCreate.data?.order?.id;
    // Uji PATCH /:id/payment mengabaikan forged body.total: 1
    const dpPayRes = await apiRequest(baseUrl, 'PATCH', `/api/orders/${dpOrdId}/payment`, ownerTokenA, {
      paymentMethod: 'Tunai',
      total: 1
    });
    const paidDpOrd = dpPayRes.data?.orders?.[0] || dpPayRes.data?.order;
    assert(
      dpPayRes.status === 200 && paidDpOrd?.total === 150000 && paidDpOrd?.dpApplied === 50000,
      'Pelunasan order reservasi mengabaikan forged body.total=1 (total=150.000, dpApplied=50.000)',
      `status=${dpPayRes.status}, total=${paidDpOrd?.total}, dp=${paidDpOrd?.dpApplied}`
    );

    // Cek CashFlow Summary drawerBalance = modal 100k + DP1 50k + DP2 40k - Refund2 40k + NetOrder1 (150k - 50k = 100k) = 250.000
    const cfSummary = await apiRequest(baseUrl, 'GET', '/api/cashflow/summary', ownerTokenA);
    assert(
      cfSummary.status === 200 && cfSummary.data?.drawerBalance === 250000,
      'GET /api/cashflow/summary menghitung drawerBalance tanpa double-counting DP (expected Rp 250.000)',
      `got drawerBalance=${cfSummary.data?.drawerBalance}`
    );

    // Tutup Shift dengan fisik 250.000 -> selisih 0, dan Petty Cash KAS_OPERASIONAL tetap 0 (tidak tercemar SHIFT_RECAP)
    const closeShiftA = await apiRequest(baseUrl, 'POST', '/api/shifts/close', ownerTokenA, { saldoFisikLaci: 250000 });
    const cfSummaryAfterClose = await apiRequest(baseUrl, 'GET', '/api/cashflow/summary', ownerTokenA);
    assert(
      closeShiftA.status === 200 &&
        closeShiftA.data?.selisih === 0 &&
        cfSummaryAfterClose.data?.operationalBalance === 0,
      'Tutup Shift selisih = 0 dan rekap penutupan shift (SHIFT_RECAP) TIDAK mencemari saldo KAS_OPERASIONAL Petty Cash (0)',
      `selisih=${closeShiftA.data?.selisih}, operationalBalance=${cfSummaryAfterClose.data?.operationalBalance}`
    );

    // Cek P&L Financial Report tidak menggandakan DP / Shift Recap ke otherRevenue
    const pnlRes = await apiRequest(baseUrl, 'GET', `/api/analytics/accounting?startDate=${todayStr}&endDate=${todayStr}`, ownerTokenA);
    assert(
      pnlRes.status === 200 && pnlRes.data?.profitLoss?.otherRevenue === 0 && pnlRes.data?.profitLoss?.salesRevenue === 150000,
      'Laporan Laba Rugi (/api/analytics/accounting) tidak menggandakan DP Reservasi atau Rekap Shift (salesRevenue=150.000, otherRevenue=0)',
      `status=${pnlRes.status}, otherRevenue=${pnlRes.data?.profitLoss?.otherRevenue}, salesRevenue=${pnlRes.data?.profitLoss?.salesRevenue}`
    );

    // ─── 5. SHIFT AUTO-CUTOFF ISOLATION & CASHFLOW APPROVAL RESTOCK ───────
    console.log('\n5️⃣  Menguji Isolasi Shift Auto-Cutoff & Approval Restock CashFlow...');

    const twentyHoursAgo = new Date(Date.now() - 20 * 60 * 60 * 1000);
    const staleShiftA = await prisma.shift.create({
      data: { tenantId: tenantA, userId: ownerUserA.id, saldoAwal: 50000, status: 'Open', waktuBuka: twentyHoursAgo }
    });
    const staleShiftB = await prisma.shift.create({
      data: { tenantId: tenantB, userId: ownerUserB.id, saldoAwal: 50000, status: 'Open', waktuBuka: twentyHoursAgo }
    });

    const cutoffRes = await apiRequest(baseUrl, 'POST', '/api/shifts/auto-cutoff', ownerTokenA);
    const updatedShiftA = await prisma.shift.findUnique({ where: { id: staleShiftA.id } });
    const updatedShiftB = await prisma.shift.findUnique({ where: { id: staleShiftB.id } });
    assert(
      cutoffRes.status === 200 &&
        updatedShiftA?.status === 'AUTO_CLOSED_UNVERIFIED' &&
        updatedShiftA?.selisih === null &&
        updatedShiftA?.saldoFisikLaci === null &&
        updatedShiftB?.status === 'Open',
      'POST /shifts/auto-cutoff terisolasi ke tenant sendiri (Tenant B tetap Open) & menandai AUTO_CLOSED_UNVERIFIED (selisih=null, bukan 0 palsu)',
      `A=${updatedShiftA?.status}/selisih=${updatedShiftA?.selisih}, B=${updatedShiftB?.status}`
    );

    // CashFlow validation & approval restock
    const badCfAmt = await apiRequest(baseUrl, 'POST', '/api/cashflow', cashierTokenA, {
      type: 'Pengeluaran', category: 'Belanja', amount: -5000, description: 'Negatif'
    });
    const badCfType = await apiRequest(baseUrl, 'POST', '/api/cashflow', cashierTokenA, {
      type: 'HACK_TYPE', category: 'Belanja', amount: 5000, description: 'Bad type'
    });
    assert(badCfAmt.status === 400 && badCfType.status === 400, 'POST /cashflow menolak nominal negatif dan tipe tidak valid (400)');

    const ingBeforeCf = await prisma.ingredient.findUnique({ where: { id: ingKopi.data.id } });
    const cashierExpense = await apiRequest(baseUrl, 'POST', '/api/cashflow', cashierTokenA, {
      type: 'Pengeluaran',
      category: 'Belanja Darurat Bahan',
      amount: 20000,
      description: 'Beli darurat biji kopi',
      autoStock: true,
      ingredientId: ingKopi.data.id,
      ingredientQty: 25
    });
    const ingWhilePending = await prisma.ingredient.findUnique({ where: { id: ingKopi.data.id } });
    assert(
      cashierExpense.status === 201 &&
        cashierExpense.data?.status === 'PENDING' &&
        ingWhilePending?.stock === ingBeforeCf?.stock,
      'Pengajuan pengeluaran Kasir berstatus PENDING & autoStock TIDAK langsung dieksekusi sebelum persetujuan Owner',
      `status=${cashierExpense.data?.status}, stockBefore=${ingBeforeCf?.stock}, stockPending=${ingWhilePending?.stock}`
    );

    const approveCf = await apiRequest(baseUrl, 'PATCH', `/api/cashflow/${cashierExpense.data.id}/approve`, ownerTokenA);
    const rejectAlreadyApproved = await apiRequest(baseUrl, 'PATCH', `/api/cashflow/${cashierExpense.data.id}/reject`, ownerTokenA, { reason: 'Telat' });
    const ingAfterApprove = await prisma.ingredient.findUnique({ where: { id: ingKopi.data.id } });
    assert(
      approveCf.status === 200 &&
        approveCf.data?.status === 'APPROVED' &&
        ingAfterApprove?.stock === (ingBeforeCf?.stock || 0) + 25 &&
        rejectAlreadyApproved.status === 409,
      'Owner (role UPPERCASE) berhasil approve CashFlow, stok bertambah +25 atomik, & reject ulang ditolak (409)',
      `approve=${approveCf.status}, stockAfter=${ingAfterApprove?.stock}, rejectAfter=${rejectAlreadyApproved.status}`
    );

    // ─── 6. HARDENING ABSENSI (GPS, PIN, FORCECLOCKOUT, SYNC-OFFLINE) ────
    console.log('\n6️⃣  Menguji Hardening Absensi (GPS Wajib, Tutup Bypass PIN, forceClockOut, sync-offline)...');

    const noGpsClock = await apiRequest(baseUrl, 'POST', '/api/attendance/clock', cashierTokenA, { type: 'IN' });
    assert(
      noGpsClock.status === 400 && noGpsClock.data?.code === 'GPS_COORDINATES_REQUIRED',
      'POST /attendance/clock menolak absensi tanpa koordinat GPS saat enableGpsValidation aktif (400 GPS_COORDINATES_REQUIRED)',
      `status=${noGpsClock.status}, code=${noGpsClock.data?.code}`
    );

    const emptyPinUserIdBypass = await apiRequest(baseUrl, 'POST', '/api/attendance/clock', null, {
      userId: cashierId,
      tenantId: tenantA,
      type: 'IN',
      latitude: -6.2,
      longitude: 106.816666
    });
    assert(
      emptyPinUserIdBypass.status === 400 || emptyPinUserIdBypass.status === 401,
      'Tutup celah bypass PIN: request tanpa token/PIN dengan body.userId ditolak (400/401)',
      `status=${emptyPinUserIdBypass.status}`
    );

    const usernameAsPin = await apiRequest(baseUrl, 'POST', '/api/attendance/clock', null, {
      pin: cashierUsername,
      tenantId: tenantA,
      type: 'IN',
      latitude: -6.2,
      longitude: 106.816666
    });
    assert(
      usernameAsPin.status === 401,
      'Username tidak lagi diterima sebagai pengganti PIN absensi (401)',
      `status=${usernameAsPin.status}`
    );

    // Clock-In Kasir valid + Buka Shift -> Coba forceClockOut oleh Kasir -> harus 403!
    await apiRequest(baseUrl, 'POST', '/api/attendance/clock', cashierTokenA, {
      type: 'IN',
      latitude: -6.2,
      longitude: 106.816666
    });
    await apiRequest(baseUrl, 'POST', '/api/shifts/open', cashierTokenA, { saldoAwal: 50000 });
    const cashierForceOut = await apiRequest(baseUrl, 'POST', '/api/attendance/clock', cashierTokenA, {
      type: 'OUT',
      forceClockOut: true,
      latitude: -6.2,
      longitude: 106.816666
    });
    assert(
      cashierForceOut.status === 403 && cashierForceOut.data?.code === 'FORCE_CLOCK_OUT_FORBIDDEN',
      'Kasir ditolak (403) saat mencoba bypass shift terbuka via forceClockOut=true',
      `status=${cashierForceOut.status}, code=${cashierForceOut.data?.code}`
    );

    // Kasir mencoba sync-offline atas nama Owner -> ditolak!
    const spoofOfflineSync = await apiRequest(baseUrl, 'POST', '/api/attendance/sync-offline', cashierTokenA, {
      attendances: [{
        offlineId: `spoof-${suffix}`,
        userId: ownerUserA.id,
        type: 'IN',
        clientTimestamp: new Date().toISOString(),
        latitude: -6.2,
        longitude: 106.816666
      }]
    });
    assert(
      spoofOfflineSync.status === 200 && spoofOfflineSync.data?.syncedCount === 0 && (spoofOfflineSync.data?.errors?.length || 0) > 0,
      'POST /attendance/sync-offline menolak kasir menyinkronkan absensi milik karyawan lain (syncedCount=0)',
      `synced=${spoofOfflineSync.data?.syncedCount}, errors=${JSON.stringify(spoofOfflineSync.data?.errors)}`
    );

    // ─── 7. BACKUP RESTORE SIGNATURE HMAC-SHA256 & OWNER-ONLY GUARDS ──────
    console.log('\n7️⃣  Menguji Backup Signature HMAC-SHA256, Anti-Vertical Mutation, & Owner Guards...');

    const exportRes = await apiRequest(baseUrl, 'GET', '/api/tenant-reset/export', ownerTokenA);
    const validSnap = exportRes.data;
    const inspectValid = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/restore/inspect', ownerTokenA, {
      backupPayload: validSnap
    });
    assert(
      inspectValid.status === 200 && inspectValid.data?.success === true,
      'POST /tenant-reset/restore/inspect menerima berkas backup bertanda tangan HMAC-SHA256 sah (200)'
    );

    // Tamper 1 field pada backup JSON
    const tamperedSnap = JSON.parse(JSON.stringify(validSnap));
    if (tamperedSnap.data?.products?.[0]) {
      tamperedSnap.data.products[0].sellPrice = 1;
    }
    const inspectTampered = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/restore/inspect', ownerTokenA, {
      backupPayload: tamperedSnap
    });
    const executeTampered = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/restore/execute', ownerTokenA, {
      backupPayload: tamperedSnap,
      password: ownerPwd
    });
    assert(
      inspectTampered.status === 400 &&
        inspectTampered.data?.code === 'INVALID_BACKUP_SIGNATURE' &&
        executeTampered.status === 400 &&
        executeTampered.data?.code === 'INVALID_BACKUP_SIGNATURE',
      'Tampered backup JSON ditolak ketat pada /restore/inspect & /restore/execute (400 INVALID_BACKUP_SIGNATURE)',
      `inspect=${inspectTampered.status}/${inspectTampered.data?.code}, exec=${executeTampered.status}/${executeTampered.data?.code}`
    );

    // Block vertical change via apply-template
    const wrongVerticalTpl = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/apply-template', ownerTokenA, {
      templateId: 'BENGKEL_MOTOR_UMUM'
    });
    assert(
      wrongVerticalTpl.status === 400 && wrongVerticalTpl.data?.code === 'TEMPLATE_VERTICAL_MISMATCH',
      'POST /tenant-reset/apply-template menolak template lintas vertikal (BENGKEL pada CAFE -> 400 TEMPLATE_VERTICAL_MISMATCH)',
      `status=${wrongVerticalTpl.status}, code=${wrongVerticalTpl.data?.code}`
    );

    // Cashier blocked from rollback & full reset
    const cashierRollback = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/rollback', cashierTokenA, { password: 'StaffPass123!' });
    const cashierFullReset = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/full', cashierTokenA, { confirmation: 'RESET-TOTAL', password: 'StaffPass123!' });
    assert(
      cashierRollback.status === 403 && cashierFullReset.status === 403,
      'Non-Owner (Kasir) ditolak (403) pada POST /tenant-reset/rollback & POST /tenant-reset/full'
    );

  } catch (err) {
    console.error('❌ UNEXPECTED TEST ERROR:', err);
    failed++;
  } finally {
    server.close();
    for (const tid of createdTenantIds) {
      await cleanupTenant(tid);
    }
    await prisma.$disconnect().catch(() => {});
  }

  console.log('\n======================================================================');
  console.log(`📊 HASIL TAHAP 3 SUITE: ${passed} PASSED, ${failed} FAILED`);
  console.log('======================================================================');
  process.exit(failed > 0 ? 1 : 0);
}

runTests();
