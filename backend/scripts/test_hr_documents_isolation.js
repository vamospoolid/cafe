/**
 * ============================================================================
 * HR ONBOARDING PACK (KONTRAK KERJA & SOP) — SECURITY, RLS & E-SIGN TEST SUITE
 * ============================================================================
 * Menguji:
 * 1. Auto-seeding template per vertikal (BENGKEL 3 template vs CAFE)
 * 2. Auto-snapshot komisi mekanik (MechanicProfile) & penomoran surat HR/PKWT
 * 3. RBAC ketat (MEKANIK ditolak 403 mutasi, tetapi bisa akses /documents/my)
 * 4. Anti-IDOR lintas tenant + PostgreSQL runtime FORCE RLS (withTenantRLS)
 * 5. Alur E-Sign publik (/public/sign/:token): 400 SOP belum lengkap, 200 SIGNED,
 *    409 double-sign, 404 token palsu, 410 dicabut, 403 tenant SUSPENDED
 * 6. Zero-P2003 delete-account pada tenant dengan kontrak & template HR
 */

require('dotenv').config();
require('ts-node').register({ transpileOnly: true });

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const prisma = require('../src/db').default;
const { withTenantRLS } = require('../src/utils/prismaTenant');
const { TenantContext } = require('../src/utils/tenantContext');
const hrDocumentsRouter = require('../src/routes/hrDocuments').default;
const tenantResetRouter = require('../src/routes/tenantReset').default;

function runAsPlatformAdmin(fn) {
  return TenantContext.run({ tenantId: null, isPlatformAdmin: true, isAuthenticated: true }, fn);
}

const JWT_SECRET = process.env.JWT_SECRET || 'fallback-secret-for-dev-only';
const TINY_VALID_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    console.log(`  ✅ PASS: ${msg}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${msg}`);
    failed++;
  }
}

function makeToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '1h' });
}

function reqJson(port, method, path, token, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (data) headers['Content-Length'] = Buffer.byteLength(data);

    const req = http.request({ hostname: '127.0.0.1', port, path, method, headers }, res => {
      let raw = '';
      res.on('data', chunk => (raw += chunk));
      res.on('end', () => {
        let json = {};
        try {
          json = raw ? JSON.parse(raw) : {};
        } catch {
          json = { raw };
        }
        resolve({ status: res.statusCode, body: json });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

(async () => {
  console.log('\n==========================================================================');
  console.log('📝  HR ONBOARDING PACK (KONTRAK KERJA & SOP) SECURITY & E-SIGN TEST SUITE');
  console.log('==========================================================================\n');

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/hr-documents', hrDocumentsRouter);
  app.use('/api/tenant-reset', tenantResetRouter);

  const server = app.listen(0);
  const port = server.address().port;

  const stamp = Date.now();
  const createdTenantIds = [];

  try {
    const pwHash = await bcrypt.hash('Password123!', 10);

    // ─── SETUP TENANT A (BENGKEL), TENANT B (BENGKEL), TENANT C (CAFE) ────
    const setup = await runAsPlatformAdmin(async () => {
      const tenantA = await prisma.tenant.create({
        data: {
          name: `Bengkel HR A ${stamp}`,
          slug: `bengkel-hr-a-${stamp}`,
          businessType: 'BENGKEL',
          status: 'ACTIVE'
        }
      });
      createdTenantIds.push(tenantA.id);

      const tenantB = await prisma.tenant.create({
        data: {
          name: `Bengkel HR B ${stamp}`,
          slug: `bengkel-hr-b-${stamp}`,
          businessType: 'BENGKEL',
          status: 'ACTIVE'
        }
      });
      createdTenantIds.push(tenantB.id);

      const tenantC = await prisma.tenant.create({
        data: {
          name: `Cafe HR C ${stamp}`,
          slug: `cafe-hr-c-${stamp}`,
          businessType: 'CAFE',
          status: 'ACTIVE'
        }
      });
      createdTenantIds.push(tenantC.id);

      await prisma.settings.create({
        data: {
          tenantId: tenantA.id,
          storeName: 'Bengkel Maju Jaya',
          address: 'Jl. Poros Otomotif No. 88',
          phone: '081122334455'
        }
      });

      const ownerA = await prisma.user.create({
        data: {
          tenantId: tenantA.id,
          name: 'Bos Bengkel A',
          username: `owner_hra_${stamp}`,
          passwordHash: pwHash,
          role: 'OWNER',
          permissions: JSON.stringify({ canManageStaff: true })
        }
      });

      const mekanikA = await prisma.user.create({
        data: {
          tenantId: tenantA.id,
          name: 'Budi Mekanik',
          username: `mek_hra_${stamp}`,
          passwordHash: pwHash,
          role: 'MEKANIK',
          employmentType: 'FULL_TIME',
          permissions: JSON.stringify({})
        }
      });

      await prisma.mechanicProfile.create({
        data: {
          tenantId: tenantA.id,
          userId: mekanikA.id,
          commissionType: 'PERCENT',
          commissionRate: 0.2
        }
      });

      const ownerB = await prisma.user.create({
        data: {
          tenantId: tenantB.id,
          name: 'Bos Bengkel B',
          username: `owner_hrb_${stamp}`,
          passwordHash: pwHash,
          role: 'OWNER',
          permissions: JSON.stringify({ canManageStaff: true })
        }
      });

      const ownerC = await prisma.user.create({
        data: {
          tenantId: tenantC.id,
          name: 'Bos Cafe C',
          username: `owner_hrc_${stamp}`,
          passwordHash: pwHash,
          role: 'OWNER',
          permissions: JSON.stringify({ canManageStaff: true })
        }
      });

      return { tenantA, tenantB, tenantC, ownerA, mekanikA, ownerB, ownerC };
    });

    const tokenOwnerA = makeToken({
      id: setup.ownerA.id,
      name: setup.ownerA.name,
      username: setup.ownerA.username,
      role: 'OWNER',
      tenantId: setup.tenantA.id,
      permissions: ['employees.view', 'employees.manage']
    });
    const tokenMekanikA = makeToken({
      id: setup.mekanikA.id,
      name: setup.mekanikA.name,
      username: setup.mekanikA.username,
      role: 'MEKANIK',
      tenantId: setup.tenantA.id,
      permissions: []
    });
    const tokenOwnerB = makeToken({
      id: setup.ownerB.id,
      name: setup.ownerB.name,
      username: setup.ownerB.username,
      role: 'OWNER',
      tenantId: setup.tenantB.id,
      permissions: ['employees.view', 'employees.manage']
    });
    const tokenOwnerC = makeToken({
      id: setup.ownerC.id,
      name: setup.ownerC.name,
      username: setup.ownerC.username,
      role: 'OWNER',
      tenantId: setup.tenantC.id,
      permissions: ['employees.view', 'employees.manage']
    });

    // ─── 1. AUTO-SEED TEMPLATE PER VERTIKAL ───────────────────────────────
    console.log('📌 [1/6] Menguji Auto-Seeding Template Kontrak & SOP per Vertikal...');
    const tplResA = await reqJson(port, 'GET', '/api/hr-documents/templates', tokenOwnerA);
    const tplResC = await reqJson(port, 'GET', '/api/hr-documents/templates', tokenOwnerC);
    assert(
      tplResA.status === 200 &&
        Array.isArray(tplResA.body) &&
        tplResA.body.length >= 3 &&
        tplResA.body.some(t => t.roleCode === 'MEKANIK') &&
        tplResC.status === 200 &&
        tplResC.body.some(t => t.vertical === 'CAFE'),
      `Auto-seeding vertikal akurat: Bengkel mendapat ${tplResA.body.length} template (termasuk MEKANIK), Cafe mendapat template CAFE`
    );

    const mekTpl = tplResA.body.find(t => t.roleCode === 'MEKANIK');

    // ─── 2. PENERBITAN KONTRAK & AUTO-SNAPSHOT KOMISI MEKANIK ─────────────
    console.log('📌 [2/6] Menguji Penerbitan Kontrak Kerja & Auto-Snapshot Komisi Mekanik...');
    const issueRes = await reqJson(port, 'POST', '/api/hr-documents/documents', tokenOwnerA, {
      userId: setup.mekanikA.id,
      templateId: mekTpl.id,
      contractKind: 'PKWT',
      employeeNik: '7371012345670001',
      employeePhone: '081299998888',
      employeeAddress: 'Jl. Mekanik Sejahtera No. 12',
      startDate: '2026-12-01',
      endDate: '2027-06-01',
      baseSalary: 2500000,
      mealAllowance: 500000
    });
    assert(
      issueRes.status === 201 &&
        issueRes.body.docNumber.startsWith('HR/PKWT/') &&
        issueRes.body.commissionSnapshot.includes('20%') &&
        issueRes.body.renderedContractBody.includes('Bengkel Maju Jaya') &&
        issueRes.body.renderedContractBody.includes('Budi Mekanik') &&
        Array.isArray(issueRes.body.sopChecklist) &&
        issueRes.body.sopChecklist.length >= 4,
      `Kontrak ${issueRes.body.docNumber} terbit dgn auto-snapshot komisi 20%, kop Bengkel Maju Jaya, & ${issueRes.body.sopChecklist?.length} poin SOP`
    );

    const docId = issueRes.body.id;

    // ─── 3. RBAC ENFORCEMENT ──────────────────────────────────────────────
    console.log('📌 [3/6] Menguji RBAC Ketat (MEKANIK vs OWNER)...');
    const mekCreateTpl = await reqJson(port, 'POST', '/api/hr-documents/templates', tokenMekanikA, {
      name: 'Hack',
      contractBody: 'Hack'
    });
    const mekIssue = await reqJson(port, 'POST', '/api/hr-documents/documents', tokenMekanikA, {
      userId: setup.mekanikA.id
    });
    const mekRevoke = await reqJson(port, 'PATCH', `/api/hr-documents/documents/${docId}/revoke`, tokenMekanikA, {});
    const mekMyDocs = await reqJson(port, 'GET', '/api/hr-documents/documents/my', tokenMekanikA);
    assert(
      mekCreateTpl.status === 403 &&
        mekIssue.status === 403 &&
        mekRevoke.status === 403 &&
        mekMyDocs.status === 200 &&
        mekMyDocs.body.length === 1 &&
        mekMyDocs.body[0].id === docId,
      'MEKANIK ditolak 403 di mutasi template/terbit/cabut, namun dapat membaca dokumen miliknya di /documents/my'
    );

    // ─── 4. CROSS-TENANT IDOR & RUNTIME POSTGRESQL FORCE RLS ──────────────
    console.log('📌 [4/6] Menguji Anti-IDOR Lintas Tenant & PostgreSQL Runtime FORCE RLS...');
    const idorIssue = await reqJson(port, 'POST', '/api/hr-documents/documents', tokenOwnerB, {
      userId: setup.mekanikA.id
    });
    const idorRead = await reqJson(port, 'GET', `/api/hr-documents/documents/${docId}`, tokenOwnerB);
    const idorSendWa = await reqJson(port, 'POST', `/api/hr-documents/documents/${docId}/send-wa`, tokenOwnerB, {});
    const idorRevoke = await reqJson(port, 'PATCH', `/api/hr-documents/documents/${docId}/revoke`, tokenOwnerB, {});

    const rlsVisibleToB = await withTenantRLS(setup.tenantB.id, async tx => {
      const tpls = await tx.employeeDocumentTemplate.findMany({ where: { tenantId: setup.tenantA.id } });
      const docs = await tx.employeeDocument.findMany({ where: { tenantId: setup.tenantA.id } });
      return { tpls: tpls.length, docs: docs.length };
    });

    assert(
      idorIssue.status === 404 &&
        idorRead.status === 404 &&
        idorSendWa.status === 404 &&
        idorRevoke.status === 404 &&
        rlsVisibleToB.tpls === 0 &&
        rlsVisibleToB.docs === 0,
      'Seluruh percobaan IDOR Tenant B ditolak 404 & runtime withTenantRLS(Tenant B) melihat 0 baris milik Tenant A'
    );

    // ─── 5. E-SIGN FLOW (WA LINK -> SOP VALIDATION -> SIGNED -> ANTI DOUBLE) ─
    console.log('📌 [5/6] Menguji Alur WA E-Sign Digital & Validasi SOP Wajib...');
    const sendWaRes = await reqJson(port, 'POST', `/api/hr-documents/documents/${docId}/send-wa`, tokenOwnerA, {});
    const signUrl = sendWaRes.body.signUrl || '';
    const rawToken = signUrl.split('/hr-sign/')[1] || '';

    assert(
      sendWaRes.status === 200 &&
        sendWaRes.body.status === 'SENT' &&
        rawToken.length >= 32 &&
        String(sendWaRes.body.waLink || '').startsWith('https://wa.me/6281299998888'),
      'POST /send-wa menaikkan DRAFT -> SENT, menerbitkan token E-Sign 64-hex & fallback wa.me valid'
    );

    const pubGet = await reqJson(port, 'GET', `/api/hr-documents/public/sign/${rawToken}`, null);
    assert(
      pubGet.status === 200 &&
        pubGet.body.employeeNikMasked === '7371********0001' &&
        pubGet.body.store.storeName === 'Bengkel Maju Jaya',
      'GET /public/sign/:token menyamarkan NIK tengah (7371********0001) & menampilkan kop Bengkel Maju Jaya'
    );

    const incompleteSign = await reqJson(port, 'POST', `/api/hr-documents/public/sign/${rawToken}`, null, {
      signatureDataUrl: TINY_VALID_PNG,
      acceptedSopIds: [pubGet.body.sopChecklist[0].id],
      signerNameConfirmed: 'Budi Mekanik'
    });

    const allSopIds = pubGet.body.sopChecklist.map(i => i.id);
    const validSign = await reqJson(port, 'POST', `/api/hr-documents/public/sign/${rawToken}`, null, {
      signatureDataUrl: TINY_VALID_PNG,
      acceptedSopIds: allSopIds,
      signerNameConfirmed: 'Budi Mekanik'
    });

    const doubleSign = await reqJson(port, 'POST', `/api/hr-documents/public/sign/${rawToken}`, null, {
      signatureDataUrl: TINY_VALID_PNG,
      acceptedSopIds: allSopIds,
      signerNameConfirmed: 'Budi Mekanik'
    });

    const fakeSign = await reqJson(port, 'GET', '/api/hr-documents/public/sign/0000000000000000000000000000000000000000', null);

    assert(
      incompleteSign.status === 400 &&
        incompleteSign.body.code === 'INCOMPLETE_SOP_CONSENT' &&
        validSign.status === 200 &&
        validSign.body.status === 'SIGNED' &&
        doubleSign.status === 409 &&
        doubleSign.body.code === 'ALREADY_SIGNED' &&
        fakeSign.status === 404,
      'E-Sign ketat: SOP tak lengkap ditolak 400, lengkap sukses 200 SIGNED, double-sign ditolak 409, token palsu 404'
    );

    // ─── 6. REVOKE, SUSPENDED TENANT & ZERO-P2003 DELETE ACCOUNT ──────────
    console.log('📌 [6/6] Menguji Revoke (410), Tenant SUSPENDED (403) & Delete Account Zero-P2003...');
    await runAsPlatformAdmin(async () => {
      await prisma.tenant.update({ where: { id: setup.tenantA.id }, data: { status: 'SUSPENDED' } });
    });
    const suspendedGet = await reqJson(port, 'GET', `/api/hr-documents/public/sign/${rawToken}`, null);
    await runAsPlatformAdmin(async () => {
      await prisma.tenant.update({ where: { id: setup.tenantA.id }, data: { status: 'ACTIVE' } });
    });

    const revokeRes = await reqJson(port, 'PATCH', `/api/hr-documents/documents/${docId}/revoke`, tokenOwnerA, {
      reason: 'Kontrak diperbarui'
    });
    const revokedGet = await reqJson(port, 'GET', `/api/hr-documents/public/sign/${rawToken}`, null);

    const deleteAccRes = await reqJson(port, 'POST', '/api/tenant-reset/delete-account', tokenOwnerA, {
      confirmation: 'HAPUS-AKUN-PERMANEN',
      password: 'Password123!'
    });

    assert(
      suspendedGet.status === 403 &&
        revokeRes.status === 200 &&
        revokedGet.status === 410 &&
        deleteAccRes.status === 200,
      'Tenant SUSPENDED ditolak 403, dokumen REVOKED ditolak 410, & delete-account sukses 200 tanpa P2003'
    );
  } finally {
    server.close();
    await runAsPlatformAdmin(async () => {
      for (const tid of createdTenantIds) {
        await prisma.employeeDocument.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.employeeDocumentTemplate.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.mechanicProfile.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.auditLog.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.settings.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.user.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.tenant.deleteMany({ where: { id: tid } }).catch(() => {});
      }
    });
    await prisma.$disconnect();
  }

  console.log('\n==========================================================================');
  console.log(`📊 HASIL HR ONBOARDING SUITE: ${passed} PASSED, ${failed} FAILED`);
  console.log('==========================================================================\n');
  process.exit(failed > 0 ? 1 : 0);
})();
