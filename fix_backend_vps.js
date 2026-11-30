const { getVpsSshConfig } = require('./scripts/vpsConfig');
const { Client } = require('ssh2');

// SAFETY GUARD: ABORT EXECUTION
console.error('⛔ DILARANG MENJALANKAN SKRIP INI!');
console.error('Muki Ramen (app.mukiramen.id) sudah menjadi STANDALONE dengan mukiramen_db.');
console.error('Gunakan deploy.js atau deploy_backend_quick.js untuk mengelola CodePOS SaaS (codenusa.id).');
process.exit(1);

const config = getVpsSshConfig();

const cmd = `
cd /var/www/poscafe/backend
npx tsc
pm2 stop poscafe-backend || true
pm2 delete poscafe-backend || true
PORT=5000 pm2 start dist/src/index.js --name poscafe-backend
pm2 save
`;

const conn = new Client();
conn.on('ready', () => {
    console.log('Fixing backend...');
    conn.exec(cmd, (err, stream) => {
        if (err) throw err;
        stream.on('data', d => process.stdout.write(d));
        stream.stderr.on('data', d => process.stderr.write(d));
        stream.on('close', (code) => {
            console.log('Fixed backend with code:', code);
            conn.end();
        });
    });
}).connect(config);
