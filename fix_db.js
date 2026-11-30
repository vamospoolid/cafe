const { getVpsSshConfig } = require('./scripts/vpsConfig');
const { Client } = require('ssh2');
const config = getVpsSshConfig();
const cmd = `
cd /var/www/poscafe/backend
pm2 stop poscafe-backend
npx prisma db push --accept-data-loss
pm2 start poscafe-backend
`;
const conn = new Client();
conn.on('ready', () => {
  conn.exec(cmd, (err, stream) => {
    if (err) throw err;
    stream.on('data', d => process.stdout.write(d));
    stream.stderr.on('data', d => process.stderr.write(d));
    stream.on('close', () => conn.end());
  });
}).connect(config);
