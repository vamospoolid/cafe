const { getVpsSshConfig } = require('../scripts/vpsConfig');
const { Client } = require('ssh2');
const config = getVpsSshConfig();
const conn = new Client();
conn.on('ready', () => {
  conn.exec('ls -la /etc/nginx/sites-available/ && ls -la /etc/nginx/sites-enabled/ && grep -rn "cafe" /etc/nginx/', (err, stream) => {
    if (err) throw err;
    stream.on('data', d => process.stdout.write(d));
    stream.stderr.on('data', d => process.stderr.write(d));
    stream.on('close', () => conn.end());
  });
}).connect(config);
