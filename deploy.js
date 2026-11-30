const { execSync } = require('child_process');
const { Client } = require('ssh2');
const { getVpsSshConfig } = require('./scripts/vpsConfig');

// Konfigurasi SSH VPS (dimuat dari .env.deploy.local / SSH Key, tanpa kredensial hardcoded)
const sshConfig = getVpsSshConfig();

// ============================================================================
// SAFETY GUARD: CODEPOS SAAS DEPLOYMENT SCRIPT (codenusa.id)
// CATATAN PENTING:
// Muki Ramen (app.mukiramen.id) bersifat STANDALONE di /var/www/poscafe dengan
// database mandiri 'mukiramen_db'. Skrip ini HANYA mengelola Codenusa SaaS di
// /var/www/codenusa (branch: saas) dan PM2: codenusa-backend.
// DILARANG KERAS MENGARAHKAN SKRIP INI KE /var/www/poscafe ATAU mukiramen_db!
// ============================================================================

const appDir = '/var/www/codenusa';
const branch = 'saas';
const pm2Service = 'codenusa-backend';

// Target deploy: 'all', 'backend', 'frontend'
const target = process.argv[2] || 'all';
// Pesan commit custom (opsional)
const commitMsg = process.argv[3] || `Deploy update: ${new Date().toLocaleString('id-ID')}`;

console.log('====================================================');
console.log(`🚀 MEMULAI PROSES DEPLOYMENT CODEPOS SAAS (${target.toUpperCase()})`);
console.log(`📌 Target: ${appDir} (Branch: ${branch})`);
console.log('====================================================\n');

// 1. Git lokal
try {
    console.log('📦 [1/3] Memeriksa perubahan Git lokal...');
    
    // Cek apakah ada perubahan file lokal
    const status = execSync('git status --porcelain', { encoding: 'utf8' }).trim();
    
    if (status) {
        console.log('   -> Perubahan terdeteksi. Menambahkan file ke Git...');
        execSync('git add .', { stdio: 'inherit' });
        
        console.log(`   -> Commit dengan pesan: "${commitMsg}"`);
        execSync(`git commit -m "${commitMsg}"`, { stdio: 'inherit' });
        
        console.log(`   -> Mengunggah (push) kode ke GitHub (${branch})...`);
        execSync(`git push origin ${branch}`, { stdio: 'inherit' });
        console.log('✅ Git Push Berhasil!\n');
    } else {
        console.log('   -> Tidak ada perubahan lokal baru yang perlu di-commit.\n');
    }
} catch (error) {
    console.error('❌ Gagal pada proses Git lokal:', error.message);
    process.exit(1);
}

// 2. SSH deploy ke VPS
console.log('🌐 [2/3] Menghubungkan ke server VPS via SSH...');
const conn = new Client();

let remoteCmd = '';
if (target === 'backend') {
    remoteCmd = `
    set -e
    cd ${appDir}
    echo "=== PULLING LATEST CODE (${branch}) ==="
    git pull origin ${branch}
    
    echo "=== SETTING UP BACKEND ==="
    cd backend
    DB_NAME_LIVE=$(node -e "const u=require('fs').readFileSync('.env','utf8').match(/^DATABASE_URL=(.*)$/m)[1].trim().replace(/^['\\\"]|['\\\"]$/g,''); console.log(u.match(/\\/([^/?]+)(?:\\?|$)/)[1]);")
    mkdir -p backups
    sudo -u postgres pg_dump "$DB_NAME_LIVE" | gzip > "backups/pre_deploy_$(date +%Y%m%d_%H%M%S).sql.gz"
    npm install --silent
    npx prisma generate
    npx prisma db push --skip-generate
    sudo -u postgres psql -d "$DB_NAME_LIVE" -v ON_ERROR_STOP=1 -f prisma/rls_policies.sql
    npx ts-node prisma/seed_foundation.ts
    npx ts-node prisma/seed_features.ts
    npx tsc
    pm2 restart ${pm2Service} --update-env
    echo "✅ Backend updated & restarted!"
    `;
} else if (target === 'frontend') {
    remoteCmd = `
    set -e
    cd ${appDir}
    echo "=== PULLING LATEST CODE (${branch}) ==="
    git checkout -- frontend/package* 2>/dev/null || true
    git pull origin ${branch}
    
    echo "=== BUILDING FRONTEND ==="
    cd frontend
    npm install --silent
    npm run build
    echo "✅ Frontend updated & rebuilt!"
    `;
} else {
    // default/all
    remoteCmd = `
    set -e
    cd ${appDir}
    echo "=== PULLING LATEST CODE (${branch}) ==="
    git checkout -- frontend/package* 2>/dev/null || true
    git pull origin ${branch}
    
    echo "=== SETTING UP BACKEND ==="
    cd backend
    DB_NAME_LIVE=$(node -e "const u=require('fs').readFileSync('.env','utf8').match(/^DATABASE_URL=(.*)$/m)[1].trim().replace(/^['\\\"]|['\\\"]$/g,''); console.log(u.match(/\\/([^/?]+)(?:\\?|$)/)[1]);")
    mkdir -p backups
    sudo -u postgres pg_dump "$DB_NAME_LIVE" | gzip > "backups/pre_deploy_$(date +%Y%m%d_%H%M%S).sql.gz"
    npm install --silent
    npx prisma generate
    npx prisma db push --skip-generate
    sudo -u postgres psql -d "$DB_NAME_LIVE" -v ON_ERROR_STOP=1 -f prisma/rls_policies.sql
    npx ts-node prisma/seed_foundation.ts
    npx ts-node prisma/seed_features.ts
    node scripts/migrate_barcode_settings.js || true
    npx tsc
    pm2 restart ${pm2Service} --update-env
    
    echo "=== BUILDING FRONTEND ==="
    cd ../frontend
    npm install --silent
    npm run build
    echo "✅ All SaaS components updated successfully!"
    `;
}

conn.on('ready', () => {
    console.log('✅ Berhasil terhubung ke VPS!');
    console.log('⚙️  Menjalankan skrip deploy di VPS...\n');
    
    conn.exec(remoteCmd, (err, stream) => {
        if (err) {
            console.error('❌ Gagal menjalankan skrip di VPS:', err.message);
            conn.end();
            process.exit(1);
        }
        
        stream.on('data', d => process.stdout.write(d));
        stream.stderr.on('data', d => process.stderr.write(d));
        stream.on('close', (code) => {
            console.log('\n====================================================');
            console.log(`🎉 [3/3] DEPLOY SELESAI DENGAN KODE: ${code}`);
            console.log('====================================================');
            conn.end();
        });
    });
}).on('error', (err) => {
    console.error('❌ Gagal terhubung ke VPS:', err.message);
}).connect(sshConfig);
