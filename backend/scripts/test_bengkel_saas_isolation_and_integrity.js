/**
 * TAHAP B1 — BENGKEL SAAS MULTI-TENANT ISOLATION, RBAC, ANTI-FRAUD & ZERO-500 SUITE
 * Memverifikasi jaminan keamanan 6-lapis & integritas bisnis vertikal Bengkel:
 * 1. Cross-Tenant Isolation (Bengkel A vs Bengkel B vs Cafe C + 403 vertical guard)
 * 2. Cross-Tenant FK Injection & MechanicProfile Overwrite Prevention
 * 3. PostgreSQL Real FORCE RLS (15/15 tabel Bengkel + 70/70 total + runtime withTenantRLS)
 * 4. Emergency Platform Endpoint Locks (/local-dev/* & /features/*)
 * 5. RBAC Enforcement (MEKANIK & CASHIER vs OWNER)
 * 6. Anti-Fraud Server Pricing, Negative Qty, Net-of-Discount Commission & Anti-TOCTOU Concurrency
 * 7. Business Integrity (PIUTANG paidAmount=0 -> Debt, QRIS -> kasDigital, Public SPK masking/suspension)
 * 8. Zero-500 Regressions (vehicles.vin, apply-template, migrate-vertical + PIN rejection, delete-account)
 */

require('dotenv').config();
require('ts-node').register({ transpileOnly: true });

const express = require('express');
const http = require('http');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const prisma = require('../src/db').default;
const { ALL_TENANT_MODELS } = require('../src/db');
const { withTenantRLS } = require('../src/utils/prismaTenant');
const { getJwtSecret } = require('../src/utils/jwtSecret');
const { quotaService } = require('../src/services/QuotaService');
const { featureService } = require('../src/services/FeatureService');
const { whatsAppTriggerService } = require('../src/services/WhatsAppTriggerService');

// Load index first to initialize Socket.IO / helpers cleanly
require('../src/index');

const authRouter = require('../src/routes/auth').default;
const bengkelRouter = require('../src/routes/bengkel').default;
const categoriesRouter = require('../src/routes/categories').default;
const productsRouter = require('../src/routes/products').default;
const customersRouter = require('../src/routes/customers').default;
const vouchersRouter = require('../src/routes/vouchers').default;
const suppliersRouter = require('../src/routes/suppliers').default;
const shiftsRouter = require('../src/routes/shifts').default;
const cashflowRouter = require('../src/routes/cashflow').default;
const debtsRouter = require('../src/routes/debts').default;
const settingsRouter = require('../src/routes/settings').default;
const tenantResetRouter = require('../src/routes/tenantReset').default;
const publicInvoiceRouter = require('../src/routes/publicInvoice').default;
const platformAdminRouter = require('../src/routes/platformAdmin').default;
const featuresRouter = require('../src/routes/features').default;
const whatsappRouter = require('../src/routes/whatsapp').default;

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/auth', authRouter);
  app.use('/api/bengkel', bengkelRouter);
  app.use('/api/categories', categoriesRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/customers', customersRouter);
  app.use('/api/vouchers', vouchersRouter);
  app.use('/api/suppliers', suppliersRouter);
  app.use('/api/shifts', shiftsRouter);
  app.use('/api/cashflow', cashflowRouter);
  app.use('/api/debts', debtsRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/tenant-reset', tenantResetRouter);
  app.use('/api/public/invoice', publicInvoiceRouter);
  app.use('/api/platform-admin', platformAdminRouter);
  app.use('/api/features', featuresRouter);
  app.use('/api/whatsapp', whatsappRouter);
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
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => ({})) : await res.text();
  return { status: res.status, data };
}

async function cleanupTenant(tenantId) {
  if (!tenantId) return;
  try {
    await prisma.commissionPayout.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.workOrderInvoiceItem.deleteMany({ where: { invoice: { tenantId } } }).catch(() => {});
    await prisma.workOrderInvoice.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.workOrderReturnItem.deleteMany({ where: { return: { tenantId } } }).catch(() => {});
    await prisma.workOrderReturn.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.workOrderPart.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.workOrderService.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.workOrder.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.partRequest.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.supplierInvoicePayment.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.supplierInvoiceItem.deleteMany({ where: { invoice: { tenantId } } }).catch(() => {});
    await prisma.supplierInvoice.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.mechanicProfile.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.serviceType.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.vehicle.deleteMany({ where: { tenantId } }).catch(() => {});

    await prisma.debtPayment.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.debt.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.cashFlow.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.shift.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.orderItem.deleteMany({ where: { order: { tenantId } } }).catch(() => {});
    await prisma.order.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.table.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.product.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.category.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.customer.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.supplier.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.settings.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.auditLog.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.whatsAppTemplate.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.subscription.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.invoice.deleteMany({ where: { tenantId } }).catch(() => {});

    const mems = await prisma.tenantMembership.findMany({ where: { tenantId }, select: { userId: true } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.role.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.outlet.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenant.deleteMany({ where: { id: tenantId } }).catch(() => {});

    for (const m of mems) {
      const remaining = await prisma.tenantMembership.count({ where: { userId: m.userId } });
      if (remaining === 0) {
        await prisma.user.deleteMany({ where: { id: m.userId } }).catch(() => {});
      }
    }
  } catch (e) {
    console.warn(`[Cleanup warning ${tenantId}]`, e?.message);
  }
}

async function createStaffWithToken(tenantId, roleName, username, name) {
  const passwordHash = await bcrypt.hash('StaffPass123!', 10);
  let role = await prisma.role.findFirst({ where: { tenantId, name: roleName } });
  if (!role) {
    role = await prisma.role.create({ data: { tenantId, name: roleName, isSystem: true } });
  }
  const user = await prisma.user.create({
    data: {
      username,
      name,
      passwordHash,
      role: roleName,
      permissions: '{}',
      isPlatformAdmin: false
    }
  });
  await prisma.tenantMembership.create({
    data: { tenantId, userId: user.id, roleId: role.id, status: 'ACTIVE' }
  });
  const token = jwt.sign(
    { id: user.id, username: user.username, name: user.name, role: roleName, tenantId, roleId: role.id, isPlatformAdmin: false },
    getJwtSecret(),
    { expiresIn: '2h' }
  );
  return { user, token };
}

async function runTests() {
  console.log('\n==========================================================================');
  console.log('🔧  BENGKEL SAAS ISOLATION, RBAC, ANTI-FRAUD & ZERO-500 VERIFICATION SUITE');
  console.log('==========================================================================\n');

  const server = createTestServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const createdTenantIds = [];

  let passed = 0;
  let failed = 0;
  const assert = (cond, label, detail = '') => {
    if (cond) {
      passed++;
      console.log(`  ✅ PASS: ${label}`);
    } else {
      failed++;
      console.error(`  ❌ FAIL: ${label}${detail ? ` — ${detail}` : ''}`);
    }
  };

  const suffix = `${Date.now().toString().slice(-6)}${Math.floor(10 + Math.random() * 89)}`;
  const OWNER_PASS = 'BengkelOwner123!';

  const registerTenant = async (tag, businessType) => {
    const phone = `0819${tag}${suffix}`;
    const reqOtp = await apiRequest(baseUrl, 'POST', '/api/auth/request-otp', null, { target: phone, channel: 'WHATSAPP' });
    const verOtp = await apiRequest(baseUrl, 'POST', '/api/auth/verify-otp', null, { target: phone, otp: reqOtp.data?.otpPreview });
    const reg = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: `${businessType} Test ${tag.toUpperCase()} ${suffix}`,
      slug: `bkl${tag}${suffix}`,
      ownerName: `Owner ${tag.toUpperCase()}`,
      ownerUsername: `own_${tag}_${suffix}`,
      ownerPassword: OWNER_PASS,
      businessType,
      phone,
      verificationToken: verOtp.data?.verificationToken
    });
    if (reg.status !== 201 && reg.status !== 200) {
      throw new Error(`Gagal register ${businessType} ${tag}: status=${reg.status} body=${JSON.stringify(reg.data)}`);
    }
    createdTenantIds.push(reg.data.user.tenantId);
    // Pastikan taxRate=0 agar perhitungan tes eksak
    await prisma.settings.updateMany({ where: { tenantId: reg.data.user.tenantId }, data: { taxRate: 0, serviceCharge: 0 } });
    return {
      tenantId: reg.data.user.tenantId,
      slug: `bkl${tag}${suffix}`,
      ownerId: reg.data.user.id,
      token: reg.data.token
    };
  };

  try {
    // ─── SETUP 3 TENANTS: BENGKEL A, BENGKEL B, CAFE C ──────────────────────
    const tenantA = await registerTenant('a', 'BENGKEL');
    const tenantB = await registerTenant('b', 'BENGKEL');
    const tenantCafe = await registerTenant('c', 'CAFE');

    // Aktifkan komisi mekanik di Bengkel A (20%, SERVICE_ONLY) & buka shift kasir aktif
    const cfgRes = await apiRequest(baseUrl, 'PUT', '/api/bengkel/mechanics/settings', tenantA.token, {
      enableCommission: true,
      defaultCommissionRate: 0.2,
      commissionBase: 'SERVICE_ONLY'
    });
    assert(cfgRes.status === 200, 'Owner Bengkel A dapat menyimpan konfigurasi komisi mekanik');

    const shiftOpenRes = await apiRequest(baseUrl, 'POST', '/api/shifts/open', tenantA.token, { saldoAwal: 100000 });
    assert(shiftOpenRes.status === 200 || shiftOpenRes.status === 201, `Shift kasir Bengkel A berhasil dibuka (status=${shiftOpenRes.status})`);

    // Buat staff MEKANIK & CASHIER di Bengkel A
    const mechA = await createStaffWithToken(tenantA.tenantId, 'MEKANIK', `mek_a_${suffix}`, 'Mekanik Andi A');
    const cashA = await createStaffWithToken(tenantA.tenantId, 'CASHIER', `kas_a_${suffix}`, 'Kasir Budi A');

    // Buat profil mekanik di Bengkel A (20%)
    const mpA = await apiRequest(baseUrl, 'POST', '/api/bengkel/mechanics/profile', tenantA.token, {
      userId: mechA.user.id,
      commissionType: 'PERCENT',
      commissionRate: 0.20
    });
    assert(mpA.status === 200 || mpA.status === 201, `Owner Bengkel A dapat membuat profil mekanik (status=${mpA.status})`);

    // Seed Kategori, Sparepart (stock=20, buy=40k, retail=65k, mitra=55k, grosir=50k), Customer, Vehicle, ServiceType, Supplier di Bengkel A
    const catA = await prisma.category.create({ data: { tenantId: tenantA.tenantId, name: 'Oli Mesin A', printerTarget: 'NONE' } });
    const partA = await prisma.product.create({
      data: {
        tenantId: tenantA.tenantId,
        categoryId: catA.id,
        name: 'Oli Yamalube Super A',
        barcode: `OLI-A-${suffix}`,
        buyPrice: 40000,
        sellPrice: 65000,
        sellPriceRetail: 65000,
        sellPriceMitra: 55000,
        sellPriceGrosir: 50000,
        minQtyGrosir: 5,
        stock: 20,
        minStock: 3,
        status: 'Aktif'
      }
    });
    const custA = await prisma.customer.create({
      data: { tenantId: tenantA.tenantId, name: 'Hendra A', phone: `08123456${suffix.slice(-4)}`, priceTier: 'UMUM' }
    });
    const custMitraA = await prisma.customer.create({
      data: { tenantId: tenantA.tenantId, name: 'PT Fleet Mitra A', phone: `08129999${suffix.slice(-4)}`, priceTier: 'MITRA' }
    });
    const supA = await prisma.supplier.create({
      data: { tenantId: tenantA.tenantId, name: 'Distributor Part A', phone: '0811000111' }
    });

    // Uji POST /vehicles dengan field legacy `vin` (sebelumnya crash 500!)
    const vehResA = await apiRequest(baseUrl, 'POST', '/api/bengkel/vehicles', tenantA.token, {
      customerId: custA.id,
      plateNumber: `DD 1111 AA`,
      brand: 'Honda',
      model: 'Vario 160',
      vehicleType: 'MOTOR',
      year: 2024,
      vin: 'MH1KF123456789'
    });
    assert(vehResA.status === 201 && vehResA.data?.id, `POST /vehicles dengan field legacy vin tidak crash 500 (status=${vehResA.status})`);
    const vehAId = vehResA.data.id;

    const svcResA = await apiRequest(baseUrl, 'POST', '/api/bengkel/service-types', tenantA.token, {
      name: 'Tune Up Injeksi A',
      vehicleType: 'MOTOR',
      priceRetail: 100000,
      priceMitra: 80000,
      priceGrosir: 75000
    });
    assert(svcResA.status === 201 && svcResA.data?.id, `Owner Bengkel A membuat master jasa servis (status=${svcResA.status})`);
    const svcAId = svcResA.data.id;

    // Buat 1 SPK di Bengkel A
    const woResA = await apiRequest(baseUrl, 'POST', '/api/bengkel/work-orders', tenantA.token, {
      customerId: custA.id,
      vehicleId: vehAId,
      vehiclePlate: 'DD 1111 AA',
      vehicleBrand: 'Honda',
      vehicleModel: 'Vario 160',
      vehicleType: 'MOTOR',
      mechanicId: mechA.user.id,
      complaint: 'Tarikan berat',
      services: [{ serviceTypeId: svcAId, qty: 1, mechanicId: mechA.user.id }],
      parts: [{ productId: partA.id, qty: 2 }]
    });
    assert(woResA.status === 201 && woResA.data?.id, `SPK Bengkel A berhasil dibuat (status=${woResA.status})`);
    const woAId = woResA.data.id;
    const woASpk = woResA.data.spkNumber;

    // Buat Defecta & SupplierInvoice di Bengkel A
    const prResA = await apiRequest(baseUrl, 'POST', '/api/bengkel/part-requests', tenantA.token, {
      partName: 'V-Belt Vario 160 Original',
      brand: 'AHM',
      requestedQty: 2,
      customerName: 'Hendra A'
    });
    assert(prResA.status === 201, `Defecta Bengkel A berhasil dibuat (status=${prResA.status})`);

    const supInvResA = await apiRequest(baseUrl, 'POST', '/api/bengkel/supplier-invoices', tenantA.token, {
      supplierId: supA.id,
      invoiceNumber: `FKT-A-${suffix}`,
      paymentTerm: 'NET_14',
      items: [{ productId: partA.id, qty: 5, buyPrice: 42000 }]
    });
    assert(supInvResA.status === 201, `Faktur Supplier Bengkel A berhasil dibuat (status=${supInvResA.status})`);
    const supInvAId = supInvResA.data.id;

    // ─── 1. CROSS-TENANT & VERTICAL GUARD ISOLATION ─────────────────────────
    console.log('📌 [1/8] Menguji Isolasi Lintas Tenant (Bengkel A vs Bengkel B vs Cafe C)...');

    const cafeHitBengkel = await apiRequest(baseUrl, 'GET', '/api/bengkel/work-orders', tenantCafe.token);
    const cafeHitReports = await apiRequest(baseUrl, 'GET', '/api/bengkel/reports/summary', tenantCafe.token);
    assert(
      cafeHitBengkel.status === 403 && cafeHitReports.status === 403,
      'Tenant CAFE diblokir 403 di seluruh endpoint /api/bengkel/*',
      `wo=${cafeHitBengkel.status}, rep=${cafeHitReports.status}`
    );

    const [bWos, bVehs, bSvcs, bMechs, bInvs, bPrs, bSupInvs] = await Promise.all([
      apiRequest(baseUrl, 'GET', '/api/bengkel/work-orders', tenantB.token),
      apiRequest(baseUrl, 'GET', '/api/bengkel/vehicles', tenantB.token),
      apiRequest(baseUrl, 'GET', '/api/bengkel/service-types', tenantB.token),
      apiRequest(baseUrl, 'GET', '/api/bengkel/mechanics', tenantB.token),
      apiRequest(baseUrl, 'GET', '/api/bengkel/invoices', tenantB.token),
      apiRequest(baseUrl, 'GET', '/api/bengkel/part-requests', tenantB.token),
      apiRequest(baseUrl, 'GET', '/api/bengkel/supplier-invoices', tenantB.token)
    ]);

    const leakedA =
      (bWos.data?.data || bWos.data || []).some?.(x => x.id === woAId) ||
      (bVehs.data || []).some?.(x => x.id === vehAId) ||
      (bSvcs.data || []).some?.(x => x.id === svcAId) ||
      (bMechs.data || []).some?.(x => x.userId === mechA.user.id) ||
      (bInvs.data || []).some?.(x => x.tenantId === tenantA.tenantId) ||
      (bPrs.data?.items || []).some?.(x => x.id === prResA.data?.id) ||
      (bSupInvs.data?.data || bSupInvs.data || []).some?.(x => x.id === supInvAId);

    assert(!leakedA, 'Bengkel B melihat 0 data milik Bengkel A di seluruh 7 list endpoint');

    const [idorWo, idorVeh, idorSvc, idorPr, idorSupInv] = await Promise.all([
      apiRequest(baseUrl, 'GET', `/api/bengkel/work-orders/${woAId}`, tenantB.token),
      apiRequest(baseUrl, 'PATCH', `/api/bengkel/vehicles/${vehAId}`, tenantB.token, { color: 'Hijau Hack' }),
      apiRequest(baseUrl, 'DELETE', `/api/bengkel/service-types/${svcAId}`, tenantB.token),
      apiRequest(baseUrl, 'DELETE', `/api/bengkel/part-requests/${prResA.data.id}`, tenantB.token),
      apiRequest(baseUrl, 'DELETE', `/api/bengkel/supplier-invoices/${supInvAId}`, tenantB.token)
    ]);
    assert(
      idorWo.status === 404 && idorVeh.status === 404 && idorSvc.status === 404 && idorPr.status === 404 && idorSupInv.status === 404,
      'Seluruh percobaan IDOR detail/mutasi Bengkel B terhadap ID milik Bengkel A ditolak 404',
      `wo=${idorWo.status}, veh=${idorVeh.status}, svc=${idorSvc.status}, pr=${idorPr.status}, supInv=${idorSupInv.status}`
    );

    // ─── 2. CROSS-TENANT FK INJECTION & MECHANIC PROFILE OVERWRITE ──────────
    console.log('\n📌 [2/8] Menguji Anti Cross-Tenant FK Injection & MechanicProfile Isolation...');

    const stockBeforeFkAttack = (await prisma.product.findUnique({ where: { id: partA.id } })).stock;

    const fkAttackProduct = await apiRequest(baseUrl, 'POST', '/api/bengkel/work-orders', tenantB.token, {
      vehiclePlate: 'B 9999 XX',
      parts: [{ productId: partA.id, qty: 3 }]
    });
    const fkAttackService = await apiRequest(baseUrl, 'POST', '/api/bengkel/work-orders', tenantB.token, {
      vehiclePlate: 'B 9999 XX',
      services: [{ serviceTypeId: svcAId, qty: 1 }]
    });
    const fkAttackMechanic = await apiRequest(baseUrl, 'POST', '/api/bengkel/work-orders', tenantB.token, {
      vehiclePlate: 'B 9999 XX',
      mechanicId: mechA.user.id
    });
    const fkAttackVehicle = await apiRequest(baseUrl, 'POST', '/api/bengkel/work-orders', tenantB.token, {
      vehicleId: vehAId,
      vehiclePlate: 'DD 1111 AA'
    });
    const fkAttackMechProfile = await apiRequest(baseUrl, 'POST', '/api/bengkel/mechanics/profile', tenantB.token, {
      userId: mechA.user.id,
      commissionType: 'PERCENT',
      commissionRate: 0.99
    });
    const fkAttackOilWa = await apiRequest(baseUrl, 'POST', '/api/bengkel/vehicles/send-oil-reminder', tenantB.token, {
      vehiclePlate: 'DD 1111 AA',
      customerPhone: '081234567890'
    });

    const stockAfterFkAttack = (await prisma.product.findUnique({ where: { id: partA.id } })).stock;
    const mpAAfterAttack = await prisma.mechanicProfile.findFirst({ where: { tenantId: tenantA.tenantId, userId: mechA.user.id } });

    assert(
      [400, 404].includes(fkAttackProduct.status) &&
      [400, 404].includes(fkAttackService.status) &&
      [400, 404].includes(fkAttackMechanic.status) &&
      [400, 404].includes(fkAttackVehicle.status) &&
      stockAfterFkAttack === stockBeforeFkAttack,
      'Cross-tenant FK injection (productId, serviceTypeId, mechanicId, vehicleId) ditolak & stok korban utuh',
      `prod=${fkAttackProduct.status}, svc=${fkAttackService.status}, mech=${fkAttackMechanic.status}, veh=${fkAttackVehicle.status}, stock=${stockBeforeFkAttack}->${stockAfterFkAttack}`
    );
    assert(
      fkAttackMechProfile.status === 404 && mpAAfterAttack && mpAAfterAttack.commissionRate === 0.20,
      'Cross-tenant overwrite MechanicProfile ditolak 404 & komisi mekanik Bengkel A tetap 20%',
      `status=${fkAttackMechProfile.status}, rate=${mpAAfterAttack?.commissionRate}`
    );
    assert(
      fkAttackOilWa.status === 404,
      'Cross-tenant WA Oil Reminder spoofing dengan plat milik Bengkel A ditolak 404',
      `status=${fkAttackOilWa.status}`
    );

    // ─── 3. POSTGRESQL REAL FORCE RLS (15/15 BENGKEL + 70/70 TOTAL) ─────────
    console.log('\n📌 [3/8] Menguji PostgreSQL Real FORCE RLS (15/15 Bengkel & 70/70 Total)...');

    assert(
      ALL_TENANT_MODELS.size >= 70,
      `db.ts ALL_TENANT_MODELS mencakup seluruh 70 model (aktual: ${ALL_TENANT_MODELS.size})`
    );

    const BENGKEL_TABLES = [
      'Vehicle', 'ServiceType', 'WorkOrder', 'WorkOrderService', 'WorkOrderPart',
      'WorkOrderReturn', 'WorkOrderReturnItem', 'MechanicProfile', 'CommissionPayout',
      'WorkOrderInvoice', 'WorkOrderInvoiceItem', 'PartRequest',
      'SupplierInvoice', 'SupplierInvoiceItem', 'SupplierInvoicePayment'
    ];

    const missingRlsAll = await prisma.$queryRaw`
      SELECT c.table_name
      FROM information_schema.columns c
      JOIN pg_class cls ON cls.relname = c.table_name
      JOIN pg_namespace n ON n.oid = cls.relnamespace AND n.nspname = 'public'
      WHERE c.table_schema = 'public'
        AND c.column_name = 'tenantId'
        AND (cls.relrowsecurity = false OR cls.relforcerowsecurity = false)
    `;

    const bengkelRlsRows = await prisma.$queryRaw`
      SELECT cls.relname AS table_name, cls.relrowsecurity, cls.relforcerowsecurity
      FROM pg_class cls
      JOIN pg_namespace n ON n.oid = cls.relnamespace AND n.nspname = 'public'
      WHERE cls.relname = ANY(${BENGKEL_TABLES})
    `;

    const all15Enforced =
      bengkelRlsRows.length === 15 &&
      bengkelRlsRows.every(r => r.relrowsecurity === true && r.relforcerowsecurity === true);

    assert(
      missingRlsAll.length === 0 && all15Enforced,
      `PostgreSQL FORCE ROW LEVEL SECURITY aktif di 15/15 tabel Bengkel & 0 tabel tanpa RLS`,
      `bengkelEnforced=${bengkelRlsRows.length}/15, missingAll=${JSON.stringify(missingRlsAll)}`
    );

    // Uji runtime withTenantRLS: Bengkel B query tabel Bengkel termasuk child tables -> 0 baris milik A
    const rlsCrossResult = await withTenantRLS(tenantB.tenantId, async (tx) => {
      const [wos, parts, supItems] = await Promise.all([
        tx.$queryRaw`SELECT id FROM "WorkOrder" WHERE id = ${woAId}`,
        tx.$queryRaw`SELECT id FROM "WorkOrderPart" WHERE "workOrderId" = ${woAId}`,
        tx.$queryRaw`SELECT id FROM "SupplierInvoiceItem" WHERE "invoiceId" = ${supInvAId}`
      ]);
      return { wos: wos.length, parts: parts.length, supItems: supItems.length };
    });
    assert(
      rlsCrossResult.wos === 0 && rlsCrossResult.parts === 0 && rlsCrossResult.supItems === 0,
      'Runtime withTenantRLS(Bengkel B) melihat 0 baris WorkOrder, WorkOrderPart & SupplierInvoiceItem milik Bengkel A',
      JSON.stringify(rlsCrossResult)
    );

    // ─── 4. EMERGENCY PLATFORM ENDPOINT LOCKS ───────────────────────────────
    console.log('\n📌 [4/8] Menguji Kunci Darurat Endpoint Platform (/local-dev/* & /features/*)...');

    const [pSwitchNoAuth, pPurgeOwner, pChangePlanOwner, pOverrideOwner, pTenantsOverviewOwner] = await Promise.all([
      apiRequest(baseUrl, 'POST', '/api/platform-admin/local-dev/switch-vertical', null, { targetVertical: 'CAFE' }),
      apiRequest(baseUrl, 'POST', '/api/platform-admin/local-dev/purge-test-data', tenantA.token, {}),
      apiRequest(baseUrl, 'POST', '/api/features/change-plan', tenantA.token, { tenantId: tenantA.tenantId, planCode: 'BUSINESS' }),
      apiRequest(baseUrl, 'POST', '/api/features/override', tenantA.token, { tenantId: tenantA.tenantId, featureKey: 'multi_outlet', isEnabled: true }),
      apiRequest(baseUrl, 'GET', '/api/features/tenants-overview', tenantA.token)
    ]);

    assert(
      pSwitchNoAuth.status === 401 &&
      pPurgeOwner.status === 403 &&
      pChangePlanOwner.status === 403 &&
      pOverrideOwner.status === 403 &&
      pTenantsOverviewOwner.status === 403,
      'Non-PlatformAdmin ditolak 401/403 di /local-dev/* dan /features/(change-plan|override|tenants-overview)',
      `switch=${pSwitchNoAuth.status}, purge=${pPurgeOwner.status}, plan=${pChangePlanOwner.status}, ovr=${pOverrideOwner.status}, list=${pTenantsOverviewOwner.status}`
    );

    // ─── 5. RBAC ENFORCEMENT (MEKANIK & CASHIER VS OWNER) ───────────────────
    console.log('\n📌 [5/8] Menguji RBAC Matriks Bengkel (MEKANIK & CASHIER vs OWNER)...');

    const [
      mekProfileDeny,
      mekPayoutDeny,
      mekPayDeny,
      mekCancelDeny,
      mekDelSupInvDeny,
      mekReportDeny,
      mekSvcCreateDeny,
      cashPayoutDeny,
      cashSvcCreateDeny
    ] = await Promise.all([
      apiRequest(baseUrl, 'POST', '/api/bengkel/mechanics/profile', mechA.token, { userId: mechA.user.id, commissionRate: 0.9 }),
      apiRequest(baseUrl, 'POST', '/api/bengkel/mechanics/payout', mechA.token, { mechanicProfileId: mpA.data.id, amount: 1000 }),
      apiRequest(baseUrl, 'POST', `/api/bengkel/work-orders/${woAId}/pay`, mechA.token, { paymentMethod: 'CASH', paidAmount: 230000 }),
      apiRequest(baseUrl, 'PATCH', `/api/bengkel/work-orders/${woAId}/status`, mechA.token, { status: 'CANCELLED', cancelReason: 'Sabotase' }),
      apiRequest(baseUrl, 'DELETE', `/api/bengkel/supplier-invoices/${supInvAId}`, mechA.token),
      apiRequest(baseUrl, 'GET', '/api/bengkel/reports/summary', mechA.token),
      apiRequest(baseUrl, 'POST', '/api/bengkel/service-types', mechA.token, { name: 'Hack Jasa', priceRetail: 1000 }),
      apiRequest(baseUrl, 'POST', '/api/bengkel/mechanics/payout', cashA.token, { mechanicProfileId: mpA.data.id, amount: 1000 }),
      apiRequest(baseUrl, 'POST', '/api/bengkel/service-types', cashA.token, { name: 'Hack Jasa Kasir', priceRetail: 1000 })
    ]);

    assert(
      mekProfileDeny.status === 403 &&
      mekPayoutDeny.status === 403 &&
      mekPayDeny.status === 403 &&
      mekCancelDeny.status === 403 &&
      mekDelSupInvDeny.status === 403 &&
      mekReportDeny.status === 403 &&
      mekSvcCreateDeny.status === 403,
      'MEKANIK ditolak 403 di seluruh endpoint finansial, komisi, void/cancel, laporan P&L, & master jasa',
      `prof=${mekProfileDeny.status}, payOut=${mekPayoutDeny.status}, woPay=${mekPayDeny.status}, cancel=${mekCancelDeny.status}, supDel=${mekDelSupInvDeny.status}, rep=${mekReportDeny.status}, svc=${mekSvcCreateDeny.status}`
    );
    assert(
      cashPayoutDeny.status === 403 && cashSvcCreateDeny.status === 403,
      'CASHIER ditolak 403 pada payout komisi mekanik & pembuatan master jasa',
      `payout=${cashPayoutDeny.status}, svc=${cashSvcCreateDeny.status}`
    );

    // Mekanik BOLEH mengerjakan SPK: PENDING -> IN_PROGRESS -> DONE
    const mekStart = await apiRequest(baseUrl, 'PATCH', `/api/bengkel/work-orders/${woAId}/status`, mechA.token, { status: 'IN_PROGRESS' });
    const mekDone = await apiRequest(baseUrl, 'PATCH', `/api/bengkel/work-orders/${woAId}/status`, mechA.token, { status: 'DONE' });
    assert(
      mekStart.status === 200 && mekDone.status === 200,
      'MEKANIK tetap bisa mengupdate progres SPK PENDING -> IN_PROGRESS -> DONE',
      `start=${mekStart.status}, done=${mekDone.status}`
    );

    // Cashier ditolak bila memberi diskon manual tanpa izin pos.discount
    const cashDiscountDeny = await apiRequest(baseUrl, 'POST', `/api/bengkel/work-orders/${woAId}/pay`, cashA.token, {
      paymentMethod: 'CASH',
      paidAmount: 200000,
      discount: 30000
    });
    assert(
      cashDiscountDeny.status === 403,
      'CASHIER tanpa izin pos.discount ditolak 403 saat mencoba memberi diskon manual di checkout SPK',
      `status=${cashDiscountDeny.status}`
    );

    // ─── 6. ANTI-FRAUD PRICING, NEGATIVE QTY & ANTI-TOCTOU CONCURRENCY ──────
    console.log('\n📌 [6/8] Menguji Server-Authoritative Pricing, Anti-Fraud & Concurrency Anti-TOCTOU...');

    // 6a. Kasir kirim price=0 -> server wajib pakai harga DB sesuai tier MITRA (55k part, 80k jasa) + simpan buyPrice
    const woPriceTamper = await apiRequest(baseUrl, 'POST', '/api/bengkel/work-orders', cashA.token, {
      customerId: custMitraA.id,
      vehiclePlate: 'DD 2222 MT',
      priceTier: 'MITRA',
      services: [{ serviceTypeId: svcAId, qty: 1, price: 0, mechanicId: mechA.user.id }],
      parts: [{ productId: partA.id, qty: 1, price: 0 }]
    });
    const dbPartTamper = await prisma.workOrderPart.findFirst({
      where: { workOrderId: woPriceTamper.data?.id }
    });
    // Moving Average HPP: (18 * 40000 + 5 * 42000) / 23 = 40435
    assert(
      woPriceTamper.status === 201 &&
      woPriceTamper.data.totalServices === 80000 &&
      woPriceTamper.data.totalParts === 55000 &&
      woPriceTamper.data.totalAmount === 135000 &&
      woPriceTamper.data.parts?.[0]?.buyPrice === undefined &&
      dbPartTamper?.buyPrice === 40435,
      'Kasir kirim price=0 diabaikan: server tetapkan harga DB tier MITRA (80k+55k), sembunyikan HPP dari Kasir, & snapshot Moving Avg buyPrice=40435 di DB',
      `status=${woPriceTamper.status}, svc=${woPriceTamper.data?.totalServices}, part=${woPriceTamper.data?.totalParts}, respBuy=${woPriceTamper.data?.parts?.[0]?.buyPrice}, dbBuy=${dbPartTamper?.buyPrice}`
    );

    // 6b. Negative qty ditolak 400
    const negQtyRes = await apiRequest(baseUrl, 'POST', '/api/bengkel/work-orders', cashA.token, {
      vehiclePlate: 'DD 3333 NG',
      parts: [{ productId: partA.id, qty: -10 }]
    });
    assert(negQtyRes.status === 400, `Input qty negatif (-10) ditolak 400 (status=${negQtyRes.status})`);

    // 6c. 100% diskon -> komisi mekanik = Rp 0 (net-of-discount)
    const pendingBeforeDisc = (await prisma.mechanicProfile.findFirst({ where: { tenantId: tenantA.tenantId, userId: mechA.user.id } })).pendingCommission;
    const payFullDisc = await apiRequest(baseUrl, 'POST', `/api/bengkel/work-orders/${woPriceTamper.data.id}/pay`, tenantA.token, {
      paymentMethod: 'CASH',
      paidAmount: 0,
      discount: 135000
    });
    const pendingAfterDisc = (await prisma.mechanicProfile.findFirst({ where: { tenantId: tenantA.tenantId, userId: mechA.user.id } })).pendingCommission;
    assert(
      payFullDisc.status === 200 && pendingAfterDisc === pendingBeforeDisc,
      'Pembayaran SPK dengan diskon 100% menghasilkan komisi mekanik Rp 0 (tidak membebani bengkel)',
      `status=${payFullDisc.status}, pending=${pendingBeforeDisc}->${pendingAfterDisc}`
    );

    // 6d. Concurrent double-pay pada woAId (totalServices=100k, totalParts=130k, total=230k)
    const payRace = await Promise.all([
      apiRequest(baseUrl, 'POST', `/api/bengkel/work-orders/${woAId}/pay`, tenantA.token, { paymentMethod: 'QRIS', paidAmount: 230000 }),
      apiRequest(baseUrl, 'POST', `/api/bengkel/work-orders/${woAId}/pay`, tenantA.token, { paymentMethod: 'QRIS', paidAmount: 230000 }),
      apiRequest(baseUrl, 'POST', `/api/bengkel/work-orders/${woAId}/pay`, tenantA.token, { paymentMethod: 'QRIS', paidAmount: 230000 })
    ]);
    const paySuccesses = payRace.filter(r => r.status === 200).length;
    const cfForWoA = await prisma.cashFlow.count({
      where: { tenantId: tenantA.tenantId, description: { contains: woASpk } }
    });
    const pendingAfterWoA = (await prisma.mechanicProfile.findFirst({ where: { tenantId: tenantA.tenantId, userId: mechA.user.id } })).pendingCommission;
    assert(
      paySuccesses === 1 && cfForWoA === 1 && pendingAfterWoA === 20000,
      '3x Concurrent POST /pay: tepat 1 sukses, tepat 1 CashFlow, komisi mekanik tepat 1x (Rp 20.000)',
      `ok=${paySuccesses}, cf=${cfForWoA}, pending=${pendingAfterWoA}`
    );

    // 6e. Concurrent & duplicate partId return-parts pada woAId (qty=2)
    const partRowWoA = woResA.data.parts[0];
    const stockBeforeReturn = (await prisma.product.findUnique({ where: { id: partA.id } })).stock;
    // Coba kirim duplicate partId qty 2 + qty 2 (total 4 > qty 2!) -> wajib ditolak 400 RETURN_QTY_EXCEEDED
    const dupReturnRes = await apiRequest(baseUrl, 'POST', `/api/bengkel/work-orders/${woAId}/return-parts`, tenantA.token, {
      reason: 'Uji duplikat partId',
      refundMethod: 'CASH',
      parts: [
        { partId: partRowWoA.id, qty: 2 },
        { partId: partRowWoA.id, qty: 2 }
      ]
    });
    assert(
      dupReturnRes.status === 400 && dupReturnRes.data?.code === 'RETURN_QTY_EXCEEDED',
      `Duplicate partId melebihi qty SPK ditolak 400 RETURN_QTY_EXCEEDED (status=${dupReturnRes.status}, code=${dupReturnRes.data?.code})`
    );

    // Concurrent 2x return qty 2 (hanya 1 boleh sukses karena total qty=2)
    const retRace = await Promise.all([
      apiRequest(baseUrl, 'POST', `/api/bengkel/work-orders/${woAId}/return-parts`, tenantA.token, {
        reason: 'Retur race 1',
        refundMethod: 'CASH',
        parts: [{ partId: partRowWoA.id, qty: 2 }]
      }),
      apiRequest(baseUrl, 'POST', `/api/bengkel/work-orders/${woAId}/return-parts`, tenantA.token, {
        reason: 'Retur race 2',
        refundMethod: 'CASH',
        parts: [{ partId: partRowWoA.id, qty: 2 }]
      })
    ]);
    const retSuccesses = retRace.filter(r => r.status === 201 || r.status === 200).length;
    const stockAfterReturn = (await prisma.product.findUnique({ where: { id: partA.id } })).stock;
    const retCashFlow = await prisma.cashFlow.findFirst({
      where: { tenantId: tenantA.tenantId, category: 'Refund Retur Penjualan', description: { contains: woASpk } }
    });
    assert(
      retSuccesses === 1 && stockAfterReturn === stockBeforeReturn + 2 && retCashFlow?.cashPocket === 'LACI_KASIR',
      'Concurrent return-parts anti-TOCTOU: tepat 1 sukses, stok kembali tepat +2, refund CASH masuk LACI_KASIR',
      `ok=${retSuccesses}, stock=${stockBeforeReturn}->${stockAfterReturn}, pocket=${retCashFlow?.cashPocket}`
    );

    // 6f. Concurrent mechanic payout + overpayment check (pendingCommission = 20000)
    const overpayRes = await apiRequest(baseUrl, 'POST', '/api/bengkel/mechanics/payout', tenantA.token, {
      mechanicProfileId: mpA.data.id,
      amount: 999999
    });
    const payoutRace = await Promise.all([
      apiRequest(baseUrl, 'POST', '/api/bengkel/mechanics/payout', tenantA.token, { mechanicProfileId: mpA.data.id, amount: 20000 }),
      apiRequest(baseUrl, 'POST', '/api/bengkel/mechanics/payout', tenantA.token, { mechanicProfileId: mpA.data.id, amount: 20000 }),
      apiRequest(baseUrl, 'POST', '/api/bengkel/mechanics/payout', tenantA.token, { mechanicProfileId: mpA.data.id, amount: 20000 })
    ]);
    const payoutOk = payoutRace.filter(r => r.status === 200 || r.status === 201).length;
    const mpAfterPayout = await prisma.mechanicProfile.findFirst({ where: { tenantId: tenantA.tenantId, userId: mechA.user.id } });
    assert(
      overpayRes.status === 400 && payoutOk === 1 && mpAfterPayout.pendingCommission === 0 && mpAfterPayout.paidCommission === 20000,
      'Mechanic payout anti-overpay & anti-TOCTOU: 1 sukses dari 3 concurrent, pending=0, paid=20000',
      `overpay=${overpayRes.status}, ok=${payoutOk}, pending=${mpAfterPayout.pendingCommission}, paid=${mpAfterPayout.paidCommission}`
    );

    // 6g. B2B Invoice state machine (anti infinite PAID -> SENT -> PAID commission loop)
    const woB2B = await apiRequest(baseUrl, 'POST', '/api/bengkel/work-orders', tenantA.token, {
      customerId: custMitraA.id,
      vehiclePlate: 'DD 4444 BB',
      priceTier: 'MITRA',
      services: [{ serviceTypeId: svcAId, qty: 1, mechanicId: mechA.user.id }]
    });
    const invCreate = await apiRequest(baseUrl, 'POST', '/api/bengkel/invoices', tenantA.token, {
      customerId: custMitraA.id,
      billingName: 'PT Fleet Mitra A',
      workOrderIds: [woB2B.data.id]
    });
    assert(invCreate.status === 201, `Invoice B2B berhasil dibuat (status=${invCreate.status})`);
    const invPaid = await apiRequest(baseUrl, 'PATCH', `/api/bengkel/invoices/${invCreate.data.id}/status`, tenantA.token, { status: 'PAID' });
    const invRevertAttempt = await apiRequest(baseUrl, 'PATCH', `/api/bengkel/invoices/${invCreate.data.id}/status`, tenantA.token, { status: 'SENT' });
    const mpAfterB2B = await prisma.mechanicProfile.findFirst({ where: { tenantId: tenantA.tenantId, userId: mechA.user.id } });
    assert(
      invPaid.status === 200 && invRevertAttempt.status === 400 && mpAfterB2B.pendingCommission === 16000,
      'Invoice B2B PAID bersifat terminal (PAID -> SENT ditolak 400) & komisi mekanik tepat 1x (20% x 80k = 16k)',
      `paid=${invPaid.status}, revert=${invRevertAttempt.status}, pending=${mpAfterB2B.pendingCommission}`
    );

    // 6h. Defecta convert-to-product anti double-convert
    const conv1 = await apiRequest(baseUrl, 'POST', `/api/bengkel/part-requests/${prResA.data.id}/convert-to-product`, tenantA.token, {
      categoryId: catA.id,
      buyPrice: 95000,
      sellPriceRetail: 135000,
      stock: 5
    });
    const conv2 = await apiRequest(baseUrl, 'POST', `/api/bengkel/part-requests/${prResA.data.id}/convert-to-product`, tenantA.token, {
      categoryId: catA.id,
      buyPrice: 95000,
      sellPriceRetail: 135000,
      stock: 5
    });
    assert(
      conv1.status === 201 && [400, 409].includes(conv2.status),
      'Defecta convert-to-product hanya boleh 1x (konversi ulang ditolak 400/409)',
      `c1=${conv1.status}, c2=${conv2.status}`
    );

    // 6i. Live Edit SPK (PATCH /:id, PATCH /:id/parts/:partId, PATCH /:id/services/:serviceId) + Cross-Tenant IDOR
    const stockBeforeLiveEdit = (await prisma.product.findUnique({ where: { id: partA.id } })).stock;
    const woEdit = await apiRequest(baseUrl, 'POST', '/api/bengkel/work-orders', tenantA.token, {
      vehiclePlate: 'DD 6666 ED',
      priceTier: 'UMUM',
      complaint: 'Keluhan awal',
      services: [{ serviceTypeId: svcAId, qty: 1 }],
      parts: [{ productId: partA.id, qty: 1 }]
    });
    const woEditId = woEdit.data.id;
    const woEditPartId = woEdit.data.parts[0].id;
    const woEditSvcId = woEdit.data.services[0].id;

    // 6i-1: Cross-tenant IDOR on all 3 new PATCH routes MUST return 404
    const [idorPatchHdr, idorPatchPart, idorPatchSvc] = await Promise.all([
      apiRequest(baseUrl, 'PATCH', `/api/bengkel/work-orders/${woEditId}`, tenantB.token, { complaint: 'Hacked' }),
      apiRequest(baseUrl, 'PATCH', `/api/bengkel/work-orders/${woEditId}/parts/${woEditPartId}`, tenantB.token, { qty: 3 }),
      apiRequest(baseUrl, 'PATCH', `/api/bengkel/work-orders/${woEditId}/services/${woEditSvcId}`, tenantB.token, { qty: 2 })
    ]);
    assert(
      idorPatchHdr.status === 404 && idorPatchPart.status === 404 && idorPatchSvc.status === 404,
      'Cross-tenant IDOR pada PATCH /:id, /:id/parts/:partId, /:id/services/:serviceId semuanya ditolak 404',
      `hdr=${idorPatchHdr.status}, part=${idorPatchPart.status}, svc=${idorPatchSvc.status}`
    );

    // 6i-2: Same-tenant header edit (tier UMUM -> MITRA reprice) + part qty 1 -> 3 (stock delta -2) + mechanic assign
    const patchHdr = await apiRequest(baseUrl, 'PATCH', `/api/bengkel/work-orders/${woEditId}`, tenantA.token, {
      complaint: 'Keluhan diedit',
      odometer: 12345,
      priceTier: 'MITRA'
    });
    const patchPart = await apiRequest(baseUrl, 'PATCH', `/api/bengkel/work-orders/${woEditId}/parts/${woEditPartId}`, tenantA.token, { qty: 3 });
    const patchSvc = await apiRequest(baseUrl, 'PATCH', `/api/bengkel/work-orders/${woEditId}/services/${woEditSvcId}`, tenantA.token, { mechanicId: mechA.user.id });
    const stockAfterLiveEdit = (await prisma.product.findUnique({ where: { id: partA.id } })).stock;
    const woEditFresh = await apiRequest(baseUrl, 'GET', `/api/bengkel/work-orders/${woEditId}`, tenantA.token);
    assert(
      patchHdr.status === 200 &&
      patchPart.status === 200 &&
      patchSvc.status === 200 &&
      stockAfterLiveEdit === stockBeforeLiveEdit - 3 &&
      woEditFresh.data?.priceTier === 'MITRA' &&
      woEditFresh.data?.totalServices === 80000 &&
      woEditFresh.data?.totalParts === 165000 &&
      woEditFresh.data?.totalAmount === 245000 &&
      woEditFresh.data?.services?.[0]?.mechanicId === mechA.user.id,
      'Live Edit SPK sinkron penuh: reprice MITRA (80k + 3x55k = 245k), stok atomik (-3), & penugasan mekanik tersimpan',
      `hdr=${patchHdr.status}, part=${patchPart.status}, svc=${patchSvc.status}, stock=${stockBeforeLiveEdit}->${stockAfterLiveEdit}, total=${woEditFresh.data?.totalAmount}`
    );

    // Cancel woEdit so remaining tests stay clean
    await apiRequest(baseUrl, 'PATCH', `/api/bengkel/work-orders/${woEditId}/status`, tenantA.token, { status: 'CANCELLED', cancelReason: 'Cleanup test 6i' });

    // ─── 7. BUSINESS INTEGRITY: PIUTANG, KAS DIGITAL & PUBLIC SPK ───────────
    console.log('\n📌 [7/8] Menguji Integritas PIUTANG (paidAmount=0), Kas Digital QRIS & Public SPK...');

    // 7a. PIUTANG dengan paidAmount=0 (dulu jatuh falsy ke totalAmount & cetak CashFlow palsu!)
    const woPiutang = await apiRequest(baseUrl, 'POST', '/api/bengkel/work-orders', tenantA.token, {
      customerId: custA.id,
      vehiclePlate: 'DD 5555 PT',
      services: [{ serviceTypeId: svcAId, qty: 1 }]
    });
    const payPiutang = await apiRequest(baseUrl, 'POST', `/api/bengkel/work-orders/${woPiutang.data.id}/pay`, tenantA.token, {
      paymentMethod: 'PIUTANG',
      paidAmount: 0,
      debtNotes: 'Tempo 7 hari'
    });
    const createdDebt = await prisma.debt.findFirst({
      where: { tenantId: tenantA.tenantId, workOrderId: woPiutang.data.id }
    });
    const fakePiutangCf = await prisma.cashFlow.count({
      where: { tenantId: tenantA.tenantId, description: { contains: woPiutang.data.spkNumber } }
    });
    assert(
      payPiutang.status === 200 &&
      createdDebt &&
      createdDebt.remaining === 100000 &&
      fakePiutangCf === 0,
      'PIUTANG paidAmount=0 membuat record Debt (workOrderId terikat, remaining=100k) & 0 CashFlow palsu',
      `status=${payPiutang.status}, debtRem=${createdDebt?.remaining}, fakeCf=${fakePiutangCf}`
    );

    // 7b. Dashboard stats membedakan kasDigital (QRIS 230k dari woA) dari kasTunai
    const dashStats = await apiRequest(baseUrl, 'GET', '/api/bengkel/reports/dashboard-stats', tenantA.token);
    assert(
      dashStats.status === 200 && dashStats.data.kasDigital >= 230000 && dashStats.data.kasTunai === 0,
      'Dashboard Bengkel menghitung pembayaran QRIS ke kasDigital (230k), BUKAN ke kasTunai (0)',
      `status=${dashStats.status}, kasDigital=${dashStats.data?.kasDigital}, kasTunai=${dashStats.data?.kasTunai}`
    );

    // 7c. Public SPK invoice: subtotal, partCode, phone masked tanpa ?t=, dan 403 saat SUSPENDED
    // Gunakan woPriceTamper (masih memiliki service 80k + part 55k = 135k & partCode OLI-A-...)
    const pubSpkNumber = woPriceTamper.data.spkNumber;
    const pubSpk = await apiRequest(baseUrl, 'GET', `/api/public/invoice/spk/${pubSpkNumber}?tenant=${tenantA.slug}`, null);
    assert(
      pubSpk.status === 200 &&
      pubSpk.data?.data?.subtotal === 135000 &&
      pubSpk.data?.data?.parts?.[0]?.partCode === `OLI-A-${suffix}` &&
      String(pubSpk.data?.data?.customerPhone || '').includes('****'),
      'Public SPK mengembalikan subtotal & partCode akurat serta menyamarkan nomor HP pelanggan tanpa token',
      `status=${pubSpk.status}, sub=${pubSpk.data?.data?.subtotal}, code=${pubSpk.data?.data?.parts?.[0]?.partCode}, phone=${pubSpk.data?.data?.customerPhone}`
    );

    await prisma.tenant.update({ where: { id: tenantA.tenantId }, data: { status: 'SUSPENDED' } });
    const pubSpkSuspended = await apiRequest(baseUrl, 'GET', `/api/public/invoice/spk/${pubSpkNumber}?tenant=${tenantA.slug}`, null);
    await prisma.tenant.update({ where: { id: tenantA.tenantId }, data: { status: 'ACTIVE' } });
    assert(
      pubSpkSuspended.status === 403,
      `Public SPK menolak tenant SUSPENDED dengan 403 (status=${pubSpkSuspended.status})`
    );

    // 7d. Dashboard-stats menghitung totalPiutangAktif termasuk walk-in Debt (dari woPiutang 100k)
    assert(
      dashStats.status === 200 && Number(dashStats.data?.totalPiutangAktif || 0) >= 100000,
      'Dashboard Bengkel menghitung walk-in Debt (100k) ke totalPiutangAktif',
      `status=${dashStats.status}, totalPiutangAktif=${dashStats.data?.totalPiutangAktif}`
    );

    // 7e. Laporan P&L (/bengkel/reports/summary): OPEX anti double-deduction & abaikan REJECTED + SHIFT_RECAP
    await prisma.cashFlow.createMany({
      data: [
        {
          tenantId: tenantA.tenantId,
          userId: tenantA.ownerId,
          type: 'Pengeluaran',
          category: 'Listrik & Air Bengkel',
          cashPocket: 'KAS_OPERASIONAL',
          status: 'APPROVED',
          amount: 50000,
          description: 'Tagihan listrik sah',
          date: new Date()
        },
        {
          tenantId: tenantA.tenantId,
          userId: tenantA.ownerId,
          type: 'Pengeluaran',
          category: 'Listrik & Air Bengkel',
          cashPocket: 'KAS_OPERASIONAL',
          status: 'REJECTED',
          amount: 999999,
          description: 'Klaim pengeluaran ditolak (harus diabaikan P&L)',
          date: new Date()
        },
        {
          tenantId: tenantA.tenantId,
          userId: tenantA.ownerId,
          type: 'Pengeluaran',
          category: 'KOMISI_MEKANIK',
          cashPocket: 'LACI_KASIR',
          status: 'APPROVED',
          amount: 30000,
          description: 'Pencairan komisi mekanik (anti double-deduction OPEX)',
          date: new Date()
        },
        {
          tenantId: tenantA.tenantId,
          userId: tenantA.ownerId,
          type: 'Pengeluaran',
          category: 'Pembayaran Hutang Supplier',
          cashPocket: 'BANK_ACCOUNT',
          status: 'APPROVED',
          amount: 120000,
          description: 'Bayar faktur distributor oli via Bank',
          date: new Date()
        },
        {
          tenantId: tenantA.tenantId,
          userId: tenantA.ownerId,
          type: 'Pengeluaran',
          category: 'Rekap Tutup Shift',
          cashPocket: 'SHIFT_RECAP',
          status: 'APPROVED',
          amount: 200000,
          description: 'Rekap internal shift (harus diabaikan P&L)',
          date: new Date()
        }
      ]
    });
    const rptSummary = await apiRequest(baseUrl, 'GET', '/api/bengkel/reports/summary?tzOffset=420', tenantA.token);
    assert(
      rptSummary.status === 200 && Number(rptSummary.data?.summary?.totalBebanOpex) === 50000,
      'Laporan P&L Bengkel menghitung totalBebanOpex=50k (hanya APPROVED OPEX murni; kecualikan REJECTED, KOMISI_MEKANIK, Hutang Supplier, SHIFT_RECAP)',
      `status=${rptSummary.status}, opex=${rptSummary.data?.summary?.totalBebanOpex}`
    );

    // 7f. Cashflow pocket=BANK_ACCOUNT & summary bankOut
    const cfBankList = await apiRequest(baseUrl, 'GET', '/api/cashflow?pocket=BANK_ACCOUNT', tenantA.token);
    const cfSummary = await apiRequest(baseUrl, 'GET', '/api/cashflow/summary', tenantA.token);
    const bankRows = Array.isArray(cfBankList.data) ? cfBankList.data : [];
    assert(
      cfBankList.status === 200 &&
      bankRows.length >= 1 &&
      bankRows.every(r => r.cashPocket === 'BANK_ACCOUNT') &&
      cfSummary.status === 200 &&
      Number(cfSummary.data?.bankOut || 0) >= 120000,
      'GET /api/cashflow?pocket=BANK_ACCOUNT mengisolasi entri BANK_ACCOUNT & summary menghitung bankOut >= 120k',
      `listStatus=${cfBankList.status}, rows=${bankRows.length}, bankOut=${cfSummary.data?.bankOut}`
    );

    // 7g. Tutup shift awal, lalu Buka shift baru bersih -> SPK Cash (100k) + SPK QRIS (100k) + Bayar Piutang Transfer (50k) -> Tutup Shift (Zero Variance & Anti Double-Count)
    await apiRequest(baseUrl, 'POST', '/api/shifts/close', tenantA.token, {
      saldoFisikLaci: 100000
    });
    const openShiftRes = await apiRequest(baseUrl, 'POST', '/api/shifts/open', tenantA.token, {
      saldoAwal: 100000
    });
    const woShiftCash = await apiRequest(baseUrl, 'POST', '/api/bengkel/work-orders', tenantA.token, {
      vehiclePlate: 'DD 8181 CS',
      services: [{ serviceTypeId: svcAId, qty: 1 }]
    });
    await apiRequest(baseUrl, 'POST', `/api/bengkel/work-orders/${woShiftCash.data.id}/pay`, tenantA.token, {
      paymentMethod: 'CASH',
      paidAmount: 100000
    });
    const woShiftQris = await apiRequest(baseUrl, 'POST', '/api/bengkel/work-orders', tenantA.token, {
      vehiclePlate: 'DD 8282 QR',
      services: [{ serviceTypeId: svcAId, qty: 1 }]
    });
    await apiRequest(baseUrl, 'POST', `/api/bengkel/work-orders/${woShiftQris.data.id}/pay`, tenantA.token, {
      paymentMethod: 'QRIS',
      paidAmount: 100000
    });
    const payDebtNonCash = await apiRequest(baseUrl, 'POST', `/api/debts/${createdDebt.id}/payments`, tenantA.token, {
      amountPaid: 50000,
      paymentMethod: 'Transfer'
    });
    const closeShiftRes = await apiRequest(baseUrl, 'POST', '/api/shifts/close', tenantA.token, {
      saldoFisikLaci: 200000
    });
    assert(
      (openShiftRes.status === 200 || openShiftRes.status === 201) &&
      (payDebtNonCash.status === 200 || payDebtNonCash.status === 201) &&
      closeShiftRes.status === 200 &&
      Number(closeShiftRes.data?.verticalCashSales) === 100000 &&
      Number(closeShiftRes.data?.verticalNonCashSales) === 100000 &&
      Number(closeShiftRes.data?.cashSales) === 100000 &&
      Number(closeShiftRes.data?.nonCashSales) === 100000 &&
      Number(closeShiftRes.data?.saldoSistem) === 200000 &&
      Number(closeShiftRes.data?.saldoElektronik) === 150000 &&
      Number(closeShiftRes.data?.selisih) === 0,
      'POST /api/shifts/close menghitung SPK Cash/QRIS akurat & bebas double-count pelunasan piutang non-tunai (saldoSistem=200k, saldoElektronik=150k, selisih=0)',
      `open=${openShiftRes.status}, debtPay=${payDebtNonCash.status}, close=${closeShiftRes.status}, vCash=${closeShiftRes.data?.verticalCashSales}, vNonCash=${closeShiftRes.data?.verticalNonCashSales}, sis=${closeShiftRes.data?.saldoSistem}, elec=${closeShiftRes.data?.saldoElektronik}, sel=${closeShiftRes.data?.selisih}`
    );

    // ─── 8. ZERO-500 REGRESSIONS (TEMPLATE, MIGRATE, DELETE-ACCOUNT) ────────
    console.log('\n📌 [8/8] Menguji Zero-500 Regressions (apply-template, migrate-vertical, delete-account)...');

    // 8a. Apply template BENGKEL_MOTOR_UMUM pada Bengkel B (idempoten atas hasil seedBengkelDefaults)
    const tplRes = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/apply-template', tenantB.token, {
      templateId: 'BENGKEL_MOTOR_UMUM',
      wipeExistingFirst: false
    });
    const totalServicesTenantB = await prisma.serviceType.count({ where: { tenantId: tenantB.tenantId } });
    assert(
      tplRes.status === 200 && totalServicesTenantB >= 5,
      'POST /tenant-reset/apply-template (BENGKEL_MOTOR_UMUM) sukses 200 & melengkapi >=5 ServiceType idempoten tanpa crash 500',
      `status=${tplRes.status}, totalServicesDB=${totalServicesTenantB}, stats=${JSON.stringify(tplRes.data?.stats)}`
    );

    // 8b. Migrate vertical Cafe C -> BENGKEL: PIN-only wajib ditolak 401, password valid wajib sukses 200
    await prisma.user.update({ where: { id: tenantCafe.ownerId }, data: { pin: '123456' } });
    const migPinDeny = await apiRequest(baseUrl, 'POST', '/api/settings/migrate-vertical', tenantCafe.token, {
      targetBusinessType: 'BENGKEL',
      password: '123456',
      migrationStrategy: 'CLEAN_PIVOT'
    });
    const migPassOk = await apiRequest(baseUrl, 'POST', '/api/settings/migrate-vertical', tenantCafe.token, {
      targetBusinessType: 'BENGKEL',
      password: OWNER_PASS,
      migrationStrategy: 'CLEAN_PIVOT'
    });
    assert(
      migPinDeny.status === 401 && migPassOk.status === 200 && migPassOk.data?.newServicesCount >= 5,
      'POST /settings/migrate-vertical menolak PIN-only (401) & sukses migrasi ke BENGKEL (200) tanpa crash 500',
      `pin=${migPinDeny.status}, pass=${migPassOk.status}, svc=${migPassOk.data?.newServicesCount}`
    );

    // 8c. Delete Account pada Bengkel A (punya WorkOrder, SupplierInvoice Restrict, Vehicle, MechanicProfile, Debt)
    const delAccRes = await apiRequest(baseUrl, 'POST', '/api/tenant-reset/delete-account', tenantA.token, {
      confirmation: 'HAPUS-AKUN-PERMANEN',
      password: OWNER_PASS
    });
    const remainingBengkelA = await Promise.all([
      prisma.workOrder.count({ where: { tenantId: tenantA.tenantId } }),
      prisma.supplierInvoice.count({ where: { tenantId: tenantA.tenantId } }),
      prisma.vehicle.count({ where: { tenantId: tenantA.tenantId } }),
      prisma.mechanicProfile.count({ where: { tenantId: tenantA.tenantId } }),
      prisma.serviceType.count({ where: { tenantId: tenantA.tenantId } })
    ]);
    assert(
      delAccRes.status === 200 && remainingBengkelA.every(c => c === 0),
      'POST /tenant-reset/delete-account pada Bengkel penuh transaksi sukses 200 tanpa P2003 & hapus 100% data',
      `status=${delAccRes.status}, remaining=${JSON.stringify(remainingBengkelA)}`
    );

    // ─── 9. TAHAP B4: ONBOARDING MANDIRI BENGKEL, PAJAK 0%, & KUOTA SKU SADAR-VERTIKAL ───
    console.log('\n📌 [9/9] Menguji Tahap B4: Onboarding Mandiri Bengkel (seedBengkelDefaults, Pajak 0%), Kuota SKU & CRM Starter...');

    const onboardPhone = `0812${String(Date.now()).slice(-8)}`;
    const otpReq = await apiRequest(baseUrl, 'POST', '/api/auth/request-otp', null, {
      target: onboardPhone,
      channel: 'WHATSAPP'
    });
    const otpCode = otpReq.data?.otpPreview || otpReq.data?.devOtpPreview;
    const otpVer = await apiRequest(baseUrl, 'POST', '/api/auth/verify-otp', null, {
      target: onboardPhone,
      otp: otpCode
    });
    const regSlug = `bklreg${suffix.slice(-5)}`;
    const regRes = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: `Bengkel Onboard ${suffix.slice(-4)}`,
      slug: regSlug,
      planCode: 'STARTER',
      businessType: 'BENGKEL',
      phone: onboardPhone,
      ownerName: 'Owner Bengkel Baru',
      ownerPassword: OWNER_PASS,
      verificationToken: otpVer.data?.verificationToken
    });
    const regTenantId = regRes.data?.user?.tenantId;
    if (regTenantId) createdTenantIds.push(regTenantId);

    const [regSettings, regServices, regProducts, regMechanics] = regTenantId
      ? await Promise.all([
          prisma.settings.findFirst({ where: { tenantId: regTenantId } }),
          prisma.serviceType.findMany({ where: { tenantId: regTenantId } }),
          prisma.product.findMany({ where: { tenantId: regTenantId } }),
          prisma.mechanicProfile.findMany({ where: { tenantId: regTenantId } })
        ])
      : [null, [], [], []];

    const hasServiceLeakedIntoProduct = regProducts.some(p => /^jasa\s/i.test(String(p.name || '')));
    assert(
      regRes.status === 201 &&
      regSettings &&
      regSettings.taxRate === 0 &&
      regSettings.serviceCharge === 0 &&
      regSettings.ingredientTrackingEnabled === false &&
      regServices.length >= 5 &&
      regMechanics.length >= 1 &&
      regProducts.length >= 4 &&
      !hasServiceLeakedIntoProduct,
      'Onboarding mandiri BENGKEL memakai seedBengkelDefaults(): pajak 0%/0%, >=5 ServiceType nyata, >=1 MechanicProfile, 0 jasa di tabel Product',
      `status=${regRes.status}, tax=${regSettings?.taxRate}, svcChg=${regSettings?.serviceCharge}, services=${regServices.length}, mechs=${regMechanics.length}, parts=${regProducts.length}, leaked=${hasServiceLeakedIntoProduct}`
    );

    // 9b. Kuota SKU Sadar-Vertikal: Bengkel STARTER=500, GROWTH=2000, BUSINESS=Unlimited (>=999999), sementara CAFE STARTER tetap 50
    const [planStarter, planGrowth, planBusiness] = await Promise.all([
      prisma.plan.findUnique({ where: { code: 'STARTER' } }),
      prisma.plan.findUnique({ where: { code: 'GROWTH' } }),
      prisma.plan.findUnique({ where: { code: 'BUSINESS' } })
    ]);

    const quotaStarterBkl = await quotaService.getUsageAndLimits(regTenantId);
    await prisma.tenant.update({ where: { id: regTenantId }, data: { planId: planGrowth.id } });
    const quotaGrowthBkl = await quotaService.getUsageAndLimits(regTenantId);
    await prisma.tenant.update({ where: { id: regTenantId }, data: { planId: planBusiness.id } });
    const quotaBusinessBkl = await quotaService.getUsageAndLimits(regTenantId);

    // Kembalikan ke STARTER dengan status ACTIVE (bukan hanya TRIAL) untuk uji CRM Starter Bengkel
    await prisma.tenant.update({ where: { id: regTenantId }, data: { planId: planStarter.id, status: 'ACTIVE' } });
    featureService.clearCache(regTenantId);

    // Bandingkan dengan Cafe pada STARTER (harus tetap 50)
    await prisma.tenant.update({ where: { id: tenantCafe.tenantId }, data: { businessType: 'CAFE', planId: planStarter.id } });
    const quotaStarterCafe = await quotaService.getUsageAndLimits(tenantCafe.tenantId);

    assert(
      quotaStarterBkl.quotas.products.max === 500 &&
      quotaGrowthBkl.quotas.products.max === 2000 &&
      quotaBusinessBkl.quotas.products.max >= 999999 &&
      quotaStarterCafe.quotas.products.max === 50,
      'Kuota SKU sadar-vertikal akurat: Bengkel Starter=500, Growth=2.000, Business=Unlimited; Cafe Starter tetap 50',
      `bklS=${quotaStarterBkl.quotas.products.max}, bklG=${quotaGrowthBkl.quotas.products.max}, bklB=${quotaBusinessBkl.quotas.products.max}, cafeS=${quotaStarterCafe.quotas.products.max}`
    );

    // 9c. CRM & Voucher (crm.loyalty) aktif di paket STARTER ACTIVE khusus Bengkel
    const regToken = regRes.data?.token;
    const [starterCustRes, starterVoucherRes, starterPlanRes] = await Promise.all([
      apiRequest(baseUrl, 'GET', '/api/customers', regToken),
      apiRequest(baseUrl, 'GET', '/api/vouchers', regToken),
      apiRequest(baseUrl, 'GET', '/api/features/tenant-plan', regToken)
    ]);
    assert(
      starterCustRes.status === 200 &&
      starterVoucherRes.status === 200 &&
      Number(starterPlanRes.data?.limits?.maxProducts) === 500,
      'Paket STARTER ACTIVE Bengkel membuka CRM (/customers 200, /vouchers 200) & /features/tenant-plan mengembalikan maxProducts=500',
      `cust=${starterCustRes.status}, voucher=${starterVoucherRes.status}, tenantPlanMax=${starterPlanRes.data?.limits?.maxProducts}`
    );

    // ─── 10. WHATSAPP GATEWAY BENGKEL: RBAC, QUOTA RESET, 5 TEMPLATE, SIGNED LINK, B2B WA ───
    console.log('\n📌 [10/10] Menguji WhatsApp Gateway Bengkel (RBAC, Auto-Reset Kuota, 5 Template, Signed URL & B2B Invoice WA)...');

    // 10a. Paket STARTER ditolak 403 di /api/whatsapp/status; setelah upgrade GROWTH, MEKANIK tetap ditolak 403 di mutasi WA
    const waStarterDeny = await apiRequest(baseUrl, 'GET', '/api/whatsapp/status', regToken);
    await prisma.tenant.update({ where: { id: regTenantId }, data: { planId: planGrowth.id, status: 'ACTIVE' } });
    featureService.clearCache(regTenantId);

    const regMek = await createStaffWithToken(regTenantId, 'MEKANIK', `mek_wa_${suffix}`, 'Mekanik WA Test');
    const [mekWaDisc, mekWaSet, mekWaTpl, mekWaTest] = await Promise.all([
      apiRequest(baseUrl, 'POST', '/api/whatsapp/disconnect', regMek.token),
      apiRequest(baseUrl, 'PUT', '/api/whatsapp/settings', regMek.token, { autoSendReminder: false }),
      apiRequest(baseUrl, 'PUT', '/api/whatsapp/templates/SPK_DONE', regMek.token, { templateBody: 'Hacked' }),
      apiRequest(baseUrl, 'POST', '/api/whatsapp/test-send', regMek.token, { recipientPhone: '081234567890', message: 'Spam' })
    ]);
    const ownerWaTpls = await apiRequest(baseUrl, 'GET', '/api/whatsapp/templates', regToken);
    const tplKeys = (ownerWaTpls.data?.data || []).map(t => t.triggerKey);
    const hasAll5BengkelTpls = ['SPK_CREATED', 'SPK_DONE', 'SPK_PAID', 'OIL_REMINDER', 'B2B_INVOICE'].every(k => tplKeys.includes(k));
    assert(
      waStarterDeny.status === 403 &&
      mekWaDisc.status === 403 &&
      mekWaSet.status === 403 &&
      mekWaTpl.status === 403 &&
      mekWaTest.status === 403 &&
      ownerWaTpls.status === 200 &&
      hasAll5BengkelTpls,
      'WA Gateway RBAC & Gating ketat: STARTER ditolak 403, MEKANIK ditolak 403 di mutasi WA, OWNER GROWTH otomatis mendapat 5 template Bengkel',
      `starter=${waStarterDeny.status}, mek=${mekWaDisc.status}/${mekWaSet.status}/${mekWaTpl.status}/${mekWaTest.status}, keys=${tplKeys.join(',')}`
    );

    // 10b. Auto-reset kuota bulanan (usedThisMonth=1000 pada bulan lalu otomatis reset ke 0 saat getTenantStatus)
    const pastMonthDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    await prisma.tenantWhatsAppConfig.upsert({
      where: { tenantId: regTenantId },
      update: { usedThisMonth: 1000, monthlyQuota: 1000, lastResetQuotaAt: pastMonthDate },
      create: { tenantId: regTenantId, usedThisMonth: 1000, monthlyQuota: 1000, lastResetQuotaAt: pastMonthDate, isAddonActive: true }
    });
    const waStatusReset = await apiRequest(baseUrl, 'GET', '/api/whatsapp/status', regToken);
    assert(
      waStatusReset.status === 200 && Number(waStatusReset.data?.data?.usedThisMonth) === 0,
      'Kuota bulanan WA otomatis reset (1000 -> 0) saat pergantian bulan WIB',
      `status=${waStatusReset.status}, used=${waStatusReset.data?.data?.usedThisMonth}`
    );

    // 10c. Custom template OIL_REMINDER dipakai oleh /send-oil-reminder (tanpa fallback Fonnte global) + signed public SPK URL ?t=
    const customOilUpdate = await apiRequest(baseUrl, 'PUT', '/api/whatsapp/templates/OIL_REMINDER', regToken, {
      templateBody: 'PROMO_OLI_BENGKEL_TEST: Halo {customerName}, unit {vehiclePlate} ({vehicleModel}) waktunya ganti oli di {storeName}!'
    });
    const regCust = await prisma.customer.create({
      data: { tenantId: regTenantId, name: 'Pak Ridwan WA', phone: '081277778888', priceTier: 'UMUM' }
    });
    const regVeh = await prisma.vehicle.create({
      data: { tenantId: regTenantId, customerId: regCust.id, plateNumber: 'DD 9999 WA', brand: 'Yamaha', model: 'NMAX 155', vehicleType: 'MOTOR' }
    });
    const regWoRes = await apiRequest(baseUrl, 'POST', '/api/bengkel/work-orders', regToken, {
      customerId: regCust.id,
      vehicleId: regVeh.id,
      vehiclePlate: 'DD 9999 WA',
      services: [{ serviceTypeId: regServices[0].id, qty: 1 }]
    });
    const oilSendRes = await apiRequest(baseUrl, 'POST', '/api/bengkel/vehicles/send-oil-reminder', regToken, {
      vehiclePlate: 'DD 9999 WA',
      intervalMonths: 2
    });
    const signedUrl = whatsAppTriggerService.buildSignedInvoiceUrl(
      { id: regTenantId, slug: regSlug },
      'spk',
      regWoRes.data.spkNumber
    );
    const tokenParam = new URL(signedUrl).searchParams.get('t');
    const pubSignedSpk = await apiRequest(
      baseUrl,
      'GET',
      `/api/public/invoice/spk/${regWoRes.data.spkNumber}?t=${encodeURIComponent(tokenParam)}`,
      null
    );
    assert(
      customOilUpdate.status === 200 &&
      oilSendRes.status === 200 &&
      oilSendRes.data?.gatewaySent === false &&
      String(oilSendRes.data?.message || '').includes('PROMO_OLI_BENGKEL_TEST') &&
      pubSignedSpk.status === 200 &&
      pubSignedSpk.data?.data?.customerPhone === '081277778888',
      'OIL_REMINDER memakai template kustom tenant (0 fallback Fonnte) & signed {invoiceUrl}?t= valid membuka nota SPK penuh',
      `tpl=${customOilUpdate.status}, oil=${oilSendRes.status}, gw=${oilSendRes.data?.gatewaySent}, pub=${pubSignedSpk.status}, phone=${pubSignedSpk.data?.data?.customerPhone}`
    );

    // 10d. POST /api/bengkel/invoices/:id/send-wa (B2B Invoice WA + IDOR 404 + auto DRAFT->SENT + VOID ditolak 400)
    await apiRequest(baseUrl, 'PATCH', `/api/bengkel/work-orders/${regWoRes.data.id}/status`, regToken, { status: 'DONE' });
    const regInvRes = await apiRequest(baseUrl, 'POST', '/api/bengkel/invoices', regToken, {
      customerId: regCust.id,
      billingName: 'PT Armada WA Sejahtera',
      workOrderIds: [regWoRes.data.id]
    });
    const regInvId = regInvRes.data?.id;
    const idorInvWa = await apiRequest(baseUrl, 'POST', `/api/bengkel/invoices/${regInvId}/send-wa`, tenantB.token, { phone: '081200001111' });
    const okInvWa = await apiRequest(baseUrl, 'POST', `/api/bengkel/invoices/${regInvId}/send-wa`, regToken, {});
    const invAfterWa = await prisma.workOrderInvoice.findUnique({ where: { id: regInvId } });
    await apiRequest(baseUrl, 'PATCH', `/api/bengkel/invoices/${regInvId}/status`, regToken, { status: 'VOID' });
    const voidInvWa = await apiRequest(baseUrl, 'POST', `/api/bengkel/invoices/${regInvId}/send-wa`, regToken, {});
    assert(
      regInvRes.status === 201 &&
      idorInvWa.status === 404 &&
      okInvWa.status === 200 &&
      String(okInvWa.data?.waLink || '').startsWith('https://wa.me/6281277778888?text=') &&
      String(okInvWa.data?.message || '').includes(regInvRes.data?.invoiceNumber) &&
      invAfterWa?.status === 'SENT' &&
      voidInvWa.status === 400,
      'POST /invoices/:id/send-wa memblokir IDOR (404) & VOID (400), merender template B2B_INVOICE + waLink, & menaikkan DRAFT -> SENT',
      `inv=${regInvRes.status}, idor=${idorInvWa.status}, ok=${okInvWa.status}, nextStatus=${invAfterWa?.status}, void=${voidInvWa.status}`
    );
  } catch (err) {
    failed++;
    console.error('  ❌ FATAL TEST ERROR:', err);
  } finally {
    console.log('\n🧹 Membersihkan tenant uji coba Bengkel...');
    for (const tid of createdTenantIds) {
      await cleanupTenant(tid);
    }
    server.close();
  }

  console.log('\n==========================================================================');
  console.log(`📊 HASIL BENGKEL SAAS SUITE: ${passed} PASSED, ${failed} FAILED`);
  console.log('==========================================================================\n');

  process.exit(failed > 0 ? 1 : 0);
}

runTests();
