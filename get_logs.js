const { getVpsSshConfig } = require('./scripts/vpsConfig');
const { Client } = require('ssh2');
const config = getVpsSshConfig();
const cmd = 'pm2 logs poscafe-backend --lines 100 --nostream';
const conn = new Client();
conn.on('ready', () => {
  conn.exec(cmd, (err, stream) => {
    if (err) throw err;
    stream.on('data', d => process.stdout.write(d));
    stream.stderr.on('data', d => process.stderr.write(d));
    stream.on('close', () => conn.end());
  });
}).connect(config);
