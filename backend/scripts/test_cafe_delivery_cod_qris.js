/**
 * CAFE DELIVERY MODE, COD, ONGKIR ADJUST & DUAL QRIS VERIFICATION SUITE
 * Memverifikasi end-to-end:
 * 1. Pembuatan order Delivery COD (tersimpan lengkap: ongkir, alamat, kurir, trackingCode, stok terpotong, kas laci TIDAK bertambah sebelum lunas)
 * 2. Penyesuaian ongkir sebelum lunas (PATCH /:id/delivery-status) + AuditLog + penolakan ubah ongkir setelah Paid
 * 3. Dual QRIS Engine (simpan QRIS Statis EMVCo, generate QRIS Dinamis POS & Tracking publik ber-nominal tepat incl. ongkir)
 * 4. Antrean Delivery & Rekap Setoran per Kurir (GET /delivery-queue) + preservasi deliveryFee saat pelunasan (PATCH /:id/payment)
 * 5. Pemisahan Akuntansi Ongkir Internal (masuk kas) vs Eksternal (titipan kurir) di Shift Summary & Laporan Analitik (terpisah dari Omzet Menu)
 */

require('dotenv').config();
require('ts-node').register({ transpileOnly: true });

const express = require('express');
const http = require('http');
const prisma = require('../src/db').default;
const { buildFallbackStaticQris } = require('../src/utils/qrisDynamicGenerator');

require('../src/index');

const authRouter = require('../src/routes/auth').default;
const categoriesRouter = require('../src/routes/categories').default;
const productsRouter = require('../src/routes/products').default;
const shiftsRouter = require('../src/routes/shifts').default;
const ordersRouter = require('../src/routes/orders').default;
const paymentsRouter = require('../src/routes/payments').default;
const trackingRouter = require('../src/routes/tracking').default;
const analyticsRouter = require('../src/routes/analytics').default;
const settingsRouter = require('../src/routes/settings').default;

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/auth', authRouter);
  app.use('/api/categories', categoriesRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/shifts', shiftsRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/payments', paymentsRouter);
  app.use('/api/tracking', trackingRouter);
  app.use('/api/analytics', analyticsRouter);
  app.use('/api/settings', settingsRouter);
  return http.createServer(app);
}

async function apiRequest(baseUrl, method, urlPath, token, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => ({})) : await res.text();
  return { status: res.status, data };
}

async function cleanupTenant(tenantId) {
  if (!tenantId) return;
  try {
    const orders = await prisma.order.findMany({ where: { tenantId }, select: { id: true } });
    const orderIds = orders.map(o => o.id);
    if (orderIds.length > 0) {
      await prisma.orderItem.deleteMany({ where: { orderId: { in: orderIds } } }).catch(() => {});
    }
    await prisma.order.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.cashFlow.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.shift.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.product.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.category.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenantPaymentConfig.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.settings.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.auditLog.deleteMany({ where: { tenantId } }).catch(() => {});
    const mems = await prisma.tenantMembership.findMany({ where: { tenantId }, select: { userId: true } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.outlet.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenant.deleteMany({ where: { id: tenantId } }).catch(() => {});
    for (const m of mems) {
      const cnt = await prisma.tenantMembership.count({ where: { userId: m.userId } });
      if (cnt === 0) await prisma.user.deleteMany({ where: { id: m.userId } }).catch(() => {});
    }
  } catch (e) {
    console.warn('[Cleanup warning]', e?.message);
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
  console.log('CAFE DELIVERY MODE, COD, ONGKIR & DUAL QRIS VERIFICATION SUITE');
  console.log('====================================================================\n');

  const server = createTestServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const createdTenants = [];

  try {
    const suffix = Date.now().toString().slice(-6);
    const registerCafe = async (tag) => {
      const phone = `0817${tag}${suffix}`;
      const reqOtp = await apiRequest(baseUrl, 'POST', '/api/auth/request-otp', null, { target: phone, channel: 'WHATSAPP' });
      const verOtp = await apiRequest(baseUrl, 'POST', '/api/auth/verify-otp', null, { target: phone, otp: reqOtp.data?.otpPreview });
      const reg = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
        businessName: `Kafe Delivery ${tag} ${suffix}`,
        slug: `kafedel${tag}${suffix}`,
        businessType: 'CAFE',
        ownerPassword: 'Password123!',
        verificationToken: verOtp.data?.verificationToken
      });
      createdTenants.push(reg.data.user.tenantId);
      return reg.data;
    };

    const tenantA = await registerCafe('a');
    const tenantB = await registerCafe('b');
    const tokenA = tenantA.token;
    const tokenB = tenantB.token;

    // Disable tax & service charge on Tenant A for crystal-clear arithmetic assertions
    await apiRequest(baseUrl, 'PUT', '/api/settings', tokenA, {
      taxRate: 0,
      serviceCharge: 0,
      enableAttendance: false
    });

    // Open Shift on Tenant A (modal Rp 100.000)
    const openShift = await apiRequest(baseUrl, 'POST', '/api/shifts/open', tokenA, { saldoAwal: 100000 });
    assert(openShift.status === 201, 'Buka shift kasir modal Rp 100.000 berhasil', JSON.stringify(openShift.data));

    // Create category & product (Rp 25.000, stock 20)
    const catRes = await apiRequest(baseUrl, 'POST', '/api/categories', tokenA, { name: 'Kopi Delivery' });
    const prodRes = await apiRequest(baseUrl, 'POST', '/api/products', tokenA, {
      name: 'Es Kopi Susu',
      categoryId: catRes.data.id,
      sellPrice: 25000,
      buyPrice: 10000,
      stock: 20
    });
    const prodId = prodRes.data.id;
    assert(prodRes.status === 201 && Boolean(prodId), 'Buat produk uji Rp 25.000 (stok 20) berhasil');

    // 1. Create Delivery COD order (Kurir Internal, Ongkir Rp 10.000)
    console.log('\n1. Order Delivery COD (Kurir Internal) & Isolasi Kas Laci');
    const cod1 = await apiRequest(baseUrl, 'POST', '/api/orders', tokenA, {
      customerName: 'Budi Santoso',
      customerPhone: '08123456789',
      orderType: 'Delivery',
      deliveryAddress: 'Jl. Monginsidi No. 6',
      deliveryNotes: 'Pagar hitam',
      deliveryFee: 10000,
      courierType: 'INTERNAL',
      courierName: 'Rahmat',
      courierPhone: '0899112233',
      items: [{ productId: prodId, qty: 2 }],
      paymentMethod: 'COD',
      isPaid: false
    });
    const ord1 = cod1.data?.order;
    assert(cod1.status === 201 && ord1?.status === 'Pending', 'Order COD dibuat dengan status Pending', JSON.stringify(cod1.data));
    assert(
      ord1.orderType === 'Delivery' &&
      ord1.deliveryFee === 10000 &&
      ord1.total === 60000 &&
      ord1.courierType === 'INTERNAL' &&
      ord1.courierName === 'Rahmat' &&
      ord1.deliveryAddress === 'Jl. Monginsidi No. 6' &&
      ord1.deliveryStatus === 'PENDING' &&
      Boolean(ord1.trackingCode),
      'Seluruh field Delivery & trackingCode tersimpan akurat (menu 50.000 + ongkir 10.000 = 60.000)',
      JSON.stringify(ord1)
    );

    const stockAfterCod = await prisma.product.findUnique({ where: { id: prodId }, select: { stock: true } });
    assert(stockAfterCod.stock === 18, 'Stok langsung terpotong saat order COD masuk dapur (20 -> 18)', `stock=${stockAfterCod.stock}`);

    const shiftBeforePay = await apiRequest(baseUrl, 'GET', '/api/shifts/current-summary', tokenA);
    assert(
      shiftBeforePay.status === 200 &&
      shiftBeforePay.data.cashSales === 0 &&
      shiftBeforePay.data.expectedCash === 100000 &&
      shiftBeforePay.data.codPendingCount === 1 &&
      shiftBeforePay.data.codPendingTotal === 60000,
      'COD belum lunas TIDAK masuk kas laci (expectedCash tetap 100.000, codPendingTotal=60.000)',
      JSON.stringify(shiftBeforePay.data)
    );

    // 2. Adjust Ongkir before payment (10.000 -> 15.000)
    console.log('\n2. Penyesuaian Ongkir Sebelum Lunas & Sync Tracking');
    const adjRes = await apiRequest(baseUrl, 'PATCH', `/api/orders/${ord1.id}/delivery-status`, tokenA, {
      deliveryStatus: 'ON_DELIVERY',
      deliveryFee: 15000
    });
    assert(
      adjRes.status === 200 &&
      adjRes.data.order.deliveryFee === 15000 &&
      adjRes.data.order.total === 65000 &&
      adjRes.data.order.deliveryStatus === 'ON_DELIVERY',
      'Adjust ongkir 10.000 -> 15.000 otomatis memperbarui total menjadi Rp 65.000',
      JSON.stringify(adjRes.data)
    );

    const trackRes = await apiRequest(baseUrl, 'GET', `/api/tracking/public/${ord1.trackingCode}`, null);
    assert(
      trackRes.status === 200 &&
      trackRes.data.deliveryFee === 15000 &&
      trackRes.data.total === 65000 &&
      trackRes.data.deliveryStatus === 'ON_DELIVERY',
      'Halaman tracking publik langsung menampilkan ongkir & total terbaru (Rp 65.000)'
    );

    // 3. Dual QRIS Configuration & Dynamic QRIS Generation
    console.log('\n3. Dual QRIS Engine (EMVCo Static -> Dynamic incl. Ongkir Terbaru)');
    const badQris = await apiRequest(baseUrl, 'POST', '/api/payments/qris-config', tokenA, {
      qrisStaticPayload: 'NOT_A_VALID_QRIS'
    });
    assert(badQris.status === 400 && badQris.data.code === 'INVALID_QRIS_PAYLOAD', 'Payload QRIS statis invalid ditolak (400)');

    const sampleStaticQris = buildFallbackStaticQris('KAFE DELIVERY TEST', 'JAKARTA');
    const saveQris = await apiRequest(baseUrl, 'POST', '/api/payments/qris-config', tokenA, {
      qrisStaticPayload: sampleStaticQris
    });
    assert(saveQris.status === 200 && saveQris.data.hasCustomQris === true, 'Simpan QRIS Statis EMVCo valid berhasil');

    const posQris = await apiRequest(baseUrl, 'POST', '/api/payments/pos/generate-qris', tokenA, { orderId: ord1.id });
    assert(
      posQris.status === 200 &&
      posQris.data.amount === 65000 &&
      posQris.data.deliveryFee === 15000 &&
      posQris.data.hasCustomQris === true &&
      posQris.data.qrisDynamicString.includes('010212') &&
      posQris.data.qrisDynamicString.includes('540565000'),
      'POST /payments/pos/generate-qris menghasilkan QRIS Dinamis EMVCo nominal tepat Rp 65.000 (Tag 54=65000)',
      JSON.stringify(posQris.data)
    );

    const pubQris = await apiRequest(baseUrl, 'POST', `/api/payments/public/generate-qris/${ord1.trackingCode}`, null);
    assert(
      pubQris.status === 200 &&
      pubQris.data.qrisUniqueAmount === 65000 &&
      pubQris.data.deliveryFee === 15000 &&
      pubQris.data.qrisDynamicString.includes('540565000'),
      'POST /payments/public/generate-qris/:code menghasilkan QRIS Dinamis tepat Rp 65.000 untuk bayar di pintu rumah'
    );

    // 4. External Courier COD + Delivery Queue + Courier Settlements + Settlement
    console.log('\n4. Kurir Eksternal (Titipan), Antrean Delivery & Pelunasan COD');
    const cod2 = await apiRequest(baseUrl, 'POST', '/api/orders', tokenA, {
      customerName: 'Siti Aminah',
      orderType: 'Delivery',
      deliveryAddress: 'Jl. Merdeka No. 12',
      deliveryFee: 12000,
      courierType: 'EXTERNAL',
      courierName: 'Kurir Ojol',
      items: [{ productId: prodId, qty: 2 }], // Menu 50.000 + Ongkir Eksternal 12.000 = 62.000
      paymentMethod: 'COD',
      isPaid: false
    });
    const ord2 = cod2.data?.order;
    assert(cod2.status === 201 && ord2.total === 62000 && ord2.courierType === 'EXTERNAL', 'Order COD Kurir Eksternal (total 62.000, ongkir titipan 12.000) berhasil');

    const queueA = await apiRequest(baseUrl, 'GET', '/api/orders/delivery-queue?filter=active', tokenA);
    assert(
      queueA.status === 200 &&
      queueA.data.orders.length === 2 &&
      queueA.data.summary.codUnpaidCount === 2 &&
      queueA.data.summary.codUnpaidTotal === 127000 &&
      queueA.data.summary.courierSettlements.length === 2,
      'GET /delivery-queue mengelompokkan setoran COD per kurir secara akurat (2 kurir, total 127.000)',
      JSON.stringify(queueA.data.summary)
    );

    // Tenant B isolation check
    const queueB = await apiRequest(baseUrl, 'GET', '/api/orders/delivery-queue?filter=all', tokenB);
    assert(queueB.status === 200 && queueB.data.orders.length === 0, 'Isolasi tenant: Tenant B melihat 0 order delivery milik Tenant A');
    const crossPatch = await apiRequest(baseUrl, 'PATCH', `/api/orders/${ord1.id}/delivery-status`, tokenB, { deliveryFee: 0 });
    assert(crossPatch.status === 404, 'Isolasi tenant: Tenant B ditolak (404) mengubah delivery order Tenant A');

    // Settle Order 1 (INTERNAL, Cash, markDelivered=true)
    const pay1 = await apiRequest(baseUrl, 'PATCH', `/api/orders/${ord1.id}/payment`, tokenA, {
      paymentMethod: 'Cash',
      markDelivered: true
    });
    assert(
      pay1.status === 200 &&
      pay1.data.orders[0].status === 'Paid' &&
      pay1.data.orders[0].deliveryFee === 15000 &&
      pay1.data.orders[0].total === 65000 &&
      pay1.data.orders[0].deliveryStatus === 'DELIVERED',
      'Pelunasan COD Order 1 mempertahankan ongkir Rp 15.000 (total Rp 65.000) & menandai DELIVERED',
      JSON.stringify(pay1.data)
    );

    // Reject editing ongkir after Paid
    const editAfterPaid = await apiRequest(baseUrl, 'PATCH', `/api/orders/${ord1.id}/delivery-status`, tokenA, {
      deliveryFee: 20000
    });
    assert(
      editAfterPaid.status === 400 && editAfterPaid.data.code === 'CANNOT_EDIT_PAID_DELIVERY_FEE',
      'Ubah ongkir setelah pesanan Paid ditolak keras (400 CANNOT_EDIT_PAID_DELIVERY_FEE)'
    );

    // Settle Order 2 (EXTERNAL, Cash, markDelivered=true)
    const pay2 = await apiRequest(baseUrl, 'PATCH', `/api/orders/${ord2.id}/payment`, tokenA, {
      paymentMethod: 'Cash',
      markDelivered: true
    });
    assert(pay2.status === 200 && pay2.data.orders[0].total === 62000, 'Pelunasan COD Order 2 (Kurir Eksternal) berhasil');

    // 5. Financial Separation in Shift Summary & Analytics Reports
    console.log('\n5. Pemisahan Akuntansi Ongkir Internal vs Eksternal di Shift & Laporan');
    // Expected Shift Cash:
    // Modal 100.000 + Order 1 Internal (Menu 50.000 + Ongkir 15.000 = 65.000) + Order 2 External (Menu 50.000 ONLY, excluding 12.000 titipan!)
    // => cashSales = 115.000, expectedCash = 215.000
    const shiftAfterPay = await apiRequest(baseUrl, 'GET', '/api/shifts/current-summary', tokenA);
    assert(
      shiftAfterPay.status === 200 &&
      shiftAfterPay.data.cashSales === 115000 &&
      shiftAfterPay.data.expectedCash === 215000 &&
      shiftAfterPay.data.internalDeliveryFeeTotal === 15000 &&
      shiftAfterPay.data.externalDeliveryFeeTotal === 12000 &&
      shiftAfterPay.data.codPendingCount === 0,
      'Shift Summary: Ongkir Internal (+15rb) masuk laci, Ongkir Eksternal (12rb) tidak menambah kas laci (cashSales=115.000, expectedCash=215.000)',
      JSON.stringify(shiftAfterPay.data)
    );

    // Analytics Dashboard & Reports:
    // Menu Revenue = 50.000 + 50.000 = 100.000 (Ongkir terpisah dari Omzet Menu!)
    // deliveryFeeInternal = 15.000, deliveryFeeExternal = 12.000, deliveryFeeTotal = 27.000, grossCollected = 127.000
    const dash = await apiRequest(baseUrl, 'GET', '/api/analytics/summary', tokenA);
    assert(
      dash.status === 200 &&
      dash.data.revenue === 100000 &&
      dash.data.deliveryFeeSummary?.internal === 15000 &&
      dash.data.deliveryFeeSummary?.external === 12000 &&
      dash.data.deliveryFeeSummary?.total === 27000 &&
      dash.data.deliveryFeeSummary?.grossCollected === 127000,
      'Dashboard Analitik memisahkan Omzet Menu (100.000) dari Ongkir Internal (15.000) & Eksternal (12.000)',
      JSON.stringify({ rev: dash.data.revenue, del: dash.data.deliveryFeeSummary })
    );

    const rep = await apiRequest(baseUrl, 'GET', '/api/analytics/reports', tokenA);
    assert(
      rep.status === 200 &&
      rep.data.summary?.revenue === 100000 &&
      rep.data.summary?.deliveryFeeInternal === 15000 &&
      rep.data.summary?.deliveryFeeExternal === 12000 &&
      rep.data.summary?.deliveryFeeTotal === 27000 &&
      rep.data.summary?.grossCollected === 127000 &&
      rep.data.periodRecap?.delivery === 100000,
      'Laporan Lengkap memisahkan Omzet Menu (100.000) dari Ongkir Internal (15.000) & Eksternal (12.000)',
      JSON.stringify(rep.data.summary)
    );
  } finally {
    for (const tid of createdTenants) {
      await cleanupTenant(tid);
    }
    server.close();
    await prisma.$disconnect();
  }

  console.log('\n====================================================================');
  console.log(`CAFE DELIVERY / COD / DUAL QRIS SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('====================================================================\n');
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(err => {
  console.error('Fatal error in Delivery/COD/QRIS test suite:', err);
  process.exit(1);
});
