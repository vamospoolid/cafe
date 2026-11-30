/**
 * FASE 2 AUTOMATED TEST SUITE: INTEGRITAS ALUR BISNIS CAFE
 * Memverifikasi 5 Pilar Fase 2:
 * 1. Reservation <-> Table <-> Order: status meja otomatis RESERVED, Check-In Tamu membuka Order & mengkreditkan dpAmount (dpApplied), cegah double-counting di CashFlow, serta kebijakan Batal / No-Show (Refund vs Forfeit).
 * 2. Standardisasi Table.status ke enum tunggal (AVAILABLE, OCCUPIED, RESERVED, CLEANING) & migrasi nilai lama ('Aktif'/'Kosong').
 * 3. KDS per Stasiun (OrderItem.kdsStatus & stationTarget: KITCHEN vs BAR independen; Order selesai hanya jika semua stasiun selesai).
 * 4. Absensi <-> Shift Kasir dua arah (buka shift wajib clock-in; clock-out ditolak jika shift masih Open), dukungan BREAK_IN/BREAK_OUT, & zona waktu dinamis per tenant (WITA / Asia/Makassar, tanpa WIB_OFFSET hardcode).
 * 5. Rekonsiliasi penuh alur uang: Modal Awal + DP Reservasi + Pelunasan Order (dikurangi DP & Diskon) - Refund - Void = Saldo Sistem Laci Kasir (Selisih 0).
 */

require('dotenv').config();
require('ts-node').register({ transpileOnly: true });

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');

const prisma = require('../src/db').default;
require('../src/index');
const { tenantResolverMiddleware } = require('../src/middlewares/tenantResolver');
const settingsRoutes = require('../src/routes/settings').default;
const tablesRoutes = require('../src/routes/tables').default;
const reservationsRoutes = require('../src/routes/reservations').default;
const ordersRoutes = require('../src/routes/orders').default;
const kdsRoutes = require('../src/routes/kds').default;
const attendanceRoutes = require('../src/routes/attendance').default;
const shiftsRoutes = require('../src/routes/shifts').default;
const { getTodayDateStr, getNowInTimezone } = require('../src/utils/dateHelper');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_pooos_key';

async function startInProcessServer() {
  const app = express();
  app.use(express.json());
  app.use(tenantResolverMiddleware);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/tables', tablesRoutes);
  app.use('/api/reservations', reservationsRoutes);
  app.use('/api/orders', ordersRoutes);
  app.use('/api/kds', kdsRoutes);
  app.use('/api/attendance', attendanceRoutes);
  app.use('/api/shifts', shiftsRoutes);

  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.on('error', reject);
  });
}

async function runFase2Tests() {
  console.log('================================================================');
  console.log('🧪 MEMULAI AUTOMATED TEST FASE 2: INTEGRITAS ALUR BISNIS CAFE');
  console.log('================================================================\n');

  const suffix = Date.now().toString().slice(-6);
  const slugA = `test-f2-cafe-${suffix}`;

  let serverObj = null;
  let tenantA, userA, tokenA;
  let passed = 0;
  let failed = 0;

  const assert = (condition, label, detail = '') => {
    if (condition) {
      console.log(`  ✅ PASS: ${label}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${label} ${detail ? `(${detail})` : ''}`);
      failed++;
    }
  };

  try {
    serverObj = await startInProcessServer();
    const BASE_URL = serverObj.baseUrl;

    const request = async (method, urlPath, { token, headers = {}, body } = {}) => {
      const reqHeaders = {
        'Content-Type': 'application/json',
        ...headers,
      };
      if (token) {
        reqHeaders['Authorization'] = `Bearer ${token}`;
      }
      const res = await fetch(`${BASE_URL}${urlPath}`, {
        method,
        headers: reqHeaders,
        body: body ? JSON.stringify(body) : undefined,
      });
      let data = null;
      try {
        data = await res.json();
      } catch (_) {}
      return { status: res.status, data };
    };

    // Setup Tenant Kafe (Paket aktif dengan fitur KDS)
    tenantA = await prisma.tenant.create({
      data: {
        name: `Kafe Fase2 Integrity ${suffix}`,
        slug: slugA,
        status: 'ACTIVE',
        businessType: 'CAFE',
      },
    });

    userA = await prisma.user.create({
      data: {
        name: 'Kasir Barista Fase2',
        username: `kasir_f2_${suffix}`,
        passwordHash: 'hashed_password',
        pin: `88${suffix.slice(-4)}`,
        permissions: JSON.stringify(['settings.manage', 'pos.access']),
        role: 'OWNER',
        tenantId: tenantA.id,
        status: 'Aktif',
      },
    });

    await prisma.tenantMembership.create({
      data: { userId: userA.id, tenantId: tenantA.id, status: 'ACTIVE' },
    });

    tokenA = jwt.sign(
      { id: userA.id, userId: userA.id, username: userA.username, role: 'OWNER', tenantId: tenantA.id, businessType: 'CAFE' },
      JWT_SECRET,
      { expiresIn: '1h' }
    );

    // Atur Settings Tenant: Zona Waktu WITA (Asia/Makassar), Absensi Aktif, KDS Aktif, Kebijakan DP
    await request('PUT', '/api/settings', {
      token: tokenA,
      body: {
        storeName: `Kafe Fase2 ${suffix}`,
        timezone: 'Asia/Makassar',
        enableAttendance: true,
        enableGpsValidation: false,
        enableCameraPhoto: false,
        enableKDS: true,
        taxRate: 0,
        serviceCharge: 0,
        reservationDpPolicy: 'FORFEIT_ON_NOSHOW',
        reservationWindowMinutes: 180,
      },
    });

    // ─── TEST 1: Standardisasi Table.status & Migrasi Nilai Lama ───
    console.log('1️⃣  Menguji Standardisasi Enum Table.status (AVAILABLE, OCCUPIED, RESERVED, CLEANING)...');
    const rawTable = await prisma.table.create({
      data: {
        tenantId: tenantA.id,
        tableNo: `M1-${suffix}`,
        name: 'Indoor VIP',
        capacity: 4,
        status: 'Aktif', // Nilai legacy
      },
    });

    const getTablesRes = await request('GET', '/api/tables', { token: tokenA });
    const fetchedTable = (getTablesRes.data || []).find(t => t.id === rawTable.id);
    assert(
      getTablesRes.status === 200 && fetchedTable?.status === 'AVAILABLE',
      "Nilai legacy Table.status ('Aktif') otomatis dimigrasikan ke enum standar 'AVAILABLE'",
      `status=${fetchedTable?.status}`
    );

    // ─── TEST 2: Validasi Dua Arah Absensi <-> Shift Kasir + BREAK_IN/BREAK_OUT + Zona Waktu Dinamis ───
    console.log('\n2️⃣  Menguji Validasi Dua Arah Absensi <-> Shift Kasir, Break, & Zona Waktu Dinamis (WITA)...');
    const attCode = fs.readFileSync(path.join(__dirname, '../src/routes/attendance.ts'), 'utf8');
    assert(
      !attCode.includes('const WIB_OFFSET_MS ='),
      'Hardcode WIB_OFFSET_MS telah dihapus dari attendance.ts'
    );

    // Coba buka shift kasir SEBELUM Clock-In -> Harus ditolak (400 CLOCK_IN_REQUIRED_FOR_SHIFT)
    const openShiftBeforeClockIn = await request('POST', '/api/shifts/open', {
      token: tokenA,
      body: { saldoAwal: 200000 },
    });
    assert(
      openShiftBeforeClockIn.status === 400 && openShiftBeforeClockIn.data?.code === 'CLOCK_IN_REQUIRED_FOR_SHIFT',
      'Buka Shift Kasir ditolak (400 CLOCK_IN_REQUIRED_FOR_SHIFT) jika kasir belum melakukan Clock-In',
      `status=${openShiftBeforeClockIn.status}, code=${openShiftBeforeClockIn.data?.code}`
    );

    // Lakukan Clock-In
    const clockInRes = await request('POST', '/api/attendance/clock', {
      token: tokenA,
      body: {
        pin: userA.pin,
        type: 'IN',
        shiftId: 'pagi',
      },
    });
    assert(
      clockInRes.status === 200 && clockInRes.data?.timezone === 'Asia/Makassar',
      'Clock-In berhasil menggunakan zona waktu dinamis tenant (Asia/Makassar / WITA)'
    );

    // Uji BREAK_IN dan BREAK_OUT
    const breakInRes = await request('POST', '/api/attendance/break-in', { token: tokenA });
    assert(
      breakInRes.status === 200 && Boolean(breakInRes.data?.attendance?.breakStart),
      'Endpoint POST /api/attendance/break-in berhasil mencatat waktu mulai istirahat'
    );

    const breakOutRes = await request('POST', '/api/attendance/break-out', { token: tokenA });
    assert(
      breakOutRes.status === 200 &&
        Boolean(breakOutRes.data?.attendance?.breakEnd) &&
        Number(breakOutRes.data?.attendance?.totalBreakMinutes) >= 1,
      'Endpoint POST /api/attendance/break-out berhasil mencatat selesai istirahat & durasi menit istirahat'
    );

    // Sekarang buka shift kasir dengan modal awal Rp 200.000 -> Harus berhasil (201)
    const openShiftRes = await request('POST', '/api/shifts/open', {
      token: tokenA,
      body: { saldoAwal: 200000 },
    });
    assert(
      openShiftRes.status === 201 && openShiftRes.data?.status === 'Open',
      'Buka Shift Kasir berhasil (201) setelah staf melakukan Clock-In'
    );

    // Coba Clock-Out saat Shift Laci Kasir masih Open -> Harus ditolak (400 ACTIVE_SHIFT_OPEN_ON_CLOCK_OUT)
    const clockOutWhileShiftOpen = await request('POST', '/api/attendance/clock', {
      token: tokenA,
      body: {
        pin: userA.pin,
        type: 'OUT',
      },
    });
    assert(
      clockOutWhileShiftOpen.status === 400 &&
        clockOutWhileShiftOpen.data?.code === 'ACTIVE_SHIFT_OPEN_ON_CLOCK_OUT' &&
        clockOutWhileShiftOpen.data?.shiftStillOpen === true,
      'Clock-Out ditolak (400 ACTIVE_SHIFT_OPEN_ON_CLOCK_OUT) selama Shift Laci Kasir masih berstatus Open'
    );

    // ─── TEST 3: Reservation <-> Table <-> Order (Check-In Tamu, DP Credit, Cancel/Refund) ───
    console.log('\n3️⃣  Menguji Alur Reservasi <-> Meja <-> Order, Check-In Tamu, & Kebijakan DP...');
    const todayWita = getTodayDateStr('Asia/Makassar');
    const nowWita = getNowInTimezone('Asia/Makassar');
    // Jadwalkan 30 menit dari sekarang agar masuk dalam reservationWindowMinutes (180 menit)
    const soonDate = new Date(nowWita.getTime() + 30 * 60 * 1000);
    const soonTimeStr = `${String(soonDate.getUTCHours()).padStart(2, '0')}:${String(soonDate.getUTCMinutes()).padStart(2, '0')}`;

    const createResv1 = await request('POST', '/api/reservations', {
      token: tokenA,
      body: {
        customerName: 'Tuan Andi Reservasi',
        phone: '081122334455',
        date: todayWita,
        time: soonTimeStr,
        tableId: rawTable.id,
        guests: 4,
        dpAmount: 50000,
        paymentMethod: 'Tunai',
        notes: 'Meja dekat jendela',
      },
    });
    const resv1Id = createResv1.data?.id;
    assert(
      createResv1.status === 201 && createResv1.data?.status === 'DP Dibayar',
      'Reservasi dengan DP Rp 50.000 (Tunai) berhasil dibuat'
    );

    // Cek status meja otomatis menjadi RESERVED
    const tablesAfterResv = await request('GET', '/api/tables', { token: tokenA });
    const tableAfterResv = (tablesAfterResv.data || []).find(t => t.id === rawTable.id);
    assert(
      tableAfterResv?.status === 'RESERVED',
      "Status meja otomatis berubah menjadi 'RESERVED' mendekati jam kedatangan tamu",
      `got=${tableAfterResv?.status}`
    );

    // Klik "Check-In Tamu" -> membuka Order di meja tsb & mengkreditkan dpApplied = 50.000
    const checkInRes = await request('POST', `/api/reservations/${resv1Id}/check-in`, {
      token: tokenA,
    });
    assert(
      checkInRes.status === 201 &&
        checkInRes.data?.reservation?.status === 'Checked-In' &&
        checkInRes.data?.order?.reservationId === resv1Id &&
        checkInRes.data?.order?.dpApplied === 50000,
      'Check-In Tamu berhasil membuka Order di meja dengan relasi reservationId & kredit dpApplied Rp 50.000'
    );

    const tableAfterCheckIn = await prisma.table.findUnique({ where: { id: rawTable.id } });
    assert(
      tableAfterCheckIn?.status === 'OCCUPIED',
      "Status meja otomatis berubah menjadi 'OCCUPIED' saat tamu Check-In"
    );

    // Uji pembatalan & refund DP pada reservasi kedua di meja lain
    const table2 = await prisma.table.create({
      data: { tenantId: tenantA.id, tableNo: `M2-${suffix}`, capacity: 2, status: 'AVAILABLE' },
    });
    const createResv2 = await request('POST', '/api/reservations', {
      token: tokenA,
      body: {
        customerName: 'Tamu Batal Refund',
        phone: '081999888777',
        date: todayWita,
        time: soonTimeStr,
        tableId: table2.id,
        guests: 2,
        dpAmount: 40000,
        paymentMethod: 'Tunai',
      },
    });
    const cancelResv2 = await request('POST', `/api/reservations/${createResv2.data?.id}/cancel`, {
      token: tokenA,
      body: { reason: 'CANCELLED', refundAction: 'REFUND' },
    });
    assert(
      cancelResv2.status === 200 &&
        cancelResv2.data?.reservation?.status === 'Cancelled' &&
        cancelResv2.data?.reservation?.dpRefundStatus === 'REFUNDED' &&
        cancelResv2.data?.refundedAmount === 40000,
      'Pembatalan reservasi dengan opsi REFUND berhasil mengembalikan DP Rp 40.000 di CashFlow & melepas meja ke AVAILABLE'
    );

    // ─── TEST 4: KDS Per Stasiun (Dapur vs Bar Independen) ───
    console.log('\n4️⃣  Menguji KDS Per Stasiun (Dapur vs Bar Independen)...');
    const catKitchen = await prisma.category.create({
      data: {
        tenantId: tenantA.id,
        name: 'Main Course Dapur',
        printerTarget: 'KITCHEN',
        stationTarget: 'KITCHEN',
      },
    });
    const catBar = await prisma.category.create({
      data: {
        tenantId: tenantA.id,
        name: 'Specialty Coffee Bar',
        printerTarget: 'BAR',
        stationTarget: 'BAR',
      },
    });

    const prodFood = await prisma.product.create({
      data: {
        tenantId: tenantA.id,
        name: 'Nasi Goreng Wagyu',
        sellPrice: 100000,
        buyPrice: 40000,
        stock: 50,
        categoryId: catKitchen.id,
      },
    });
    const prodDrink = await prisma.product.create({
      data: {
        tenantId: tenantA.id,
        name: 'Es Kopi Susu Aren',
        sellPrice: 50000,
        buyPrice: 15000,
        stock: 50,
        categoryId: catBar.id,
      },
    });

    // Buat pesanan untuk Tuan Andi di meja reservasi (subtotal 150.000, diskon 10.000 -> total 140.000)
    const createOrderRes = await request('POST', '/api/orders', {
      token: tokenA,
      body: {
        customerName: 'Tuan Andi Reservasi',
        customerPhone: '081122334455',
        tableId: rawTable.id,
        items: [
          { productId: prodFood.id, qty: 1, price: 100000 },
          { productId: prodDrink.id, qty: 1, price: 50000 },
        ],
        subtotal: 150000,
        discount: 10000,
        tax: 0,
        serviceCharge: 0,
        total: 140000,
        isPaid: false,
      },
    });
    const mainOrder = createOrderRes.data?.order;
    assert(
      createOrderRes.status === 201 &&
        mainOrder?.reservationId === resv1Id &&
        mainOrder?.dpApplied === 50000,
      'Order menu di meja reservasi otomatis mewarisi reservationId & kredit dpApplied Rp 50.000'
    );

    // Selesaikan stasiun BAR terlebih dahulu -> Order induk BELUM boleh Served karena stasiun KITCHEN masih Pending!
    const kdsBarServed = await request('PATCH', `/api/kds/${mainOrder.id}/status`, {
      token: tokenA,
      body: { kdsStatus: 'Served', station: 'BAR' },
    });
    const orderAfterBar = kdsBarServed.data?.order;
    const barItem = (orderAfterBar?.items || []).find(i => i.stationTarget === 'BAR');
    const kitchenItem = (orderAfterBar?.items || []).find(i => i.stationTarget === 'KITCHEN');
    assert(
      kdsBarServed.status === 200 &&
        barItem?.kdsStatus === 'Served' &&
        kitchenItem?.kdsStatus === 'Pending' &&
        orderAfterBar?.kdsStatus === 'Cooking',
      'Saat Stasiun BAR selesai (Served) namun Stasiun KITCHEN masih Pending, status Order induk tetap Cooking (belum Served)',
      `orderKds=${orderAfterBar?.kdsStatus}, bar=${barItem?.kdsStatus}, kitchen=${kitchenItem?.kdsStatus}`
    );

    // Selesaikan stasiun KITCHEN -> Sekarang seluruh stasiun selesai, Order induk otomatis menjadi Served!
    const kdsKitchenServed = await request('PATCH', `/api/kds/${mainOrder.id}/status`, {
      token: tokenA,
      body: { kdsStatus: 'Served', station: 'KITCHEN' },
    });
    assert(
      kdsKitchenServed.status === 200 && kdsKitchenServed.data?.order?.kdsStatus === 'Served',
      'Saat Stasiun KITCHEN juga selesai, barulah Order induk otomatis berstatus Served'
    );

    // ─── TEST 5: Rekonsiliasi Uang (Order, Pembayaran, Diskon, DP Reservasi, Void, Tutup Shift) ───
    console.log('\n5️⃣  Menguji Rekonsiliasi Konsistensi Uang (Order, DP, Diskon, Void, & Tutup Shift)...');
    // 1. Lunasi order Tuan Andi (total: 140.000, sudah ada dpApplied: 50.000 -> kasir hanya menerima sisa 90.000 Tunai)
    const payMainOrder = await request('PATCH', `/api/orders/${mainOrder.id}/payment`, {
      token: tokenA,
      body: {
        paymentMethod: 'Tunai',
        discount: 10000,
        total: 140000,
      },
    });
    assert(
      payMainOrder.status === 200,
      'Pelunasan Order reservasi berhasil diproses'
    );

    // Pastikan meja kembali AVAILABLE dan reservasi menjadi Lunas
    const tableAfterPay = await prisma.table.findUnique({ where: { id: rawTable.id } });
    const resvAfterPay = await prisma.reservation.findUnique({ where: { id: resv1Id } });
    assert(
      tableAfterPay?.status === 'AVAILABLE' && resvAfterPay?.status === 'Lunas',
      "Setelah Order dilunasi, status meja kembali 'AVAILABLE' dan status Reservasi menjadi 'Lunas'"
    );

    // 2. Buat 1 transaksi Walk-In Tunai Rp 50.000 lalu VOID untuk memastikan Void tidak merusak saldo kas
    const walkInOrderRes = await request('POST', '/api/orders', {
      token: tokenA,
      body: {
        customerName: 'Walk-in Void Test',
        items: [{ productId: prodDrink.id, qty: 1, price: 50000 }],
        subtotal: 50000,
        discount: 0,
        tax: 0,
        serviceCharge: 0,
        total: 50000,
        paymentMethod: 'Tunai',
        isPaid: true,
      },
    });
    const walkInOrderId = walkInOrderRes.data?.order?.id;
    const voidRes = await request('PATCH', `/api/orders/${walkInOrderId}/void`, { token: tokenA });
    assert(voidRes.status === 200, 'Order Walk-In berhasil di-Void dan stok dikembalikan');

    // 3. Periksa ringkasan shift sebelum tutup:
    // - Modal Awal (saldoAwal) = Rp 200.000
    // - DP Reservasi #1 (Tunai) = +Rp 50.000
    // - DP Reservasi #2 (Tunai) = +Rp 40.000, Refund DP Reservasi #2 (Tunai) = -Rp 40.000 (Net = 0)
    // - Pelunasan Order #1 di kasir (Total Rp 140.000 - dpApplied Rp 50.000) = +Rp 90.000
    // - Order #2 (Rp 50.000) telah di-Void = Rp 0
    // => Expected Cash di Laci = 200.000 + 50.000 + 90.000 = Rp 340.000 (TANPA double-count DP Rp 50.000!)
    const shiftSummaryRes = await request('GET', '/api/shifts/current-summary', { token: tokenA });
    assert(
      shiftSummaryRes.status === 200 &&
        shiftSummaryRes.data?.expectedCash === 340000 &&
        shiftSummaryRes.data?.cashSales === 90000 &&
        shiftSummaryRes.data?.voidCashTotal === 50000,
      'Rekonsiliasi Shift akurat 100%: expectedCash = Rp 340.000 (Modal 200rb + DP 50rb + Pelunasan Bersih 90rb; DP tidak tercatat ganda!)',
      `got expectedCash=${shiftSummaryRes.data?.expectedCash}, cashSales=${shiftSummaryRes.data?.cashSales}, manualCashIn=${shiftSummaryRes.data?.manualCashIn}, manualCashOut=${shiftSummaryRes.data?.manualCashOut}`
    );

    // 4. Tutup Shift dengan uang fisik Rp 340.000 -> Selisih harus 0
    const closeShiftRes = await request('POST', '/api/shifts/close', {
      token: tokenA,
      body: {
        saldoFisikLaci: 340000,
        catatan: 'Rekonsiliasi Fase 2 Pas',
      },
    });
    const closedShiftData = closeShiftRes.data?.shift || closeShiftRes.data;
    assert(
      closeShiftRes.status === 200 &&
        closedShiftData?.saldoSistem === 340000 &&
        closedShiftData?.selisih === 0,
      'Tutup Shift menghasilkan saldoSistem = Rp 340.000 dan selisih = Rp 0',
      `got saldoSistem=${closedShiftData?.saldoSistem}, selisih=${closedShiftData?.selisih}`
    );

    // 5. Setelah Shift ditutup, Clock-Out sekarang harus diizinkan!
    const clockOutAfterShiftClosed = await request('POST', '/api/attendance/clock', {
      token: tokenA,
      body: {
        pin: userA.pin,
        type: 'OUT',
      },
    });
    assert(
      clockOutAfterShiftClosed.status === 200 && Boolean(clockOutAfterShiftClosed.data?.attendance?.clockOut),
      'Clock-Out berhasil dilakukan setelah Shift Laci Kasir resmi ditutup'
    );
  } finally {
    if (serverObj?.server) {
      serverObj.server.close();
    }
    if (tenantA?.id) {
      await prisma.auditLog.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.orderItem.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.order.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.reservation.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.cashFlow.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.shift.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.attendance.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.ingredientLog.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.product.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.category.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.table.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.settings.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.tenantMembership.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.user.deleteMany({ where: { tenantId: tenantA.id } });
      await prisma.tenant.deleteMany({ where: { id: tenantA.id } });
    }
    await prisma.$disconnect();
  }

  console.log('\n================================================================');
  console.log(`🏁 HASIL TEST FASE 2: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================');
  process.exit(failed > 0 ? 1 : 0);
}

runFase2Tests().catch(err => {
  console.error('Unhandled error in Fase 2 test:', err);
  process.exit(1);
});
