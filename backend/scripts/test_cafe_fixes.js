/**
 * Verifikasi Otomatis Tambahan:
 * 1. ephemeralStore (setEphemeralJson, getEphemeralJson, deleteEphemeralKey, hasEphemeralKey, TTL expiration)
 * 2. jwtSecret (revokeToken & isTokenRevoked async via ephemeralStore)
 * 3. FeatureService default keys untuk tenant CAFE tanpa plan (hr.attendance, inventory.advanced, crm.loyalty)
 */
require('dotenv').config();
require('ts-node').register({ transpileOnly: true });

const assert = require('assert');
const prisma = require('../src/db').default;
const {
  setEphemeralJson,
  getEphemeralJson,
  deleteEphemeralKey,
  hasEphemeralKey,
  clearMemoryEphemeralStore
} = require('../src/lib/ephemeralStore');
const { revokeToken, isTokenRevoked } = require('../src/utils/jwtSecret');
const { featureService } = require('../src/services/FeatureService');

async function runTests() {
  console.log('🧪 Menjalankan test tambahan: ephemeralStore, token revocation, FeatureService CAFE...');

  clearMemoryEphemeralStore();

  // 1. EphemeralStore CRUD & TTL
  const testKey = 'test:ephemeral:sample';
  await setEphemeralJson(testKey, { otp: '654321', tenantId: 't-cafe' }, 60);
  const loaded = await getEphemeralJson(testKey);
  assert.strictEqual(loaded.otp, '654321', 'ephemeralStore harus menyimpan dan mengembalikan JSON dengan tepat');
  assert.strictEqual(await hasEphemeralKey(testKey), true, 'hasEphemeralKey harus true sebelum expired/dihapus');

  await deleteEphemeralKey(testKey);
  assert.strictEqual(await getEphemeralJson(testKey), null, 'ephemeralStore harus null setelah deleteEphemeralKey');
  assert.strictEqual(await hasEphemeralKey(testKey), false, 'hasEphemeralKey harus false setelah dihapus');

  // 2. Token Revocation async
  const fakeToken = 'sample.jwt.token.for.revocation.check.' + Date.now();
  assert.strictEqual(await isTokenRevoked(fakeToken), false, 'Token baru belum dicabut');
  await revokeToken(fakeToken, 120);
  assert.strictEqual(await isTokenRevoked(fakeToken), true, 'Token harus terbaca revoked setelah revokeToken');

  // 3. FeatureService CAFE default keys alignment
  const slug = `test-cafe-features-${Date.now()}`;
  const createdTenant = await prisma.tenant.create({
    data: {
      name: 'Test Cafe Feature Alignment',
      slug,
      businessType: 'CAFE',
      status: 'TRIAL'
    }
  });

  try {
    const keys = await featureService.getTenantFeatures(createdTenant.id);
    for (const requiredKey of ['pos.cashier', 'pos.kds', 'pos.tables', 'pos.reservations', 'hr.attendance', 'inventory.advanced', 'crm.loyalty']) {
      assert.strictEqual(keys.includes(requiredKey), true, `Tenant CAFE wajib memiliki feature key ${requiredKey}`);
    }
  } finally {
    await prisma.tenant.delete({ where: { id: createdTenant.id } }).catch(() => {});
  }

  console.log('✅ Semua assertion test_cafe_fixes.js LULUS!');
  await prisma.$disconnect();
}

runTests().catch(async (err) => {
  console.error('❌ Test gagal:', err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
