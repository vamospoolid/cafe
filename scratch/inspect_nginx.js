const { getVpsSshConfig } = require('../scripts/vpsConfig');
const { Client } = require('ssh2');
const config = getVpsSshConfig();
const cmd = `
echo "=== /etc/nginx/sites-available/app.mukiramen.id ==="
cat /etc/nginx/sites-available/app.mukiramen.id
echo ""
echo "=== /etc/nginx/sites-available/cafe.codenusa.id ==="
cat /etc/nginx/sites-available/cafe.codenusa.id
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
