/**
 * FASE 4 AUTOMATED VERIFICATION SUITE — KESIAPAN PRODUKSI CAFE
 * Menguji aspek produksi secara end-to-end:
 * 1. Keamanan Sesi & Token: Access + Refresh Token Rotation, Token Revocation (/logout -> 401 TOKEN_REVOKED), Password Policy
 * 2. Validasi Input & Security Headers: 400 VALIDATION_ERROR, Helmet headers (HSTS, X-Frame-Options, nosniff, Permissions-Policy, X-Request-Id)
 * 3. Audit Log Sensitif per Tenant: LOGIN, LOGOUT, SHIFT_OPEN, ORDER_VOID, PRICE_CHANGE, USER_UPDATE, SHIFT_CLOSE (terisolasi per tenant)
 * 4. Backup, Inspect, Restore FULL_OVERWRITE & Emergency Rollback Round-Trip Verification
 * 5. Observability & Legal Minimum Compliance: /api/health/ping, /api/health/deep, /api/public/legal/privacy
 */

require('dotenv').config();
require('ts-node').register({ transpileOnly: true });

const express = require('express');
const http = require('http');
const helmet = require('helmet');
const prisma = require('../src/db').default;

// Load index first to wire Socket.IO emitToTenant cleanly
require('../src/index');

const { requestCorrelationMiddleware } = require('../src/utils/structuredLogger');
const { securitySanitizerMiddleware } = require('../src/middlewares/securitySanitizer');
const authRouter = require('../src/routes/auth').default;
const settingsRouter = require('../src/routes/settings').default;
const productsRouter = require('../src/routes/products').default;
const categoriesRouter = require('../src/routes/categories').default;
const ordersRouter = require('../src/routes/orders').default;
const shiftsRouter = require('../src/routes/shifts').default;
const usersRouter = require('../src/routes/users').default;
const auditLogsRouter = require('../src/routes/auditLogs').default;
const tenantResetRouter = require('../src/routes/tenantReset').default;
const attendanceRouter = require('../src/routes/attendance').default;
const healthRouter = require('../src/routes/health').default;

function createTestServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet({
    frameguard: { action: 'sameorigin' },
    noSniff: true,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
  }));
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(self), microphone=()');
    next();
  });
  app.use(express.json({ limit: '5mb' }));
  app.use(requestCorrelationMiddleware);
  app.use(securitySanitizerMiddleware);

  app.get('/api/public/legal/privacy', (_req, res) => {
    res.json({ title: 'Kebijakan Privasi & Pelindungan Data Pribadi (UU PDP No. 27 Tahun 2022)' });
  });
  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/categories', categoriesRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/shifts', shiftsRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/audit-logs', auditLogsRouter);
  app.use('/api/tenant-reset', tenantResetRouter);
  app.use('/api/attendance', attendanceRouter);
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
  return { status: res.status, headers: res.headers, data };
}

async function runTests() {
  console.log('==================================================================');
  console.log('🚀 MEMULAI VERIFIKASI OTOMATIS FASE 4: KESIAPAN PRODUKSI CAFE');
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

  let tenantId = null;
  let secondTenantId = null;
  const suffix = Date.now().toString().slice(-6);
  const slugA = `prodtest${suffix}`;
  const slugB = `prodother${suffix}`;

  const getVerificationToken = async (target) => {
    const reqOtp = await apiRequest(baseUrl, 'POST', '/api/auth/request-otp', null, { target, channel: 'WHATSAPP' });
    const verOtp = await apiRequest(baseUrl, 'POST', '/api/auth/verify-otp', null, { target, otp: reqOtp.data?.otpPreview });
    return verOtp.data?.verificationToken;
  };

  try {
    // ─── 1. VALIDASI INPUT, PASSWORD POLICY & SECURITY HEADERS ──────────────
    console.log('📌 [1/5] Menguji Validasi Input, Password Policy & HTTP Security Headers...');

    const weakToken = await getVerificationToken(`081351${suffix}`);
    const weakPwdRes = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: 'Kafe Password Lemah',
      slug: `${slugA}weak`,
      ownerPassword: '123',
      businessType: 'CAFE',
      verificationToken: weakToken
    });
    assert(
      weakPwdRes.status === 400,
      'Registrasi tenant dengan password < 6 karakter ditolak (400)',
      JSON.stringify(weakPwdRes.data)
    );

    const invalidLoginBody = await apiRequest(baseUrl, 'POST', '/api/auth/login', null, {
      username: '',
      password: 'abc'
    });
    assert(
      invalidLoginBody.status === 400 && invalidLoginBody.data.code === 'VALIDATION_ERROR',
      'POST /api/auth/login menolak payload tidak valid dengan VALIDATION_ERROR (400)',
      JSON.stringify(invalidLoginBody.data)
    );

    const regTokenA = await getVerificationToken(`081355${suffix}`);
    const regRes = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: `Kafe Produksi ${suffix}`,
      slug: slugA,
      ownerName: 'Owner Produksi',
      ownerUsername: `owner_${slugA}`,
      ownerPassword: 'ProdPassword123!',
      ownerPin: '123456',
      businessType: 'CAFE',
      phone: `081355${suffix}`,
      taxPercentage: 10,
      servicePercentage: 5,
      verificationToken: regTokenA
    });
    tenantId = regRes.data.user.tenantId;
    const accessToken = regRes.data.token;
    const refreshToken = regRes.data.refreshToken;

    assert(
      Boolean(
        regRes.headers.get('x-request-id') &&
        regRes.headers.get('x-content-type-options') === 'nosniff' &&
        regRes.headers.get('x-frame-options') === 'SAMEORIGIN' &&
        regRes.headers.get('permissions-policy') &&
        !regRes.headers.get('x-powered-by')
      ),
      'Response menyertakan security headers produksi (X-Request-Id, nosniff, SAMEORIGIN, Permissions-Policy, tanpa X-Powered-By)'
    );

    // ─── 2. REFRESH TOKEN ROTATION & TOKEN REVOCATION (/logout) ─────────────
    console.log('\n📌 [2/5] Menguji Refresh Token Rotation & Pencabutan Token saat Logout...');

    assert(
      Boolean(accessToken && refreshToken),
      'Auth response menerbitkan Access Token & Refresh Token terpisah'
    );

    const refreshUsingAccessAsRefresh = await apiRequest(baseUrl, 'POST', '/api/auth/refresh', null, {
      refreshToken: accessToken
    });
    assert(
      refreshUsingAccessAsRefresh.status === 401 && refreshUsingAccessAsRefresh.data.code === 'INVALID_REFRESH_TOKEN',
      'Endpoint /refresh menolak Access Token yang disamar menjadi Refresh Token (401 INVALID_REFRESH_TOKEN)'
    );

    const refreshOk = await apiRequest(baseUrl, 'POST', '/api/auth/refresh', null, {
      refreshToken
    });
    assert(
      refreshOk.status === 200 && Boolean(refreshOk.data.token && refreshOk.data.refreshToken),
      'POST /api/auth/refresh menerbitkan pasangan token baru'
    );

    // Refresh token lama yang sudah dipakai tidak boleh bisa direplay (rotation)
    const refreshReplay = await apiRequest(baseUrl, 'POST', '/api/auth/refresh', null, {
      refreshToken
    });
    assert(
      refreshReplay.status === 401 && refreshReplay.data.code === 'REFRESH_TOKEN_REVOKED',
      'Refresh token rotation: token lama otomatis hangus setelah digunakan (401 REFRESH_TOKEN_REVOKED)',
      JSON.stringify(refreshReplay.data)
    );

    // Logout mencabut access token yang sedang dipakai
    const rotatedAccessToken = refreshOk.data.token;
    const rotatedRefreshToken = refreshOk.data.refreshToken;
    const logoutRes = await apiRequest(baseUrl, 'POST', '/api/auth/logout', rotatedAccessToken, {
      refreshToken: rotatedRefreshToken
    });
    assert(
      logoutRes.status === 200 && logoutRes.data.success === true,
      'POST /api/auth/logout sukses dan mencabut token sesi aktif'
    );

    const afterLogoutReq = await apiRequest(baseUrl, 'GET', '/api/settings', rotatedAccessToken);
    assert(
      afterLogoutReq.status === 401 && afterLogoutReq.data.code === 'TOKEN_REVOKED',
      'Access Token yang sudah logout langsung ditolak oleh server (401 TOKEN_REVOKED)',
      JSON.stringify(afterLogoutReq.data)
    );

    // Login ulang untuk pengujian berikutnya
    const reLoginRes = await apiRequest(baseUrl, 'POST', '/api/auth/login', null, {
      username: `owner_${slugA}`,
      password: 'ProdPassword123!',
      tenantSlug: slugA
    });
    const activeToken = reLoginRes.data.token;

    // ─── 3. AUDIT LOG AKSI SENSITIF & ISOLASI TENANT ────────────────────────
    console.log('\n📌 [3/5] Menguji Audit Log Aksi Sensitif (Harga, Role, Shift, Void) & Isolasi Tenant...');

    // Buat kategori + produk -> ubah harga -> void order -> buka & tutup shift
    const catRes = await apiRequest(baseUrl, 'POST', '/api/categories', activeToken, {
      name: 'Kopi Susu Audit',
      stationTarget: 'BAR'
    });
    const prodRes = await apiRequest(baseUrl, 'POST', '/api/products', activeToken, {
      name: 'Kopi Susu Gula Aren',
      categoryId: catRes.data.id,
      buyPrice: 7000,
      sellPrice: 20000,
      stock: 50
    });

    // Ubah harga -> memicu PRICE_CHANGE
    await apiRequest(baseUrl, 'PUT', `/api/products/${prodRes.data.id}`, activeToken, {
      name: 'Kopi Susu Gula Aren',
      sellPrice: 24000
    });

    // Tambah staf & ubah role -> memicu USER_CREATE & USER_UPDATE
    const staffRes = await apiRequest(baseUrl, 'POST', '/api/users', activeToken, {
      name: 'Kasir Audit',
      username: `kasiraudit_${suffix}`,
      password: 'Password123',
      pin: '112233',
      role: 'CASHIER'
    });
    await apiRequest(baseUrl, 'PUT', `/api/users/${staffRes.data.id}`, activeToken, {
      role: 'MANAGER'
    });

    // Absen clock-in -> buka shift -> buat order -> void order -> tutup shift
    await apiRequest(baseUrl, 'POST', '/api/attendance/clock', activeToken, {
      pin: '123456',
      type: 'IN',
      photo: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      latitude: -6.2,
      longitude: 106.816666
    });
    const shiftOpenRes = await apiRequest(baseUrl, 'POST', '/api/shifts/open', activeToken, {
      saldoAwal: 200000
    });
    const orderRes = await apiRequest(baseUrl, 'POST', '/api/orders', activeToken, {
      customerName: 'Tamu Audit Void',
      items: [{ productId: prodRes.data.id, qty: 1, price: 24000 }],
      subtotal: 24000,
      tax: 2400,
      serviceCharge: 1200,
      total: 27600,
      paymentMethod: 'Tunai',
      isPaid: true
    });
    const createdOrderId = orderRes.data.order?.id || orderRes.data.id;
    await apiRequest(baseUrl, 'PATCH', `/api/orders/${createdOrderId}/void`, activeToken, {
      reason: 'Uji audit log void produksi'
    });
    await apiRequest(baseUrl, 'POST', '/api/shifts/close', activeToken, {
      saldoFisikLaci: 200000,
      varianceReason: 'Tutup shift akhir uji produksi'
    });

    const auditLogsRes = await apiRequest(baseUrl, 'GET', '/api/audit-logs?limit=50', activeToken);
    const loggedActions = new Set((auditLogsRes.data.logs || []).map((l) => l.action));
    const expectedActions = ['LOGIN', 'LOGOUT', 'PRICE_CHANGE', 'USER_UPDATE', 'SHIFT_OPEN', 'ORDER_VOID', 'SHIFT_CLOSE'];
    const allRecorded = expectedActions.every((act) => loggedActions.has(act));
    assert(
      auditLogsRes.status === 200 && allRecorded,
      `Audit Log merekam seluruh aksi sensitif (${expectedActions.join(', ')})`,
      `Tercatat: ${Array.from(loggedActions).join(', ')}`
    );

    // Pastikan tenant B tidak bisa melihat log audit tenant A
    const regTokenB = await getVerificationToken(`081366${suffix}`);
    const regB = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: `Kafe Lain ${suffix}`,
      slug: slugB,
      ownerPassword: 'ProdPassword123!',
      businessType: 'CAFE',
      verificationToken: regTokenB
    });
    secondTenantId = regB.data.user.tenantId;
    const auditLogsB = await apiRequest(baseUrl, 'GET', '/api/audit-logs?limit=50', regB.data.token);
    const leakedIds = (auditLogsB.data.logs || []).filter((l) => l.tenantId === tenantId);
    assert(
      auditLogsB.status === 200 && leakedIds.length === 0,
      'Isolasi Audit Log terjamin: Tenant B tidak pernah melihat log milik Tenant A'
    );

    // ─── 4. BACKUP, INSPECT, RESTORE & EMERGENCY ROLLBACK ROUND-TRIP ────────
    console.log('\n📌 [4/5] Menguji Backup Export -> Modifikasi -> Inspect -> Restore FULL_OVERWRITE -> Rollback...');

    const exportSnapRes = await apiRequest(baseUrl, 'GET', '/api/tenant-reset/export', activeToken);
    assert(
      exportSnapRes.status === 200 && exportSnapRes.data.data?.products?.length === 1,
      'GET /api/tenant-reset/export menghasilkan snapshot valid dengan 1 produk awal'
    );
    const savedBackup = exportSnapRes.data;

    // Tambahkan produk ekstra setelah backup diambil (akan hilang setelah restore ke snapshot lama)
    const extraProdRes = await apiRequest(baseUrl, 'POST', '/api/products', activeToken, {
      name: 'Produk Sementara Pasca Backup',
      categoryId: catRes.data.id,
      sellPrice: 15000,
      stock: 10
    });
    assert(extraProdRes.status === 201, 'Produk sementara ditambahkan sebelum proses restore');

    // Dry-Run Inspect
    const inspectRes = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/restore/inspect', activeToken, {
      backupPayload: savedBackup
    });
    assert(
      inspectRes.status === 200 && inspectRes.data.summary?.counts?.products === 1,
      'POST /api/tenant-reset/restore/inspect memvalidasi integritas berkas backup (1 produk)'
    );

    // Execute Full Restore
    const restoreRes = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/restore/execute', activeToken, {
      backupPayload: savedBackup,
      mode: 'FULL_OVERWRITE',
      password: 'ProdPassword123!'
    });
    assert(
      restoreRes.status === 200 && restoreRes.data.success === true && restoreRes.data.hasRollbackAvailable === true,
      'POST /api/tenant-reset/restore/execute berhasil memulihkan state snapshot & menyiapkan Emergency Rollback',
      JSON.stringify(restoreRes.data)
    );

    const prodsAfterRestore = await apiRequest(baseUrl, 'GET', '/api/products', activeToken);
    assert(
      prodsAfterRestore.status === 200 &&
        prodsAfterRestore.data.length === 1 &&
        prodsAfterRestore.data[0].name === 'Kopi Susu Gula Aren',
      'State produk pasca restore kembali presisi 100% sesuai backup (hanya Kopi Susu Gula Aren)'
    );

    // Uji Emergency Rollback kembali ke state tepat sebelum restore (2 produk)
    const rollbackRes = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/rollback', activeToken, {
      password: 'ProdPassword123!'
    });
    const prodsAfterRollback = await apiRequest(baseUrl, 'GET', '/api/products', activeToken);
    assert(
      rollbackRes.status === 200 && prodsAfterRollback.data.length === 2,
      'POST /api/tenant-reset/rollback berhasil membatalkan restore darurat & mengembalikan 2 produk sebelum restore'
    );

    // ─── 5. HEALTH PROBES & UU PDP LEGAL ENDPOINT ───────────────────────────
    console.log('\n📌 [5/5] Menguji Health Probes (/ping, /deep) & Endpoint Legal UU PDP...');

    const pingRes = await apiRequest(baseUrl, 'GET', '/api/health/ping');
    const deepUnauthRes = await apiRequest(baseUrl, 'GET', '/api/health/deep');
    const deepOwnerRes = await apiRequest(baseUrl, 'GET', '/api/health/deep', activeToken);
    const legalRes = await apiRequest(baseUrl, 'GET', '/api/public/legal/privacy');

    assert(
      pingRes.status === 200 && pingRes.data.status === 'ok' && deepUnauthRes.status === 401 && deepOwnerRes.status === 403,
      'Health Probes aktif (/ping 200 OK) dan /deep terkunci khusus Platform Admin (401 unauth, 403 tenant owner)',
      `ping=${pingRes.status}, deepUnauth=${deepUnauthRes.status}, deepOwner=${deepOwnerRes.status}`
    );
    assert(
      legalRes.status === 200 && String(legalRes.data.title || '').includes('UU PDP'),
      'Endpoint publik kebijakan privasi & kepatuhan UU PDP No. 27/2022 tersedia'
    );

  } finally {
    // Cleanup kedua tenant test
    for (const tid of [tenantId, secondTenantId]) {
      if (!tid) continue;
      try {
        const orders = await prisma.order.findMany({ where: { tenantId: tid }, select: { id: true } });
        const oids = orders.map((o) => o.id);
        if (oids.length > 0) {
          await prisma.orderItem.deleteMany({ where: { orderId: { in: oids } } }).catch(() => {});
          await prisma.paymentTransaction.deleteMany({ where: { orderId: { in: oids } } }).catch(() => {});
        }
        await prisma.order.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.cashFlow.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.shift.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.attendance.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.ingredientLog.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.recipeItem.deleteMany({ where: { product: { tenantId: tid } } }).catch(() => {});
        await prisma.product.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.category.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.ingredient.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.table.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.auditLog.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.subscription.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.tenantPaymentConfig.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.settings.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.tenantMembership.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.user.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.outlet.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.tenant.delete({ where: { id: tid } }).catch(() => {});
      } catch (e) {}
    }
    server.close();
  }

  console.log('\n==================================================================');
  console.log(`📊 HASIL VERIFIKASI FASE 4: ${passed} PASSED, ${failed} FAILED`);
  console.log('==================================================================');
  if (failed > 0) process.exit(1);
  process.exit(0);
}

runTests().catch((err) => {
  console.error('Fatal Fase 4 Test Error:', err);
  process.exit(1);
});
