/**
 * Centralized VPS SSH Configuration Loader (Zero Hardcoded Credentials).
 * Loads credentials from process.env or local gitignored `.env.deploy.local` / `.env.deploy`.
 * Prefers SSH private key authentication (VPS_SSH_KEY_PATH); falls back to VPS_PASSWORD only if explicitly set.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

function loadDeployEnv() {
  loadEnvFile(path.join(ROOT_DIR, '.env.deploy.local'));
  loadEnvFile(path.join(ROOT_DIR, '.env.deploy'));
}

function expandHome(p) {
  if (!p) return '';
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

function getVpsSshConfig(overrides = {}) {
  loadDeployEnv();

  const host = overrides.host || process.env.VPS_HOST;
  const port = Number(overrides.port || process.env.VPS_PORT || 22);
  const username = overrides.username || process.env.VPS_USER || 'root';
  const readyTimeout = Number(overrides.readyTimeout || process.env.VPS_READY_TIMEOUT || 30000);

  if (!host) {
    throw new Error(
      'VPS_HOST belum dikonfigurasi. Salin .env.deploy.example menjadi .env.deploy.local lalu isi VPS_HOST dan VPS_SSH_KEY_PATH.'
    );
  }

  const config = { host, port, username, readyTimeout };

  const keyPathRaw = overrides.privateKeyPath || process.env.VPS_SSH_KEY_PATH;
  const defaultKeyPath = path.join(os.homedir(), '.ssh', 'codenusa_vps_ed25519');
  const resolvedKeyPath = keyPathRaw
    ? expandHome(keyPathRaw)
    : fs.existsSync(defaultKeyPath)
    ? defaultKeyPath
    : '';

  if (resolvedKeyPath && fs.existsSync(resolvedKeyPath)) {
    config.privateKey = fs.readFileSync(resolvedKeyPath);
    if (process.env.VPS_SSH_PASSPHRASE) {
      config.passphrase = process.env.VPS_SSH_PASSPHRASE;
    }
    return config;
  }

  if (process.env.VPS_SSH_PRIVATE_KEY) {
    config.privateKey = process.env.VPS_SSH_PRIVATE_KEY.replace(/\\n/g, '\n');
    if (process.env.VPS_SSH_PASSPHRASE) {
      config.passphrase = process.env.VPS_SSH_PASSPHRASE;
    }
    return config;
  }

  if (process.env.VPS_PASSWORD) {
    config.password = process.env.VPS_PASSWORD;
    return config;
  }

  throw new Error(
    'Autentikasi SSH VPS tidak ditemukan. Konfigurasikan VPS_SSH_KEY_PATH (disarankan) atau VPS_PASSWORD di .env.deploy.local.'
  );
}

const VPS_DEFAULTS = {
  appDir: '/var/www/codenusa',
  branch: 'saas',
  pm2Service: 'codenusa-backend',
  repoUrl: 'https://github.com/vamospoolid/cafe.git'
};

module.exports = {
  getVpsSshConfig,
  loadDeployEnv,
  VPS_DEFAULTS
};

