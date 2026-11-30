/**
 * TAHAP 1 SECURITY REGRESSION SUITE (P0)
 * Memverifikasi seluruh penutupan celah Account Takeover, Eskalasi SUPERADMIN,
 * Invite Staf, Sync License, Query Token, & Bypass Billing.
 */

require('dotenv').config();
require('ts-node').register({ transpileOnly: true });

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const prisma = require('../src/db').default;
const { getJwtSecret } = require('../src/utils/jwtSecret');

// Load index first to avoid circular dependency on emitToTenant
require('../src/index');

const authRouter = require('../src/routes/auth').default;
const usersRouter = require('../src/routes/users').default;
const tenantsRouter = require('../src/routes/tenants').default;
const paymentsRouter = require('../src/routes/payments').default;
const syncRouter = require('../src/routes/sync').default;
const settingsRouter = require('../src/routes/settings').default;
const platformAdminRouter = require('../src/routes/platformAdmin').default;

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/auth', authRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/tenants', tenantsRouter);
  app.use('/api/payments', paymentsRouter);
  app.use('/api/sync', syncRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/platform-admin', platformAdminRouter);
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
  console.log('🛡️  TAHAP 1 NEGATIVE SECURITY TEST SUITE (P0 AUTH, RBAC & BILLING)');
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

  const createdTenantIds = [];
  const suffix = Date.now().toString().slice(-6);
  const slugA = `sec1a${suffix}`;
  const slugB = `sec1b${suffix}`;

  const getOtpToken = async (target) => {
    const reqOtp = await apiRequest(baseUrl, 'POST', '/api/auth/request-otp', null, { target, channel: 'WHATSAPP' });
    const verOtp = await apiRequest(baseUrl, 'POST', '/api/auth/verify-otp', null, { target, otp: reqOtp.data?.otpPreview });
    return verOtp.data?.verificationToken;
  };

  try {
    // ─── 1. REGISTRASI TENANT: OTP WAJIB, RESERVED USERNAME, TRIAL STATUS, PIN ACAK ──
    console.log('📌 [1/8] Menguji Hardening Registrasi Tenant (OTP wajib, Reserved Username, status TRIAL)...');

    const noOtpReg = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: 'Kafe Tanpa OTP',
      slug: `${slugA}nootp`,
      ownerPassword: 'PasswordKuat123!',
      businessType: 'CAFE'
    });
    assert(
      noOtpReg.status === 400 && noOtpReg.data.code === 'OTP_VERIFICATION_REQUIRED',
      'POST /api/auth/register-tenant menolak pendaftaran tanpa verificationToken OTP (400)',
      JSON.stringify(noOtpReg.data)
    );

    const reservedOtp = await getOtpToken(`081401${suffix}`);
    const reservedReg = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: 'Kafe Reserved',
      slug: `${slugA}res`,
      ownerUsername: 'admin',
      ownerPassword: 'PasswordKuat123!',
      businessType: 'CAFE',
      verificationToken: reservedOtp
    });
    assert(
      reservedReg.status === 400 && reservedReg.data.code === 'RESERVED_USERNAME',
      'POST /api/auth/register-tenant menolak username reserved "admin" (400 RESERVED_USERNAME)',
      JSON.stringify(reservedReg.data)
    );

    // Buat Tenant A & Tenant B yang valid
    const otpA = await getOtpToken(`081402${suffix}`);
    const regA = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: `Kafe Sec A ${suffix}`,
      slug: slugA,
      ownerName: 'Owner Sec A',
      ownerUsername: `owner_${slugA}`,
      ownerPassword: 'OwnerPassword123!',
      businessType: 'CAFE',
      phone: `081402${suffix}`,
      verificationToken: otpA
    });
    assert(
      regA.status === 201 && Boolean(regA.data.token && regA.data.credentials?.pin),
      'POST /api/auth/register-tenant sukses dengan OTP valid dan menghasilkan PIN acak',
      JSON.stringify(regA.data)
    );
    const tenantAId = regA.data.user.tenantId;
    const ownerAToken = regA.data.token;
    const ownerAId = regA.data.user.id;
    const ownerAPin = regA.data.credentials.pin;
    createdTenantIds.push(tenantAId);

    const dbTenantA = await prisma.tenant.findUnique({ where: { id: tenantAId } });
    assert(
      dbTenantA?.status === 'TRIAL',
      'Tenant baru hasil register-tenant otomatis berstatus TRIAL (bukan ACTIVE permanen)',
      `status=${dbTenantA?.status}`
    );

    // Replay verificationToken yang sama harus ditolak
    const replayOtpReg = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: 'Kafe Replay OTP',
      slug: `${slugA}replay`,
      ownerPassword: 'PasswordKuat123!',
      businessType: 'CAFE',
      verificationToken: otpA
    });
    assert(
      replayOtpReg.status === 400 && replayOtpReg.data.code === 'VERIFICATION_TOKEN_USED',
      'Replay verificationToken OTP yang sudah terpakai ditolak (400 VERIFICATION_TOKEN_USED)',
      JSON.stringify(replayOtpReg.data)
    );

    // Buat Tenant B untuk uji lintas-tenant
    const otpB = await getOtpToken(`081403${suffix}`);
    const regB = await apiRequest(baseUrl, 'POST', '/api/auth/register-tenant', null, {
      businessName: `Kafe Sec B ${suffix}`,
      slug: slugB,
      ownerName: 'Owner Sec B',
      ownerUsername: `owner_${slugB}`,
      ownerPassword: 'OwnerPassword123!',
      ownerPin: '778899',
      businessType: 'CAFE',
      phone: `081403${suffix}`,
      verificationToken: otpB
    });
    const tenantBId = regB.data.user.tenantId;
    const ownerBToken = regB.data.token;
    createdTenantIds.push(tenantBId);

    // ─── 2. QR-LOGIN, SWITCH-PIN, STAFF-LIST, & QUERY TOKEN ──────────────────
    console.log('\n📌 [2/8] Menguji Penutupan Account Takeover (/qr-login, /switch-pin, /staff-list, ?token=)...');

    const unauthQr = await apiRequest(baseUrl, 'POST', '/api/auth/qr-login', null, { code: `STAFF-${ownerAId}` });
    assert(
      unauthQr.status === 401,
      'POST /api/auth/qr-login tanpa token terminal ditolak (401)',
      `status=${unauthQr.status}`
    );

    const unsafeStaffIdQr = await apiRequest(baseUrl, 'POST', '/api/auth/qr-login', ownerAToken, { code: `STAFF-${ownerAId}` });
    assert(
      unsafeStaffIdQr.status === 401 && unsafeStaffIdQr.data.code === 'UNSAFE_QR_FORMAT_REJECTED',
      'POST /api/auth/qr-login menolak format tidak aman STAFF-<id> (401 UNSAFE_QR_FORMAT_REJECTED)',
      JSON.stringify(unsafeStaffIdQr.data)
    );

    const unsafeUsernameQr = await apiRequest(baseUrl, 'POST', '/api/auth/qr-login', ownerAToken, { code: `owner_${slugA}` });
    assert(
      unsafeUsernameQr.status === 401,
      'POST /api/auth/qr-login menolak login hanya dengan username (401)',
      `status=${unsafeUsernameQr.status}`
    );

    const crossTenantQr = await apiRequest(baseUrl, 'POST', '/api/auth/qr-login', ownerAToken, { code: 'PIN-778899' });
    assert(
      crossTenantQr.status === 401,
      'POST /api/auth/qr-login menolak PIN milik Tenant B dari terminal Tenant A (401)',
      `status=${crossTenantQr.status}`
    );

    const signedQrToken = jwt.sign(
      { userId: ownerAId, tenantId: tenantAId, purpose: 'STAFF_QR_LOGIN' },
      getJwtSecret(),
      { expiresIn: '5m' }
    );
    const validSignedQr = await apiRequest(baseUrl, 'POST', '/api/auth/qr-login', ownerAToken, { code: signedQrToken });
    assert(
      validSignedQr.status === 200 && validSignedQr.data.user?.id === ownerAId && Boolean(validSignedQr.data.refreshToken),
      'POST /api/auth/qr-login mengizinkan Signed JWT QR Token milik tenant yang sama (200)',
      JSON.stringify(validSignedQr.data)
    );

    const unauthSwitchPin = await apiRequest(baseUrl, 'POST', '/api/auth/switch-pin', null, { pin: '778899' });
    assert(
      unauthSwitchPin.status === 401,
      'POST /api/auth/switch-pin tanpa Bearer token ditolak (401)',
      `status=${unauthSwitchPin.status}`
    );

    const crossTenantSwitchPinOnly = await apiRequest(baseUrl, 'POST', '/api/auth/switch-pin', ownerAToken, { pin: '778899' });
    assert(
      crossTenantSwitchPinOnly.status === 401,
      'POST /api/auth/switch-pin menolak PIN milik Tenant B dari terminal Tenant A (401)',
      `status=${crossTenantSwitchPinOnly.status}`
    );

    const crossTenantSwitchPinBody = await apiRequest(baseUrl, 'POST', '/api/auth/switch-pin', ownerAToken, { pin: '778899', tenantId: tenantBId });
    assert(
      crossTenantSwitchPinBody.status === 403 && crossTenantSwitchPinBody.data.code === 'CROSS_TENANT_ACCESS_DENIED',
      'POST /api/auth/switch-pin menolak injeksi body.tenantId milik tenant lain (403 CROSS_TENANT_ACCESS_DENIED)',
      `status=${crossTenantSwitchPinBody.status}`
    );

    const validSwitchPin = await apiRequest(baseUrl, 'POST', '/api/auth/switch-pin', ownerAToken, { pin: ownerAPin });
    assert(
      validSwitchPin.status === 200 && validSwitchPin.data.user?.tenantId === tenantAId && Boolean(validSwitchPin.data.refreshToken),
      'POST /api/auth/switch-pin sukses untuk PIN dalam tenant aktif & mengembalikan refreshToken (200)',
      JSON.stringify(validSwitchPin.data)
    );

    const unauthStaffList = await apiRequest(baseUrl, 'GET', `/api/auth/staff-list?tenantId=${tenantAId}`);
    assert(
      unauthStaffList.status === 401,
      'GET /api/auth/staff-list tanpa autentikasi ditolak (401)',
      `status=${unauthStaffList.status}`
    );

    const forgedStaffList = await apiRequest(baseUrl, 'GET', `/api/auth/staff-list?tenantId=${tenantBId}`, ownerAToken);
    assert(
      forgedStaffList.status === 403 || (forgedStaffList.status === 200 && Array.isArray(forgedStaffList.data) && !forgedStaffList.data.some((u) => u.username === `owner_${slugB}`)),
      'GET /api/auth/staff-list menolak/mengabaikan ?tenantId milik tenant lain',
      `status=${forgedStaffList.status}`
    );

    const queryTokenAccess = await apiRequest(baseUrl, 'GET', `/api/settings?token=${encodeURIComponent(ownerAToken)}`, null);
    assert(
      queryTokenAccess.status === 401,
      'Auth via req.query.token ditolak (401 — hanya Authorization Bearer header yang diterima)',
      `status=${queryTokenAccess.status}`
    );

    // ─── 3. ANTI-ESKALASI SUPERADMIN & PROTEKSI USERS.TS ─────────────────────
    console.log('\n📌 [3/8] Menguji Anti-Eskalasi Role SUPERADMIN, Reserved Username, & Sensor Plaintext PIN...');

    const createSuperAdmin = await apiRequest(baseUrl, 'POST', '/api/users', ownerAToken, {
      name: 'Hacker Super',
      username: `hacksuper_${suffix}`,
      password: 'Password123!',
      role: 'SUPERADMIN'
    });
    assert(
      createSuperAdmin.status === 403 && createSuperAdmin.data.code === 'FORBIDDEN_ROLE',
      'POST /api/users menolak pembuatan user dengan role SUPERADMIN (403 FORBIDDEN_ROLE)',
      JSON.stringify(createSuperAdmin.data)
    );

    const createReservedUser = await apiRequest(baseUrl, 'POST', '/api/users', ownerAToken, {
      name: 'Fake Ahmad',
      username: 'ahmad',
      password: 'Password123!',
      role: 'MANAGER'
    });
    assert(
      createReservedUser.status === 400 && createReservedUser.data.code === 'RESERVED_USERNAME',
      'POST /api/users menolak pembuatan username reserved "ahmad" (400 RESERVED_USERNAME)',
      JSON.stringify(createReservedUser.data)
    );

    // Buat staf Manager & Cashier valid di Tenant A
    const createMgr = await apiRequest(baseUrl, 'POST', '/api/users', ownerAToken, {
      name: 'Manajer Sec A',
      username: `mgr_${slugA}`,
      password: 'ManagerPassword123!',
      pin: '334455',
      role: 'MANAGER'
    });
    const createCashier = await apiRequest(baseUrl, 'POST', '/api/users', ownerAToken, {
      name: 'Kasir Sec A',
      username: `kasir_${slugA}`,
      password: 'CashierPassword123!',
      pin: '445566',
      role: 'CASHIER'
    });
    const mgrId = createMgr.data.id;
    const cashierId = createCashier.data.id;

    // Pastikan GET /api/users tidak membocorkan plaintext pin
    const listUsersRes = await apiRequest(baseUrl, 'GET', '/api/users', ownerAToken);
    const leakedPinUser = (listUsersRes.data || []).find((u) => u.pin !== undefined);
    assert(
      listUsersRes.status === 200 && !leakedPinUser && (listUsersRes.data || []).every((u) => typeof u.hasPin === 'boolean'),
      'GET /api/users tidak membocorkan plaintext PIN (mengembalikan hasPin boolean)',
      JSON.stringify(listUsersRes.data?.[0])
    );

    // Login sebagai Manager & Cashier
    const mgrLogin = await apiRequest(baseUrl, 'POST', '/api/auth/login', null, {
      username: `mgr_${slugA}`,
      password: 'ManagerPassword123!',
      tenantSlug: slugA
    });
    const cashierLogin = await apiRequest(baseUrl, 'POST', '/api/auth/login', null, {
      username: `kasir_${slugA}`,
      password: 'CashierPassword123!',
      tenantSlug: slugA
    });
    const mgrToken = mgrLogin.data.token;
    const cashierToken = cashierLogin.data.token;

    // Manager tidak boleh membuat OWNER / ADMIN, tidak boleh edit/hapus OWNER, dan tidak boleh self-escalate
    const mgrCreateOwner = await apiRequest(baseUrl, 'POST', '/api/users', mgrToken, {
      name: 'Illegal Owner',
      username: `illowner_${suffix}`,
      password: 'Password123!',
      role: 'OWNER'
    });
    assert(
      mgrCreateOwner.status === 403,
      'MANAGER ditolak membuat user ber-role OWNER (403)',
      JSON.stringify(mgrCreateOwner.data)
    );

    const mgrEditOwner = await apiRequest(baseUrl, 'PUT', `/api/users/${ownerAId}`, mgrToken, {
      role: 'CASHIER'
    });
    assert(
      mgrEditOwner.status === 403,
      'MANAGER ditolak mengubah data atau menurunkan jabatan OWNER (403)',
      JSON.stringify(mgrEditOwner.data)
    );

    const mgrDeleteOwner = await apiRequest(baseUrl, 'DELETE', `/api/users/${ownerAId}`, mgrToken);
    assert(
      mgrDeleteOwner.status === 403,
      'MANAGER ditolak menonaktifkan akun OWNER (403)',
      JSON.stringify(mgrDeleteOwner.data)
    );

    const mgrSelfEscalate = await apiRequest(baseUrl, 'PUT', `/api/users/${mgrId}`, mgrToken, {
      role: 'OWNER'
    });
    assert(
      mgrSelfEscalate.status === 403,
      'MANAGER ditolak melakukan self-role elevation pada akunnya sendiri (403)',
      JSON.stringify(mgrSelfEscalate.data)
    );

    const ownerEscalateSuper = await apiRequest(baseUrl, 'PUT', `/api/users/${cashierId}`, ownerAToken, {
      role: 'SUPERADMIN'
    });
    assert(
      ownerEscalateSuper.status === 403,
      'OWNER tenant ditolak menaikkan staf menjadi SUPERADMIN (403)',
      JSON.stringify(ownerEscalateSuper.data)
    );

    // ─── 4. PUT /api/users/me/security HARDENING ─────────────────────────────
    console.log('\n📌 [4/8] Menguji Hardening PUT /api/users/me/security...');

    const pwdNoOld = await apiRequest(baseUrl, 'PUT', '/api/users/me/security', cashierToken, {
      newPassword: 'HackedPassword123!'
    });
    assert(
      pwdNoOld.status === 400,
      'PUT /api/users/me/security menolak ganti password tanpa oldPassword (400)',
      JSON.stringify(pwdNoOld.data)
    );

    const pwdUsingPinAsOld = await apiRequest(baseUrl, 'PUT', '/api/users/me/security', cashierToken, {
      oldPassword: '445566',
      newPassword: 'HackedPassword123!'
    });
    assert(
      pwdUsingPinAsOld.status === 400,
      'PUT /api/users/me/security menolak PIN yang disamar sebagai oldPassword (400)',
      JSON.stringify(pwdUsingPinAsOld.data)
    );

    const pinNoOld = await apiRequest(baseUrl, 'PUT', '/api/users/me/security', cashierToken, {
      newPin: '998877'
    });
    assert(
      pinNoOld.status === 400,
      'PUT /api/users/me/security menolak ganti PIN tanpa oldPin atau oldPassword (400)',
      JSON.stringify(pinNoOld.data)
    );

    const validSecurityUpdate = await apiRequest(baseUrl, 'PUT', '/api/users/me/security', cashierToken, {
      oldPin: '445566',
      newPin: '667788',
      oldPassword: 'CashierPassword123!',
      newPassword: 'CashierNewPassword123!'
    });
    assert(
      validSecurityUpdate.status === 200 && validSecurityUpdate.data.user?.pin === undefined && validSecurityUpdate.data.user?.hasPin === true,
      'PUT /api/users/me/security berhasil dengan oldPin + oldPassword valid tanpa membocorkan plaintext PIN (200)',
      JSON.stringify(validSecurityUpdate.data)
    );

    // ─── 5. PLATFORM ADMIN & SYNC.TS LOCK ────────────────────────────────────
    console.log('\n📌 [5/8] Menguji Penguncian Endpoint Platform Admin & /api/sync/* dari Tenant OWNER...');

    const ownerPlatformTenants = await apiRequest(baseUrl, 'GET', '/api/platform-admin/tenants', ownerAToken);
    assert(
      ownerPlatformTenants.status === 403,
      'Tenant OWNER ditolak mengakses Master Console GET /api/platform-admin/tenants (403)',
      `status=${ownerPlatformTenants.status}`
    );

    const ownerGenLicense = await apiRequest(baseUrl, 'POST', '/api/sync/generate-license', ownerAToken, {
      hardwareId: 'HWID-TEST-001',
      vertical: 'KAFE'
    });
    const ownerListClients = await apiRequest(baseUrl, 'GET', '/api/sync/clients', ownerAToken);
    const ownerDlBackup = await apiRequest(baseUrl, 'GET', '/api/sync/download-backup/HWID-TEST-001', ownerAToken);
    assert(
      ownerGenLicense.status === 403 && ownerListClients.status === 403 && ownerDlBackup.status === 403,
      'Tenant OWNER ditolak mengakses /api/sync/generate-license, /clients, dan /download-backup (403)',
      `gen=${ownerGenLicense.status}, clients=${ownerListClients.status}, dl=${ownerDlBackup.status}`
    );

    // ─── 6. STAFF INVITE HARDENING ───────────────────────────────────────────
    console.log('\n📌 [6/8] Menguji Hardening Undangan Staf (/invite & /accept-invite)...');

    const inviteSuper = await apiRequest(baseUrl, 'POST', '/api/users/invite', ownerAToken, {
      name: 'Super Invite',
      role: 'SUPERADMIN'
    });
    assert(
      inviteSuper.status === 403,
      'POST /api/users/invite menolak undangan ber-role SUPERADMIN (403)',
      JSON.stringify(inviteSuper.data)
    );

    const inviteRes = await apiRequest(baseUrl, 'POST', '/api/users/invite', ownerAToken, {
      name: 'Barista Invite Test',
      role: 'BARISTA'
    });
    assert(
      inviteRes.status === 201 && inviteRes.data.tenantSlug === slugA && Boolean(inviteRes.data.inviteCode && inviteRes.data.inviteToken),
      'POST /api/users/invite menghasilkan inviteToken, 6-digit OTP, dan tenantSlug',
      JSON.stringify(inviteRes.data)
    );

    // Redeem OTP tanpa tenantId / tenantSlug harus ditolak
    const otpWithoutTenant = await apiRequest(baseUrl, 'POST', '/api/users/accept-invite', null, {
      inviteCode: inviteRes.data.inviteCode,
      username: `barista_noten_${suffix}`,
      password: 'StrongPassword123!'
    });
    assert(
      otpWithoutTenant.status === 400 && otpWithoutTenant.data.code === 'TENANT_SCOPE_REQUIRED',
      'POST /api/users/accept-invite menolak OTP tanpa tenantId atau tenantSlug (400 TENANT_SCOPE_REQUIRED)',
      JSON.stringify(otpWithoutTenant.data)
    );

    // Redeem OTP dengan tenantSlug yang salah harus ditolak
    const otpWrongTenant = await apiRequest(baseUrl, 'POST', '/api/users/accept-invite', null, {
      inviteCode: inviteRes.data.inviteCode,
      tenantSlug: slugB,
      username: `barista_wrong_${suffix}`,
      password: 'StrongPassword123!'
    });
    assert(
      otpWrongTenant.status === 400 && otpWrongTenant.data.code === 'INVALID_INVITE_OTP',
      'POST /api/users/accept-invite menolak OTP dengan tenantSlug milik tenant lain (400)',
      JSON.stringify(otpWrongTenant.data)
    );

    // Redeem dengan password terlalu lemah (< 6 karakter) harus ditolak
    const weakInvitePwd = await apiRequest(baseUrl, 'POST', '/api/users/accept-invite', null, {
      inviteToken: inviteRes.data.inviteToken,
      username: `barista_weak_${suffix}`,
      password: '123'
    });
    assert(
      weakInvitePwd.status === 400,
      'POST /api/users/accept-invite menolak password < 6 karakter (400)',
      JSON.stringify(weakInvitePwd.data)
    );

    // Redeem valid pertama kali via tenantSlug + OTP -> 201
    const acceptValid = await apiRequest(baseUrl, 'POST', '/api/users/accept-invite', null, {
      inviteCode: inviteRes.data.inviteCode,
      tenantSlug: slugA,
      username: `barista_ok_${suffix}`,
      password: 'StrongPassword123!'
    });
    assert(
      acceptValid.status === 201 && acceptValid.data.user?.role === 'BARISTA',
      'POST /api/users/accept-invite berhasil mengaktifkan staf dengan tenantSlug + OTP (201)',
      JSON.stringify(acceptValid.data)
    );

    // Replay dengan inviteToken ATAU inviteCode yang sama harus ditolak!
    const replayToken = await apiRequest(baseUrl, 'POST', '/api/users/accept-invite', null, {
      inviteToken: inviteRes.data.inviteToken,
      username: `barista_replay1_${suffix}`,
      password: 'StrongPassword123!'
    });
    const replayOtp = await apiRequest(baseUrl, 'POST', '/api/users/accept-invite', null, {
      inviteCode: inviteRes.data.inviteCode,
      tenantSlug: slugA,
      username: `barista_replay2_${suffix}`,
      password: 'StrongPassword123!'
    });
    assert(
      replayToken.status === 400 && replayToken.data.code === 'INVITE_ALREADY_USED' &&
      replayOtp.status === 400 && replayOtp.data.code === 'INVITE_ALREADY_USED',
      'Replay undangan (baik via inviteToken maupun OTP) ditolak keras (400 INVITE_ALREADY_USED)',
      `tok=${replayToken.status}/${replayToken.data?.code}, otp=${replayOtp.status}/${replayOtp.data?.code}`
    );

    // ─── 7. BILLING SELF-RENEWAL LOCK & TENANT PROFILE RBAC ──────────────────
    console.log('\n📌 [7/8] Menguji Penguncian /my-subscription/renew & PATCH /tenants/profile...');

    const freeUpgradeAttempt = await apiRequest(baseUrl, 'POST', '/api/tenants/my-subscription/renew', ownerAToken, {
      planCode: 'BUSINESS',
      billingCycle: 'YEARLY'
    });
    assert(
      freeUpgradeAttempt.status === 402 && freeUpgradeAttempt.data.code === 'PAYMENT_REQUIRED_USE_CHECKOUT',
      'POST /api/tenants/my-subscription/renew menolak upgrade/perpanjangan gratis ke BUSINESS YEARLY (402)',
      JSON.stringify(freeUpgradeAttempt.data)
    );

    const cashierPatchProfile = await apiRequest(baseUrl, 'PATCH', '/api/tenants/profile', cashierToken, {
      name: 'Kafe Dibajak Kasir'
    });
    assert(
      cashierPatchProfile.status === 403,
      'PATCH /api/tenants/profile menolak role CASHIER (403)',
      `status=${cashierPatchProfile.status}`
    );

    // ─── 8. VERIFIKASI TIDAK ADA PERUBAHAN TAK SAH PADA TENANT B ─────────────
    console.log('\n📌 [8/8] Memverifikasi Integritas Tenant B tidak terganggu...');
    const checkTenantB = await apiRequest(baseUrl, 'GET', '/api/tenants/profile', ownerBToken);
    assert(
      checkTenantB.status === 200 && checkTenantB.data.tenant?.id === tenantBId,
      'Tenant B tetap utuh dan terisolasi sepenuhnya',
      `status=${checkTenantB.status}`
    );

  } finally {
    for (const tid of createdTenantIds) {
      try {
        await prisma.auditLog.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.paymentTransaction.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.invoice.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.subscription.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.table.deleteMany({ where: { tenantId: tid } }).catch(() => {});
        await prisma.category.deleteMany({ where: { tenantId: tid } }).catch(() => {});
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

  console.log('\n==================================================================');
  console.log(`📊 HASIL TAHAP 1 SECURITY SUITE: ${passed} PASSED, ${failed} FAILED`);
  console.log('==================================================================');
  if (failed > 0) process.exit(1);
  process.exit(0);
}

runTests().catch((err) => {
  console.error('Fatal Test Error:', err);
  process.exit(1);
});
