const { getVpsSshConfig } = require('./scripts/vpsConfig');
const { Client } = require('ssh2');

const config = getVpsSshConfig();

const cmd = 'cd /var/www/poscafe && git reset --hard && git pull origin main && cd backend && npx prisma db seed';

const conn = new Client();
conn.on('ready', () => {
    console.log('Connected, running seed...');
    conn.exec(cmd, (err, stream) => {
        if (err) throw err;
        stream.on('data', d => process.stdout.write(d));
        stream.stderr.on('data', d => process.stderr.write(d));
        stream.on('close', (code) => {
            console.log('Seed finished with code:', code);
            conn.end();
        });
    });
}).connect(config);
