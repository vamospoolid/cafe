/**
 * TAHAP 4 LAUNCH HARDENING SUITE (P1/P2)
 * Memverifikasi seluruh perbaikan Tahap 4 secara end-to-end:
 * 1. CORS Exact-Host Matching, Static /uploads Blocker (.svg/.html/.xml), & Duplicate Route Cleanup
 * 2. Strict Midtrans Webhook SHA-512 Signature (Production & Sandbox)
 * 3. SecuritySanitizer (Prototype Pollution on body & query + Nesting Depth Limit)
 * 4. Upload Binary Magic-Bytes Verification (Anti-Spoofed SVG/HTML)
 * 5. SSRF Guard pada /api/settings/resolve-maps & RBAC settings.manage
 * 6. CSV RFC-4180, Anti-Formula Injection, 500-Row Cap, & Bulk Quota Enforcement
 * 7. Server-Side Feature Gating (requireFeature), Active-Only QuotaService, Shift Guard, & SubscriptionCronService
 * 8. Socket.IO Token Revocation / Refresh-Rejection / Tenant-Status Enforcement & Frontend XSS Guard Audit
 */

require('dotenv').config();
require('ts-node').register({ transpileOnly: true });

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');

const prisma = require('../src/db').default;
const {
  isAllowedProductionOrigin,
  authenticateSocketToken
} = require('../src/index');
const { securitySanitizerMiddleware } = require('../src/middlewares/securitySanitizer');
const { detectImageMagicType } = require('../src/routes/upload');
const { isPrivateOrReservedIp } = require('../src/utils/ssrfGuard');
const { escapeCsvCell, parseCsvToObjects } = require('../src/utils/csvSafe');
const { PaymentService } = require('../src/services/PaymentService');
const { QuotaService } = require('../src/services/QuotaService');
const { featureService } = require('../src/services/FeatureService');
const { SubscriptionCronService } = require('../src/services/SubscriptionCronService');
const { revokeToken } = require('../src/utils/jwtSecret');

const authRouter = require('../src/routes/auth').default;
const usersRouter = require('../src/routes/users').default;
const settingsRouter = require('../src/routes/settings').default;
const uploadRouter = require('../src/routes/upload').default;
const productsRouter = require('../src/routes/products').default;
const ingredientsRouter = require('../src/routes/ingredients').default;
const shiftsRouter = require('../src/routes/shifts').default;
const attendanceRouter = require('../src/routes/attendance').default;
const vouchersRouter = require('../src/routes/vouchers').default;
const customersRouter = require('../src/routes/customers').default;
const employeeLoansRouter = require('../src/routes/employeeLoans').default;
const warehouseRouter = require('../src/routes/warehouse').default;
const purchaseOrdersRouter = require('../src/routes/purchaseOrders').default;
const outletsRouter = require('../src/routes/outlets').default;

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(securitySanitizerMiddleware);

  app.post('/__test/echo', (req, res) => {
    res.json({ body: req.body, query: req.query });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/upload', uploadRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/ingredients', ingredientsRouter);
  app.use('/api/shifts', shiftsRouter);
  app.use('/api/attendance', attendanceRouter);
  app.use('/api/vouchers', vouchersRouter);
  app.use('/api/customers', customersRouter);
  app.use('/api/employee-loans', employeeLoansRouter);
  app.use('/api/warehouse', warehouseRouter);
  app.use('/api/purchase-orders', purchaseOrdersRouter);
  app.use('/api/outlets', outletsRouter);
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
    await prisma.paymentTransaction.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.invoice.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.subscription.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenantFeature.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.cashFlow.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.shift.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.attendance.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.product.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.category.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.table.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.voucher.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.customer.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.settings.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.auditLog.deleteMany({ where: { OR: [{ tenantId }, { resourceId: tenantId }] } }).catch(() => {});
    const memberships = await prisma.tenantMembership.findMany({ where: { tenantId }, select: { userId: true } });
    const userIds = memberships.map(m => m.userId);
    await prisma.tenantMembership.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.outlet.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenant.deleteMany({ where: { id: tenantId } }).catch(() => {});
    for (const uid of userIds) {
      const other = await prisma.tenantMembership.count({ where: { userId: uid } });
      if (other === 0) {
        await prisma.user.deleteMany({ where: { id: uid } }).catch(() => {});
      }
    }
    const uploadDir = path.resolve(process.cwd(), 'uploads', 'tenants', tenantId);
    if (fs.existsSync(uploadDir)) {
      fs.rmSync(uploadDir, { recursive: true, force: true });
    }
  } catch (err) {
    console.warn('[Cleanup warning]', err?.message);
  }
}

let passed = 0;
let failed = 0;
function assert(cond, label, detail) {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${label}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function run() {
  console.log('\n====================================================================');
  console.log('TAHAP 4 LAUNCH HARDENING SUITE (P1/P2 INFRA, SOCKET, XSS & GATING)');
  console.log('====================================================================\n');

  const server = createTestServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const createdTenantIds = [];

  try {
    // ────────────────────────────────────────────────────────────────────────
    // 1. CORS Exact-Host, Static /uploads Blocker & Duplicate Route Cleanup
    // ────────────────────────────────────────────────────────────────────────
    console.log('1. CORS, Static /uploads Blocker & Duplicate Mount Cleanup');
    assert(isAllowedProductionOrigin('https://codenusa.id') === true, 'CORS mengizinkan https://codenusa.id');
    assert(isAllowedProductionOrigin('https://kopinusa.codenusa.id') === true, 'CORS mengizinkan subdomain https://kopinusa.codenusa.id');
    assert(isAllowedProductionOrigin('https://vamospool.id') === true, 'CORS mengizinkan https://vamospool.id');
    assert(isAllowedProductionOrigin('https://app.vamospool.id') === true, 'CORS mengizinkan subdomain https://app.vamospool.id');
    assert(isAllowedProductionOrigin('https://evilcodenusa.id') === false, 'CORS menolak suffix-spoofing https://evilcodenusa.id');
    assert(isAllowedProductionOrigin('https://codenusa.id.evil.com') === false, 'CORS menolak prefix-spoofing https://codenusa.id.evil.com');
    assert(isAllowedProductionOrigin('https://notvamospool.id') === false, 'CORS menolak suffix-spoofing https://notvamospool.id');
    assert(isAllowedProductionOrigin('http://codenusa.id') === false, 'CORS menolak HTTP plaintext di production');

    const indexSrc = fs.readFileSync(path.resolve(__dirname, '../src/index.ts'), 'utf8');
    const outletsMounts = (indexSrc.match(/app\.use\(\s*['"]\/api\/outlets['"]/g) || []).length;
    assert(outletsMounts === 1, 'Mount /api/outlets tepat 1 kali (tanpa duplikat)', `found=${outletsMounts}`);
    assert(
      indexSrc.includes("'.svg'") && indexSrc.includes("'.html'") && indexSrc.includes("'.xml'"),
      'Static /uploads memblokir ekstensi .svg, .html, .xml'
    );

    // Register isolated Cafe test tenant (Owner + Cashier) via OTP verification flow
    const ts = Date.now();
    const suffix = ts.toString().slice(-6);
    const slug = `kafet4${suffix}`;
    const targetPhone = `081354${suffix}`;
    const reqOtp = await apiRequest(baseUrl, 'POST', '/api/auth/request-otp', null, {
      target: targetPhone,
      channel: 'WHATSAPP'
    });
    const verOtp = await apiRequest(baseUrl, 'POST', '/api/auth/verify-otp', null, {
      target: targetPhone,
      otp: reqOtp.data?.otpPreview
    });
    const verificationToken = verOtp.data?.verificationToken;
    const reg = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: `Kafe T4 ${suffix}`,
      slug,
      businessType: 'CAFE',
      ownerPassword: 'Password123!',
      verificationToken
    });
    assert(reg.status === 201 && Boolean(reg.data?.token), 'Registrasi tenant uji Tahap 4 berhasil', JSON.stringify(reg.data));
    const tenantId = reg.data.user.tenantId;
    const ownerToken = reg.data.token;
    const ownerRefreshToken = reg.data.refreshToken;
    createdTenantIds.push(tenantId);

    const createCashier = await apiRequest(baseUrl, 'POST', '/api/users', ownerToken, {
      name: 'Kasir T4',
      username: `kasirt4_${suffix}`,
      password: 'Password123!',
      role: 'CASHIER'
    });
    assert(createCashier.status === 201, 'Buat akun Kasir uji berhasil', JSON.stringify(createCashier.data));
    const loginCashier = await apiRequest(baseUrl, 'POST', '/api/auth/login', null, {
      username: `kasirt4_${suffix}`,
      password: 'Password123!',
      tenantSlug: slug
    });
    const cashierToken = loginCashier.data.token;
    assert(loginCashier.status === 200 && Boolean(cashierToken), 'Login Kasir uji berhasil');

    // ────────────────────────────────────────────────────────────────────────
    // 2. Strict Midtrans Webhook SHA-512 Verification (Sandbox & Production)
    // ────────────────────────────────────────────────────────────────────────
    console.log('\n2. Strict Midtrans Webhook Signature SHA-512');
    const starterPlan = await prisma.plan.findFirst({ where: { code: 'STARTER' } });
    const inv = await prisma.invoice.create({
      data: {
        invoiceNumber: `INV-T4-${ts}`,
        tenantId,
        planId: starterPlan.id,
        amount: 199000,
        taxAmount: 0,
        totalAmount: 199000,
        status: 'UNPAID',
        dueDate: new Date(Date.now() + 86400000),
        paymentMethod: 'MIDTRANS_SNAP'
      }
    });
    const gatewayOrderId = `SAAS-INV-T4-${ts}`;
    await prisma.paymentTransaction.create({
      data: {
        tenantId,
        invoiceId: inv.id,
        gateway: 'MIDTRANS',
        gatewayOrderId,
        amount: 199000,
        status: 'PENDING'
      }
    });

    const paymentService = PaymentService.getInstance();
    let missingSigRejected = false;
    try {
      await paymentService.handleWebhook({
        order_id: gatewayOrderId,
        status_code: '200',
        gross_amount: '199000.00',
        transaction_status: 'settlement'
      });
    } catch (e) {
      missingSigRejected = /signature_key/i.test(e.message);
    }
    assert(missingSigRejected, 'Webhook tanpa signature_key ditolak keras');

    let mockSigRejected = false;
    try {
      await paymentService.handleWebhook({
        order_id: gatewayOrderId,
        status_code: '200',
        gross_amount: '199000.00',
        signature_key: 'mock-bypass-signature',
        transaction_status: 'settlement'
      });
    } catch (e) {
      mockSigRejected = /tanda tangan digital/i.test(e.message);
    }
    assert(mockSigRejected, 'Webhook mock-/forged signature ditolak keras bahkan di mode Sandbox');

    const serverKey = process.env.MIDTRANS_SAAS_SERVER_KEY || 'SB-Mid-server-TEST_SAAS_KEY_123';
    const validSig = crypto
      .createHash('sha512')
      .update(`${gatewayOrderId}200199000.00${serverKey}`)
      .digest('hex');
    const validRes = await paymentService.handleWebhook({
      order_id: gatewayOrderId,
      status_code: '200',
      gross_amount: '199000.00',
      signature_key: validSig,
      transaction_status: 'settlement',
      payment_type: 'qris',
      transaction_id: `tx-t4-${ts}`
    });
    assert(validRes?.success === true, 'Webhook dengan SHA-512 autentik diproses sukses', JSON.stringify(validRes));
    const updatedTx = await prisma.paymentTransaction.findUnique({ where: { gatewayOrderId } });
    assert(updatedTx?.status === 'SUCCESS', 'Status PaymentTransaction berubah menjadi SUCCESS');

    // ────────────────────────────────────────────────────────────────────────
    // 3. SecuritySanitizer (Prototype Pollution + Nesting Depth Fail-Closed)
    // ────────────────────────────────────────────────────────────────────────
    console.log('\n3. SecuritySanitizer (Body/Query Proto Strip & Depth Cap)');
    const protoRes = await apiRequest(
      baseUrl,
      'POST',
      '/__test/echo?__proto__=bad&constructor=evil&safe=ok',
      null,
      JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":1},"name":"Kopi <b>Aman</b>"}')
    );
    assert(protoRes.status === 200, 'Payload valid diproses sanitizer');
    assert(
      !Object.prototype.hasOwnProperty.call(protoRes.data.body, '__proto__') &&
      !Object.prototype.hasOwnProperty.call(protoRes.data.body, 'constructor') &&
      !Object.prototype.hasOwnProperty.call(protoRes.data.query, '__proto__') &&
      !Object.prototype.hasOwnProperty.call(protoRes.data.query, 'constructor') &&
      protoRes.data.query.safe === 'ok',
      'Key berbahaya (__proto__/constructor) dibersihkan dari req.body DAN req.query'
    );

    let deepObj = { leaf: 'x' };
    for (let i = 0; i < 20; i++) deepObj = { nested: deepObj };
    const deepRes = await apiRequest(baseUrl, 'POST', '/__test/echo', null, deepObj);
    assert(
      deepRes.status === 400 && deepRes.data?.code === 'MAX_PAYLOAD_DEPTH_EXCEEDED',
      'Payload nested > 16 level ditolak fail-closed 400 MAX_PAYLOAD_DEPTH_EXCEEDED',
      `status=${deepRes.status} body=${JSON.stringify(deepRes.data)}`
    );

    // ────────────────────────────────────────────────────────────────────────
    // 4. Upload Binary Magic-Bytes Verification
    // ────────────────────────────────────────────────────────────────────────
    console.log('\n4. Upload Binary Magic-Bytes Verification');
    assert(detectImageMagicType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')) === null, 'detectImageMagicType menolak payload SVG');
    assert(detectImageMagicType(Buffer.from('<html><body><script>alert(1)</script></body></html>')) === null, 'detectImageMagicType menolak payload HTML');

    const fakeSvgB64 = 'data:image/png;base64,' + Buffer.from('<svg onload=alert(1)></svg>').toString('base64');
    const spoofUpload = await apiRequest(baseUrl, 'POST', '/api/upload', ownerToken, { image: fakeSvgB64 });
    assert(
      spoofUpload.status === 400 && spoofUpload.data?.code === 'INVALID_IMAGE_MAGIC_BYTES',
      'POST /api/upload menolak SVG yang menyamar sebagai data:image/png (400 INVALID_IMAGE_MAGIC_BYTES)',
      `status=${spoofUpload.status} body=${JSON.stringify(spoofUpload.data)}`
    );

    // Authentic 1x1 transparent PNG (67 bytes)
    const realPngB64 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const validUpload = await apiRequest(baseUrl, 'POST', '/api/upload', ownerToken, { image: realPngB64 });
    assert(
      validUpload.status === 200 && typeof validUpload.data?.imageUrl === 'string' && validUpload.data.imageUrl.endsWith('.png'),
      'POST /api/upload menerima file PNG autentik dengan magic bytes valid',
      `status=${validUpload.status} body=${JSON.stringify(validUpload.data)}`
    );

    // ────────────────────────────────────────────────────────────────────────
    // 5. SSRF Guard (/api/settings/resolve-maps) & RBAC
    // ────────────────────────────────────────────────────────────────────────
    console.log('\n5. SSRF Guard & RBAC pada /api/settings/resolve-maps');
    assert(isPrivateOrReservedIp('127.0.0.1') === true, 'SSRF guard mendeteksi loopback IPv4 127.0.0.1');
    assert(isPrivateOrReservedIp('169.254.169.254') === true, 'SSRF guard mendeteksi Cloud Metadata IP 169.254.169.254');
    assert(isPrivateOrReservedIp('::ffff:169.254.169.254') === true, 'SSRF guard mendeteksi IPv4-mapped IPv6 metadata ::ffff:169.254.169.254');
    assert(isPrivateOrReservedIp('10.0.0.5') === true, 'SSRF guard mendeteksi RFC1918 10.0.0.5');
    assert(isPrivateOrReservedIp('8.8.8.8') === false, 'SSRF guard mengizinkan IP publik 8.8.8.8');

    const cashierMaps = await apiRequest(baseUrl, 'POST', '/api/settings/resolve-maps', cashierToken, {
      url: 'https://maps.google.com/?q=-6.2,106.8'
    });
    assert(cashierMaps.status === 403, 'Kasir ditolak mengakses /api/settings/resolve-maps (403)', `status=${cashierMaps.status}`);

    const ssrfLocal = await apiRequest(baseUrl, 'POST', '/api/settings/resolve-maps', ownerToken, {
      url: 'http://127.0.0.1:5055/api/health/ping'
    });
    assert(ssrfLocal.status === 400 && ssrfLocal.data?.code === 'SSRF_BLOCKED_URL', 'SSRF localhost ditolak 400 SSRF_BLOCKED_URL');

    const ssrfMeta = await apiRequest(baseUrl, 'POST', '/api/settings/resolve-maps', ownerToken, {
      url: 'http://169.254.169.254/latest/meta-data/'
    });
    assert(ssrfMeta.status === 400 && ssrfMeta.data?.code === 'SSRF_BLOCKED_URL', 'SSRF metadata cloud ditolak 400 SSRF_BLOCKED_URL');

    const ssrfEvilHost = await apiRequest(baseUrl, 'POST', '/api/settings/resolve-maps', ownerToken, {
      url: 'https://evil.example.com/maps/@-6.2,106.8'
    });
    assert(ssrfEvilHost.status === 400 && ssrfEvilHost.data?.code === 'SSRF_BLOCKED_URL', 'Domain di luar allowlist Google Maps ditolak 400 SSRF_BLOCKED_URL');

    // ────────────────────────────────────────────────────────────────────────
    // 6. CSV RFC-4180, Anti-Formula Injection, 500-Row Cap & Bulk Quota
    // ────────────────────────────────────────────────────────────────────────
    console.log('\n6. CSV RFC-4180, Anti-Formula Injection, Row Cap & Quota');
    const escapedFormula = escapeCsvCell("=CMD|' /C calc'!A0");
    assert(escapedFormula.startsWith("\"'=") || escapedFormula.startsWith("'="), 'escapeCsvCell menetralisir formula =CMD', escapedFormula);
    assert(escapeCsvCell('+SUM(A1)').includes("'+SUM(A1)"), 'escapeCsvCell menetralisir prefix +');
    assert(escapeCsvCell('@HYPERLINK("x")').includes("'@HYPERLINK"), 'escapeCsvCell menetralisir prefix @');

    const parsedSample = parseCsvToObjects('name,category,price\n"Es Kopi, Susu Gula Aren",Minuman,25000\n"=SUM(1,2) Matcha",Minuman,30000');
    assert(
      parsedSample.length === 2 &&
      parsedSample[0].name === 'Es Kopi, Susu Gula Aren' &&
      parsedSample[0].price === '25000',
      'Parser RFC-4180 menangani koma di dalam tanda kutip dengan akurat',
      JSON.stringify(parsedSample)
    );

    const rows501 = ['name,category,price'];
    for (let i = 1; i <= 501; i++) rows501.push(`Menu ${i},Minuman,15000`);
    const overCapCsv = await apiRequest(baseUrl, 'POST', '/api/products/import-csv', ownerToken, {
      csvText: rows501.join('\n')
    });
    assert(
      overCapCsv.status === 400 && overCapCsv.data?.code === 'CSV_ROW_LIMIT_EXCEEDED',
      'Import CSV > 500 baris ditolak 400 CSV_ROW_LIMIT_EXCEEDED',
      `status=${overCapCsv.status} body=${JSON.stringify(overCapCsv.data)}`
    );

    // Tenant STARTER maxProducts = 50 -> bulk CSV with 55 net-new products must be rejected 403 QUOTA_EXCEEDED
    const rows55 = ['name,category,price'];
    for (let i = 1; i <= 55; i++) rows55.push(`Bulk Menu ${i},Kopi,18000`);
    const overQuotaCsv = await apiRequest(baseUrl, 'POST', '/api/products/import-csv', ownerToken, {
      csvText: rows55.join('\n')
    });
    assert(
      overQuotaCsv.status === 403 && overQuotaCsv.data?.code === 'QUOTA_EXCEEDED',
      'Import CSV melampaui kuota maxProducts (55 > 50) ditolak 403 QUOTA_EXCEEDED',
      `status=${overQuotaCsv.status} body=${JSON.stringify(overQuotaCsv.data)}`
    );

    // Setup Wizard bulk quota check
    const wizardProducts = Array.from({ length: 55 }, (_, idx) => ({
      name: `Wizard Item ${idx + 1}`,
      categoryName: 'Kopi',
      price: 20000
    }));
    const overQuotaWizard = await apiRequest(baseUrl, 'POST', '/api/settings/setup-wizard', ownerToken, {
      products: wizardProducts
    });
    assert(
      overQuotaWizard.status === 403 && overQuotaWizard.data?.code === 'QUOTA_EXCEEDED',
      'POST /api/settings/setup-wizard melampaui kuota produk ditolak 403 QUOTA_EXCEEDED',
      `status=${overQuotaWizard.status} body=${JSON.stringify(overQuotaWizard.data)}`
    );

    // Valid import with quoted comma & formula name + verify export escapes formula
    const okCsv = await apiRequest(baseUrl, 'POST', '/api/products/import-csv', ownerToken, {
      csvText: 'name,category,price\n"Es Kopi, Susu",Minuman,25000\n"=SUM(1,2) Latte",Minuman,28000'
    });
    assert(okCsv.status === 200 && okCsv.data?.createdCount === 2, 'Import CSV valid (termasuk koma dalam kutip) berhasil', JSON.stringify(okCsv.data));

    const exportedCsv = await apiRequest(baseUrl, 'GET', '/api/products/export-csv', ownerToken);
    assert(
      exportedCsv.status === 200 &&
      typeof exportedCsv.data === 'string' &&
      exportedCsv.data.includes("'=SUM(1,2) Latte") &&
      exportedCsv.data.includes('"Es Kopi, Susu"'),
      'GET /api/products/export-csv mengekspor RFC-4180 & menetralisir formula dengan prefix apostrof'
    );

    // ────────────────────────────────────────────────────────────────────────
    // 7. Feature Gating, Active-Only QuotaService, Shift Guard & Cron Sync
    // ────────────────────────────────────────────────────────────────────────
    console.log('\n7. Feature Gating (requireFeature), Active Quota & Subscription Cron');
    // Tenant was set to ACTIVE on STARTER plan via webhook above -> enforce strict STARTER plan matrix
    await prisma.tenant.update({ where: { id: tenantId }, data: { status: 'ACTIVE', planId: starterPlan.id } });
    featureService.clearCache(tenantId);

    const gatedChecks = [
      ['GET', '/api/employee-loans', 'finance.loans'],
      ['GET', '/api/warehouse/dashboard', 'warehouse.management'],
      ['GET', '/api/purchase-orders', 'warehouse.management'],
      ['POST', '/api/outlets', 'multi_outlet'],
      ['GET', '/api/vouchers', 'crm.loyalty'],
      ['GET', '/api/customers', 'crm.loyalty'],
      ['POST', '/api/attendance/clock', 'hr.attendance']
    ];
    for (const [m, ep, feat] of gatedChecks) {
      const r = await apiRequest(baseUrl, m, ep, ownerToken, m === 'POST' ? { name: 'Cabang 2', type: 'IN' } : undefined);
      assert(
        r.status === 403 && r.data?.code === 'FEATURE_LOCKED',
        `Paket STARTER ACTIVE memblokir ${m} ${ep} (${feat}) dengan 403 FEATURE_LOCKED`,
        `status=${r.status} body=${JSON.stringify(r.data)}`
      );
    }

    // Paid STARTER tenant without hr.attendance must NOT be locked out of opening POS shift
    const starterOpenShift = await apiRequest(baseUrl, 'POST', '/api/shifts/open', ownerToken, { saldoAwal: 100000 });
    assert(
      starterOpenShift.status === 201,
      'Paket STARTER (tanpa hr.attendance) tetap bisa Buka Shift POS tanpa terkunci wajib Clock-In',
      `status=${starterOpenShift.status} body=${JSON.stringify(starterOpenShift.data)}`
    );

    // Upgrade tenant to BUSINESS -> gated endpoints unlock!
    const businessPlan = await prisma.plan.findFirst({ where: { code: 'BUSINESS' } });
    await prisma.tenant.update({ where: { id: tenantId }, data: { planId: businessPlan.id } });
    featureService.clearCache(tenantId);

    const unlockedVouchers = await apiRequest(baseUrl, 'GET', '/api/vouchers', ownerToken);
    const unlockedLoans = await apiRequest(baseUrl, 'GET', '/api/employee-loans', ownerToken);
    assert(unlockedVouchers.status === 200, 'Setelah upgrade BUSINESS, GET /api/vouchers terbuka (200)', `status=${unlockedVouchers.status}`);
    assert(unlockedLoans.status === 200, 'Setelah upgrade BUSINESS, GET /api/employee-loans terbuka (200)', `status=${unlockedLoans.status}`);

    // QuotaService counts only active/non-deleted products
    const beforeUsage = await QuotaService.getInstance().getUsageAndLimits(tenantId);
    const cat = await prisma.category.findFirst({ where: { tenantId } });
    await prisma.product.create({
      data: {
        tenantId,
        name: 'Deleted Soft Product',
        sellPrice: 10000,
        categoryId: cat.id,
        deletedAt: new Date()
      }
    });
    const afterUsage = await QuotaService.getInstance().getUsageAndLimits(tenantId);
    assert(
      afterUsage.quotas.products.used === beforeUsage.quotas.products.used,
      'QuotaService mengabaikan produk soft-deleted (deletedAt !== null)',
      `before=${beforeUsage.quotas.products.used} after=${afterUsage.quotas.products.used}`
    );

    // SubscriptionCronService trial -> grace -> suspended transitions
    const cronSlug = `cron-t4-${ts}`;
    const cronTenant = await prisma.tenant.create({
      data: {
        name: `Cron Test ${ts}`,
        slug: cronSlug,
        businessType: 'CAFE',
        status: 'TRIAL',
        planId: starterPlan.id,
        trialEndsAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000) // expired 5 days ago
      }
    });
    createdTenantIds.push(cronTenant.id);

    const cronSvc = SubscriptionCronService.getInstance();
    await cronSvc.processExpiredTrials(new Date());
    const afterTrialCron = await prisma.tenant.findUnique({ where: { id: cronTenant.id } });
    assert(afterTrialCron?.status === 'GRACE_PERIOD', 'SubscriptionCron memindahkan TRIAL expired ke GRACE_PERIOD', `status=${afterTrialCron?.status}`);

    await cronSvc.processGracePeriodCutoff(new Date(), 3);
    const afterGraceCron = await prisma.tenant.findUnique({ where: { id: cronTenant.id } });
    assert(afterGraceCron?.status === 'SUSPENDED', 'SubscriptionCron memindahkan GRACE_PERIOD > 3 hari ke SUSPENDED', `status=${afterGraceCron?.status}`);

    // ────────────────────────────────────────────────────────────────────────
    // 8. Socket.IO Auth Enforcement & Frontend XSS Guard Static Audit
    // ────────────────────────────────────────────────────────────────────────
    console.log('\n8. Socket.IO Auth Enforcement & Frontend XSS Guard Audit');
    const okSock = await authenticateSocketToken(ownerToken);
    assert(okSock.authenticated === true && okSock.tenantId === tenantId, 'Socket.IO menerima access token aktif & tenant valid');

    const refreshSock = await authenticateSocketToken(ownerRefreshToken);
    assert(refreshSock.authenticated === false && refreshSock.reason === 'INVALID_TOKEN_TYPE', 'Socket.IO menolak REFRESH token', JSON.stringify(refreshSock));

    // Suspended tenant token must be rejected by Socket.IO
    await prisma.tenant.update({ where: { id: tenantId }, data: { status: 'SUSPENDED' } });
    const suspSock = await authenticateSocketToken(ownerToken);
    assert(suspSock.authenticated === false && suspSock.reason === 'TENANT_BLOCKED', 'Socket.IO menolak koneksi dari tenant SUSPENDED', JSON.stringify(suspSock));
    await prisma.tenant.update({ where: { id: tenantId }, data: { status: 'ACTIVE' } });

    // Revoked access token must be rejected by Socket.IO
    await revokeToken(cashierToken, 3600);
    const revokedSock = await authenticateSocketToken(cashierToken);
    assert(revokedSock.authenticated === false && revokedSock.reason === 'TOKEN_REVOKED', 'Socket.IO menolak access token yang telah direvokasi (logout)', JSON.stringify(revokedSock));

    // Frontend XSS Guard Static Verification
    const feRoot = path.resolve(__dirname, '../../frontend/src');
    const sanitizerPath = path.join(feRoot, 'utils/htmlSanitizer.ts');
    assert(fs.existsSync(sanitizerPath), 'Helper frontend/src/utils/htmlSanitizer.ts tersedia');

    const escapedFiles = [
      'utils/barcodeSvg.ts',
      'utils/barcode128.ts',
      'utils/retailDebtReceipt.ts',
      'components/OpenShiftModal.tsx',
      'components/WarehouseSaleInvoiceModal.tsx',
      'verticals/retail/ShelfTagPrinterModal.tsx'
    ];
    for (const rel of escapedFiles) {
      const content = fs.readFileSync(path.join(feRoot, rel), 'utf8');
      assert(content.includes('escapeHtml'), `${rel} menggunakan escapeHtml untuk mencegah XSS`);
    }

    // Walk all .ts/.tsx files in frontend/src to confirm zero raw external window.open calls
    const unsafeWindowOpens = [];
    function walk(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name) && !full.endsWith('htmlSanitizer.ts')) {
          const text = fs.readFileSync(full, 'utf8');
          const matches = text.match(/window\.open\([^)]*\)/g) || [];
          for (const m of matches) {
            if (!m.startsWith("window.open('',")) {
              unsafeWindowOpens.push(`${path.relative(feRoot, full)}: ${m}`);
            }
          }
        }
      }
    }
    walk(feRoot);
    assert(
      unsafeWindowOpens.length === 0,
      'Nol pemanggilan window.open eksternal mentah (semua melalui safeOpenExternalUrl)',
      unsafeWindowOpens.join(' | ')
    );
  } finally {
    for (const tid of createdTenantIds) {
      await cleanupTenant(tid);
    }
    server.close();
    await prisma.$disconnect();
  }

  console.log('\n====================================================================');
  console.log(`TAHAP 4 SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('====================================================================\n');
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Fatal error running Tahap 4 suite:', err);
  process.exit(1);
});
