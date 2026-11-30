const { getVpsSshConfig } = require('../scripts/vpsConfig');
const { Client } = require('ssh2');
const config = getVpsSshConfig();
const conn = new Client();
conn.on('ready', () => {
  conn.exec('echo "=== CAFE ===" && cat /etc/nginx/sites-available/cafe.codenusa.id && echo "=== OPTIK88 ===" && cat /etc/nginx/sites-available/optik88', (err, stream) => {
    if (err) throw err;
    stream.on('data', d => process.stdout.write(d));
    stream.stderr.on('data', d => process.stderr.write(d));
    stream.on('close', () => conn.end());
  });
}).connect(config);
