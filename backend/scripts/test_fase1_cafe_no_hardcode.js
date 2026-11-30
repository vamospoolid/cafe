/**
 * FASE 1 AUTOMATED TEST SUITE: HILANGKAN HARDCODE -> KONFIGURASI PER TENANT (CAFE)
 * Memverifikasi:
 * 1. Modifier/add-on minuman tersimpan di tabel DrinkModifier per tenant dengan relasi eksplisit ke Ingredient.id (tanpa fuzzy matching).
 * 2. Perhitungan Pajak & Service Charge terpusat (orderPricing) & dihitung ulang di server pada POST /api/orders/dinein & POST /api/orders.
 * 3. QR Self-Order (DineInView) mendukung pilihan gula, es, suhu, dan modifier serta memotong stok bahan baku.
 * 4. Dashboard & Analytics bebas dari hardcode target omzet 2.5 juta (menampilkan configured: false jika belum diatur).
 * 5. Checklist SOP Barista tersimpan di Settings.sopChecklistConfig per tenant (bisa CRUD & clone preset).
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
const ordersRoutes = require('../src/routes/orders').default;
const analyticsRoutes = require('../src/routes/analytics').default;

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_pooos_key';

async function startInProcessServer() {
  const app = express();
  app.use(express.json());
  app.use(tenantResolverMiddleware);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/orders', ordersRoutes);
  app.use('/api/analytics', analyticsRoutes);

  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.on('error', reject);
  });
}

async function runFase1Tests() {
  console.log('================================================================');
  console.log('🧪 MEMULAI AUTOMATED TEST FASE 1: KONFIGURASI PER TENANT (CAFE)');
  console.log('================================================================\n');

  const suffix = Date.now().toString().slice(-6);
  const slugA = `test-f1-cafe-a-${suffix}`;
  const slugB = `test-f1-cafe-b-${suffix}`;

  let serverObj = null;
  let tenantA, tenantB, userA, userB, tokenA, tokenB;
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

    // 1. Setup 2 Tenant Kafe Terisolasi
    tenantA = await prisma.tenant.create({
      data: {
        name: `Kafe Fase1 Alpha ${suffix}`,
        slug: slugA,
        status: 'ACTIVE',
        businessType: 'CAFE',
      },
    });
    tenantB = await prisma.tenant.create({
      data: {
        name: `Kafe Fase1 Beta ${suffix}`,
        slug: slugB,
        status: 'ACTIVE',
        businessType: 'CAFE',
      },
    });

    userA = await prisma.user.create({
      data: {
        name: 'Owner Fase1 A',
        username: `owner_f1_a_${suffix}`,
        passwordHash: 'hashed_password',
        permissions: JSON.stringify(['settings.manage', 'pos.access']),
        role: 'OWNER',
        tenantId: tenantA.id,
        status: 'Aktif',
      },
    });
    userB = await prisma.user.create({
      data: {
        name: 'Owner Fase1 B',
        username: `owner_f1_b_${suffix}`,
        passwordHash: 'hashed_password',
        permissions: JSON.stringify(['settings.manage', 'pos.access']),
        role: 'OWNER',
        tenantId: tenantB.id,
        status: 'Aktif',
      },
    });

    await prisma.tenantMembership.createMany({
      data: [
        { userId: userA.id, tenantId: tenantA.id, status: 'ACTIVE' },
        { userId: userB.id, tenantId: tenantB.id, status: 'ACTIVE' },
      ],
    });

    tokenA = jwt.sign(
      { id: userA.id, userId: userA.id, username: userA.username, role: 'OWNER', tenantId: tenantA.id, businessType: 'CAFE' },
      JWT_SECRET,
      { expiresIn: '1h' }
    );
    tokenB = jwt.sign(
      { id: userB.id, userId: userB.id, username: userB.username, role: 'OWNER', tenantId: tenantB.id, businessType: 'CAFE' },
      JWT_SECRET,
      { expiresIn: '1h' }
    );

    // ─── TEST 1: Static Code Verification (Zero Fuzzy Matching & Zero Hardcoded Tax/Omzet) ───
    console.log('1️⃣  Verifikasi Eliminasi Hardcode pada Source Code...');
    const ordersPath = path.join(__dirname, '../src/routes/orders.ts');
    const ordersCode = fs.readFileSync(ordersPath, 'utf8');
    assert(
      !ordersCode.includes('Biji Kopi|Susu|Sirup'),
      'Fuzzy string matching bahan baku modifier di orders.ts telah dihapus sepenuhnya'
    );

    const dineInPath = path.join(__dirname, '../../frontend/src/components/DineInView.tsx');
    const dineInCode = fs.readFileSync(dineInPath, 'utf8');
    assert(
      !dineInCode.includes('* 0.11') && !dineInCode.includes('* 0.05'),
      'DineInView.tsx tidak lagi menghardcode pajak 11% (0.11) dan service charge 5% (0.05)'
    );

    const modalPath = path.join(__dirname, '../../frontend/src/components/DrinkCustomizationModal.tsx');
    const modalCode = fs.readFileSync(modalPath, 'utf8');
    assert(
      !modalCode.includes('DEFAULT_CAFE_ADDONS'),
      'DrinkCustomizationModal.tsx tidak lagi memakai konstanta hardcoded DEFAULT_CAFE_ADDONS'
    );

    const dashPath = path.join(__dirname, '../../frontend/src/components/DashboardView.tsx');
    const dashCode = fs.readFileSync(dashPath, 'utf8');
    assert(
      !dashCode.includes('2500000') && !dashCode.includes('< Rp 2.5 Juta'),
      'DashboardView.tsx bebas dari fallback target omzet hardcoded Rp 2.5 Juta'
    );

    // ─── TEST 2: Modifier CRUD, Isolasi Lintas Tenant, & Pemotongan Bahan Baku Berbasis ID ───
    console.log('\n2️⃣  Menguji Modifier Minuman per Tenant & Pemotongan Stok Bahan Baku (ID Eksplisit)...');
    const coffeeBeanA = await prisma.ingredient.create({
      data: {
        tenantId: tenantA.id,
        name: `Arabica Specialty Bean ${suffix}`,
        category: 'DRINK',
        unit: 'gram',
        stock: 500,
        minStock: 50,
        buyPrice: 300,
      },
    });

    const createModRes = await request('POST', '/api/settings/modifiers', {
      token: tokenA,
      body: {
        name: 'Extra Double Ristretto',
        category: 'COFFEE',
        price: 7000,
        emoji: '☕',
        ingredientId: coffeeBeanA.id,
        qtyUsed: 20,
        unit: 'gram',
      },
    });
    assert(
      createModRes.status === 201 && createModRes.data?.ingredientId === coffeeBeanA.id,
      'Tenant A berhasil membuat modifier minuman yang terhubung eksplisit ke Ingredient.id',
      `status=${createModRes.status}`
    );
    const modifierIdA = createModRes.data?.id;

    // Pastikan Tenant B tidak melihat modifier Tenant A dan tidak bisa mengubah/menghapusnya
    const getModB = await request('GET', '/api/settings/modifiers', { token: tokenB });
    assert(
      getModB.status === 200 && Array.isArray(getModB.data) && getModB.data.length === 0,
      'Tenant B memiliki daftar modifier kosong (tidak bocor dari Tenant A)'
    );

    const deleteCrossMod = await request('DELETE', `/api/settings/modifiers/${modifierIdA}`, { token: tokenB });
    assert(
      deleteCrossMod.status === 404,
      'Tenant B ditolak (404) saat mencoba menghapus modifier milik Tenant A'
    );

    // ─── TEST 3: Perhitungan Pajak/Service Terpusat & Server-Side Recalculation pada QR Self-Order ───
    console.log('\n3️⃣  Menguji Pajak/Service Dinamis & Rekalkulasi Server pada QR Self-Order...');
    await request('PUT', '/api/settings', {
      token: tokenA,
      body: {
        storeName: `Kafe Alpha ${suffix}`,
        taxRate: 10,
        serviceCharge: 5,
        includeTax: false,
        enableDrinkCustomization: true,
      },
    });

    const catA = await prisma.category.create({
      data: { tenantId: tenantA.id, name: 'Coffee Bar' },
    });
    const prodA = await prisma.product.create({
      data: {
        tenantId: tenantA.id,
        name: 'Iced Cafe Latte',
        sellPrice: 25000,
        buyPrice: 8000,
        stock: 100,
        categoryId: catA.id,
      },
    });
    const tableA = await prisma.table.create({
      data: {
        tenantId: tenantA.id,
        tableNo: `A1-${suffix}`,
        capacity: 4,
        status: 'Available',
      },
    });

    // Public settings check for DineInView
    const pubSettingsRes = await request('GET', `/api/settings/public?tableId=${tableA.id}`);
    assert(
      pubSettingsRes.status === 200 &&
        pubSettingsRes.data?.taxRate === 10 &&
        pubSettingsRes.data?.serviceCharge === 5 &&
        pubSettingsRes.data?.enableDrinkCustomization === true,
      'GET /api/settings/public mengembalikan taxRate (10%), serviceCharge (5%), dan enableDrinkCustomization milik tenant meja'
    );

    // Simulasikan QR Self-Order dengan 2 cup Iced Cafe Latte (25.000) + modifier Extra Double Ristretto (+7.000) = 32.000/cup -> subtotal 64.000
    // Client sengaja mengirim subtotal/tax/total palsu (Rp 100) untuk menguji server-side recalculation
    const dineInOrderRes = await request('POST', '/api/orders/dinein', {
      body: {
        customerName: 'Budi Self-Order',
        customerPhone: '08123456789',
        tableId: tableA.id,
        tenantId: tenantA.id,
        items: [
          {
            productId: prodA.id,
            qty: 2,
            price: 100, // Harga dimanipulasi client
            notes: '[Iced | Sugar: Less Sugar | Ice: Normal Ice] Addon: +Extra Double Ristretto',
            selectedAddons: [{ modifierId: modifierIdA, name: 'Extra Double Ristretto' }],
          },
        ],
        subtotal: 100,
        tax: 0,
        serviceCharge: 0,
        total: 100,
      },
    });

    const createdOrder = dineInOrderRes.data?.order;
    // Harga benar: (25.000 + 7.000) * 2 = 64.000. Service 5% = 3.200. Pajak 10% = 6.400. Total = 73.600.
    assert(
      dineInOrderRes.status === 201 &&
        createdOrder?.subtotal === 64000 &&
        createdOrder?.serviceCharge === 3200 &&
        createdOrder?.tax === 6400 &&
        createdOrder?.total === 73600,
      'POST /api/orders/dinein menghitung ulang harga produk + modifier + pajak 10% + service 5% di server (mengabaikan total palsu dari client)',
      `got subtotal=${createdOrder?.subtotal}, tax=${createdOrder?.tax}, service=${createdOrder?.serviceCharge}, total=${createdOrder?.total}`
    );

    // Cek apakah stok bahan baku modifier terpotong tepat 20g * 2 = 40g (500 -> 460)
    const updatedBean = await prisma.ingredient.findUnique({ where: { id: coffeeBeanA.id } });
    assert(
      updatedBean?.stock === 460,
      'Stok bahan baku modifier pada QR Self-Order terpotong akurat berdasarkan relasi ID (500g -> 460g)',
      `stock=${updatedBean?.stock}`
    );

    // ─── TEST 4: Dashboard Target Omzet Tanpa Hardcode 2.5 Juta ───
    console.log('\n4️⃣  Menguji Dashboard Analytics Tanpa Hardcode Target Omzet 2.5 Juta...');
    const dashResB = await request('GET', '/api/analytics/summary', { token: tokenB });
    assert(
      dashResB.status === 200 &&
        dashResB.data?.omzetBonusTier?.configured === false &&
        dashResB.data?.omzetBonusTier?.nextGoalAmount === null,
      'Tenant baru yang belum mengatur target omzet menerima configured=false & nextGoalAmount=null (bukan 2.500.000)',
      `got=${JSON.stringify(dashResB.data?.omzetBonusTier)}`
    );

    // ─── TEST 5: Checklist SOP Barista Per Tenant (CRUD & Clone Preset) ───
    console.log('\n5️⃣  Menguji Konfigurasi Checklist SOP Barista per Tenant...');
    const sopInitRes = await request('GET', '/api/settings/sop-templates', { token: tokenA });
    assert(
      sopInitRes.status === 200 && sopInitRes.data?.configured === false,
      'Tenant baru awalnya memiliki status SOP configured=false (tidak dipaksakan)'
    );

    const sopCloneRes = await request('POST', '/api/settings/sop-templates/clone-preset', { token: tokenA });
    assert(
      sopCloneRes.status === 200 &&
        sopCloneRes.data?.configured === true &&
        sopCloneRes.data?.templates?.opening?.length > 0,
      'Tenant berhasil meng-clone preset awal SOP Kafe ke database Settings'
    );

    const customSopRes = await request('PUT', '/api/settings/sop-templates', {
      token: tokenA,
      body: {
        opening: ['Kalibrasi La Marzocco Linea PB (Dose 18g, Yield 36g)', 'Cek suhu susu Fresh Milk 4C'],
        closing: ['Backflush mesin kopi dengan Cafiza', 'Tutup kasir & kunci pintu kafe'],
        stock_check: ['Cek stok biji kopi House Blend'],
      },
    });
    assert(
      customSopRes.status === 200 &&
        customSopRes.data?.templates?.opening?.length === 2 &&
        customSopRes.data?.templates?.opening?.[0].includes('La Marzocco'),
      'Tenant berhasil mengubah & menyimpan item Checklist SOP Barista kustom per tenant'
    );

    // Pastikan SOP Tenant B tetap kosong (terisolasi dari Tenant A)
    const sopCheckB = await request('GET', '/api/settings/sop-templates', { token: tokenB });
    assert(
      sopCheckB.status === 200 && sopCheckB.data?.configured === false,
      'Konfigurasi SOP Tenant B tetap terisolasi dari perubahan SOP Tenant A'
    );
  } finally {
    if (serverObj?.server) {
      serverObj.server.close();
    }
    // Cleanup test tenants
    if (tenantA?.id || tenantB?.id) {
      const ids = [tenantA?.id, tenantB?.id].filter(Boolean);
      await prisma.auditLog.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.orderItem.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.order.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.ingredientLog.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.drinkModifier.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.product.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.category.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.ingredient.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.table.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.settings.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.user.deleteMany({ where: { tenantId: { in: ids } } });
      await prisma.tenant.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.$disconnect();
  }

  console.log('\n================================================================');
  console.log(`🏁 HASIL TEST FASE 1: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================');
  process.exit(failed > 0 ? 1 : 0);
}

runFase1Tests().catch(err => {
  console.error('Unhandled error in Fase 1 test:', err);
  process.exit(1);
});
