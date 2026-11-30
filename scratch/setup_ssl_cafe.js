const { getVpsSshConfig } = require('../scripts/vpsConfig');
const { Client } = require('ssh2');
const config = getVpsSshConfig();
const conn = new Client();
conn.on('ready', () => {
  conn.exec('certbot --nginx -d cafe.codenusa.id --non-interactive --agree-tos --register-unsafely-without-email && nginx -t && systemctl reload nginx', (err, stream) => {
    if (err) throw err;
    stream.on('data', d => process.stdout.write(d));
    stream.stderr.on('data', d => process.stderr.write(d));
    stream.on('close', () => conn.end());
  });
}).connect(config);
